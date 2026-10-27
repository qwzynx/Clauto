<script lang="ts" module>
  type Edge = 'left' | 'right';
  interface Layout {
    edge: Edge;
    /** How far down the circle sits, as a share of the strip's height. */
    ratio: number;
    platform: string;
  }
  /** What the desktop widget's window offers the page (desktop/preload.cjs). */
  interface WidgetBridge {
    layout(): Promise<Layout>;
    onLayout(fn: (l: Layout) => void): void;
    setInteractive(on: boolean): Promise<void>;
    /** Missing in a widget window started before it was added. */
    alive?(beat: { hidden: boolean; frameAt: number }): Promise<void>;
    setRegion(r: { x: number; y: number; width: number; height: number }): Promise<void>;
    place(ratio: number): Promise<void>;
    moveTo(x: number, y: number): Promise<void>;
    dock(x: number, y: number): Promise<(Layout & { x: number; y: number }) | null>;
    openApp(): Promise<void>;
  }
  declare global {
    interface Window {
      clautoWidget?: WidgetBridge;
    }
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { PROVIDER_NAMES, PROVIDER_SHORT, type Provider } from '../../../shared/types.ts';
  import { app, providers } from '../lib/store.svelte.ts';
  import { autopilot, pending, setDesktopWidget } from '../lib/actions.ts';
  import { api } from '../lib/api.ts';
  import { reloadFresh } from '../lib/reload.ts';
  import { clockTight, pct, resetAt } from '../lib/format.ts';
  import { dur } from '../lib/motion.svelte.ts';
  import { monogram } from '../lib/monogram.ts';
  import { STAGES, nextCard, stageOf } from '../lib/stages.ts';
  import { autopilotView, averageGauges, gauges, isOver, type GaugeView } from '../shell/status.svelte.ts';
  import { blob, easeInOut, easeOut, easeOutBack, fillPath, morph, panel, rimPath } from '../components/widget/shape.ts';
  import Meter from '../ui/Meter.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import StatusDot from '../ui/StatusDot.svelte';
  import Icon from '../components/Icon.svelte';

  // The desktop widget. Its window (desktop/main.js) is a see-through strip down one side of the screen;
  // this page draws in it a circle grown out of the edge: a small instrument in the app's gauge style, with the
  // 5-hour use averaged over the accounts on its arc and the budget as the orange dot, and around it each
  // account's part of a ring emptying until its window resets. Opened, it grows into a panel out of the edge
  // the same way, sectioned like the app: autopilot as a little player (the card in hand, its stage, play and
  // pause), then each account's 5-hour and weekly use. The mouse goes through the strip everywhere but the
  // widget. Drag the circle along the edge to move it, or away from the edge to carry it to the other side.
  // Opened in a browser it draws the same at the right of the page.
  const bridge = typeof window !== 'undefined' ? window.clautoWidget : undefined;

  /** The circle: its radius, the gauge arc's, the time ring's around it, and how far its centre is from the edge. */
  const R = 28;
  const ARC = 18.5;
  const OUTER = 24.5;
  const DIST = 34;
  /** Between one provider's part of the time ring and the next, as a share of the 270° (the round ends take some of it). */
  const SEG_GAP = 7;
  /** The 5-hour window, for how much of it is left. */
  const WINDOW_MS = 5 * 3600_000;
  /** How far along the edge the circle's fillets reach beyond it. */
  const SPREAD = 30;
  /** The open panel: its width, half its header's height (the circle sits in the middle of it), its fillets. */
  const PW = 308;
  const HEAD = 34;
  const FILLET = 20;
  /** Dragged this far from the edge, the circle comes loose and the window follows the pointer. */
  const LOOSEN = 110;
  /** Gone from under the pointer this long, the open panel folds. */
  const LINGER_MS = 1400;

  const live = $derived(app.connected && !!app.state);
  // The average of the accounts that report usage, like the Cockpit's Average pod.
  const avg = $derived(live ? averageGauges() : null);
  const used = $derived(avg?.window.value ?? null);
  const budget = $derived(avg?.window.limit ?? null);
  const week = $derived(avg?.week.value ?? null);
  const counted = $derived(avg?.of.length ?? 0);
  const over = $derived(!!avg && isOver(avg.window));
  const rows = $derived(
    live && app.state
      ? providers().map((p) => ({ p, g: gauges(p)!, source: app.state!.providerUsage[p].source, error: app.state!.providerErrors[p] }))
      : [],
  );
  // The time left until each provider's 5-hour limit resets: around the gauge, a ring shared out between the
  // providers (all of it for one, a half each for two, …), each part in its own colour emptying like a timer;
  // on hover the middle shows the countdowns and the reset times by turns.
  const resets = $derived(
    rows.flatMap((r) => {
      const at = r.g.window.resetsAt;
      if (!at || at <= app.now) return [];
      const ms = at - app.now;
      const m = Math.ceil(ms / 60_000);
      return [{ p: r.p, at, clock: `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`, share: Math.min(1, ms / WINDOW_MS) }];
    }),
  );
  /** Each provider's part of the 270° ring (in hundredths of it), clockwise from the bottom left in the order the
   *  countdowns read; empty until its window starts. What is left sits at the part's far end, so it empties from
   *  its start like a clock hand going round. */
  const timers = $derived.by(() => {
    const n = rows.length;
    const len = n > 1 ? (100 - SEG_GAP * (n - 1)) / n : 100;
    return rows.map((r, i) => {
      const share = resets.find((x) => x.p === r.p)?.share ?? 0;
      const from = i * (len + SEG_GAP);
      return { p: r.p, from, len, fillFrom: from + len * (1 - share), fill: len * share };
    });
  });

  // ---- autopilot, as the app's player has it ----
  const s = $derived(live ? app.state : null);
  const ap = $derived(s ? autopilotView() : null);
  const cur = $derived(s?.autopilot.current && s.autopilot.current.taskId ? s.autopilot.current : null);
  const next = $derived(s && !cur ? nextCard(s) : null);
  const projectName = $derived(cur ? (s?.projects.find((p) => p.id === cur.projectId)?.name ?? 'Task') : (next?.project ?? null));
  const mark = $derived(projectName ? monogram(projectName) : null);
  const cardTitle = $derived(cur?.title ?? next?.title ?? (s && s.projects.some((p) => p.enabled) ? 'Nothing in This week' : 'No project enabled'));
  const cardSub = $derived(cur ? `${projectName} · ${cur.step}` : next ? `Next in ${next.project}` : 'Add cards to a project in Clauto');
  const stage = $derived(cur ? stageOf(cur.step) : -1);
  const enabled = $derived(!!s?.autopilot.enabled);
  const anyEnabled = $derived(!!s?.projects.some((p) => p.enabled));
  /** On the folded circle, a pip says autopilot is at work (or paused on a card). */
  const pip = $derived(ap?.working ? 'work' : ap?.mode === 'paused' ? 'paused' : null);
  function play() {
    if (enabled) void autopilot('pause');
    else void autopilot('start');
  }

  let W = $state(340);
  let H = $state(typeof window !== 'undefined' ? window.innerHeight : 800);
  let edge = $state<Edge>('right');
  let platform = $state('');
  let placed = $state(false);
  /** The circle's centre, px from the strip's top. */
  let cy = $state(0);
  /** Its centre's distance from the edge: more while it snaps back after being carried. */
  let dist = $state(DIST);
  /** 1 grown out of the edge, 0 a loose circle. */
  let attach = $state(1);
  /** 0 folded … 1 open (a spring passes 1 for a moment). */
  let t = $state(0);
  /** The panel's text: 0 hidden … 1 shown. */
  let content = $state(0);
  let open = $state(false);
  let dir = $state<'down' | 'up'>('down');
  let hovering = $state(false);
  /** For the frame the window jumps to the other side, so nothing flashes in between. */
  let hidden = $state(false);
  let bodyNatural = $state(0);

  const minCy = R + SPREAD + 6;
  const clampCy = (y: number) => Math.min(Math.max(y, minCy), Math.max(minCy, H - minCy));

  onMount(() => {
    document.documentElement.classList.add('widget-mode');
    document.title = 'Clauto widget';
    const place = (l: Layout) => {
      edge = l.edge;
      platform = l.platform;
      cy = clampCy(l.ratio * H);
      placed = true;
    };
    if (bridge) {
      void bridge.layout().then(place);
      bridge.onLayout((l) => {
        void collapse();
        place(l);
      });
    } else {
      place({ edge: 'right', ratio: 0.35, platform: '' });
    }
    return () => document.documentElement.classList.remove('widget-mode');
  });

  // The widget's window outlives Clauto's restarts and only reconnects, so after one (an update, most of
  // all) it reloads to run the build the server now serves.
  let instance: string | null = null;
  $effect(() => {
    const id = app.state?.update.instanceId;
    if (!id) return;
    if (instance === null) instance = id;
    else if (id !== instance) reloadFresh();
  });

  // ---- the panel: which way it opens from the circle, and how much of it fits ----
  const roomDown = $derived(H - FILLET - 26 - (cy + HEAD));
  const roomUp = $derived(cy - HEAD - FILLET - 26);
  const bodyShown = $derived(Math.max(0, Math.min(bodyNatural, dir === 'down' ? roomDown : roomUp)));
  const panelTop = $derived(dir === 'down' ? cy - HEAD : cy - HEAD - bodyShown - 10);
  const panelBottom = $derived(dir === 'down' ? cy + HEAD + bodyShown + 10 : cy + HEAD);
  const bodyTop = $derived(dir === 'down' ? cy + HEAD : cy - HEAD - bodyShown);

  const folded = $derived(blob({ w: W, cy, dist, r: R, attach, spread: SPREAD }));
  const opened = $derived(panel({ w: W, top: panelTop, bottom: panelBottom, width: PW, corner: 16, fillet: FILLET }));
  const shape = $derived(t === 0 ? folded : morph(folded, opened, t));
  // ---- motion: one tween per thing that moves, a new one replacing the last ----
  function channel() {
    let id = 0;
    return (ms: number, ease: (x: number) => number, step: (k: number) => void) =>
      new Promise<void>((done) => {
        const me = ++id;
        const d = dur(ms);
        if (!d) {
          step(1);
          return done();
        }
        const t0 = performance.now();
        const tick = (now: number) => {
          if (me !== id) return done();
          const x = Math.min(1, (now - t0) / d);
          step(ease(x));
          if (x < 1) requestAnimationFrame(tick);
          else done();
        };
        requestAnimationFrame(tick);
      });
  }
  const morphTo = channel();
  const fadeTo = channel();
  const snapTo = channel();
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function expand() {
    if (open) return;
    open = true;
    // Down from the circle when it fits, else up; when neither does, the roomier way, scrolling.
    dir = bodyNatural <= roomDown ? 'down' : bodyNatural <= roomUp ? 'up' : roomDown >= roomUp ? 'down' : 'up';
    const t0 = t;
    void morphTo(460, (x) => easeOutBack(x, 1.1), (k) => (t = t0 + (1 - t0) * k));
    await wait(dur(130));
    if (!open) return;
    const c0 = content;
    void fadeTo(240, easeOut, (k) => (content = c0 + (1 - c0) * k));
  }

  async function collapse() {
    clearTimeout(linger);
    if (!open) return;
    open = false;
    const c0 = content;
    void fadeTo(110, easeOut, (k) => (content = c0 * (1 - k)));
    await wait(dur(60));
    if (open) return;
    const t0 = t;
    void morphTo(320, easeInOut, (k) => (t = t0 * (1 - k)));
  }

  // ---- the mouse: through the strip, except over the widget ----
  let interactive = false;
  function setInteractive(on: boolean) {
    if (on === interactive) return;
    interactive = on;
    void bridge?.setInteractive(on);
  }
  let linger: ReturnType<typeof setTimeout> | undefined;
  function track(e: MouseEvent) {
    if (press) return;
    const over = !!(document.elementFromPoint(e.clientX, e.clientY) as Element | null)?.closest('.wg-hit');
    hovering = over;
    setInteractive(over);
    if (!open) return;
    if (over) clearTimeout(linger);
    else {
      clearTimeout(linger);
      linger = setTimeout(() => void collapse(), LINGER_MS);
    }
  }
  function left() {
    if (press) return;
    hovering = false;
    setInteractive(false);
    if (open) {
      clearTimeout(linger);
      linger = setTimeout(() => void collapse(), LINGER_MS);
    }
  }

  // Where the widget is in the window. Linux can't pass the mouse through a window by itself: the window takes
  // its shape instead. Elsewhere the window watches for the mouse coming over it (desktop/main.js).
  $effect(() => {
    if (!placed || !bridge) return;
    const ps = [shape.start, ...shape.segs.flat()];
    const xs = ps.map((p) => (edge === 'right' ? p[0] : W - p[0]));
    const ys = ps.map((p) => p[1]);
    const x = Math.min(...xs) - 8;
    const y = Math.min(...ys) - 8;
    void bridge.setRegion({ x, y, width: Math.max(...xs) + 8 - x, height: Math.max(...ys) + 8 - y });
  });

  // Every second while the page runs: a window whose page has stopped (hung, broken by an error, or drawing no
  // frames) reloads it. A frame asked for each second says when the last one was drawn.
  let frameAt = 0;
  $effect(() => {
    void app.now;
    requestAnimationFrame(() => (frameAt = Date.now()));
    void bridge?.alive?.({ hidden: document.hidden, frameAt });
  });

  // ---- dragging: along the edge it slides; away from it, it comes loose and joins the side it is let go nearer ----
  let press: { id: number; sx: number; sy: number; gx: number; gy: number; moved: boolean; loose: boolean } | null = null;
  let dragged = false;
  let raf = 0;
  const circleX = () => (edge === 'right' ? W - dist : dist);

  function down(e: PointerEvent) {
    if (open || e.button !== 0) return;
    press = { id: e.pointerId, sx: e.screenX, sy: e.screenY, gx: e.clientX - circleX(), gy: e.clientY - cy, moved: false, loose: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    if (!p.moved && Math.hypot(e.screenX - p.sx, e.screenY - p.sy) < 4) return;
    p.moved = true;
    const fromEdge = edge === 'right' ? W - e.clientX : e.clientX;
    if (!p.loose && bridge && fromEdge > LOOSEN) {
      p.loose = true;
      const a0 = attach;
      void snapTo(180, easeOut, (k) => (attach = a0 * (1 - k)));
    }
    if (p.loose && bridge) {
      // The circle keeps its place in the window, and the window follows the pointer.
      const x = e.screenX - p.gx - circleX();
      const y = e.screenY - p.gy - cy;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => void bridge.moveTo(x, y));
    } else {
      cy = clampCy(e.clientY - p.gy);
    }
  }
  async function up(e: PointerEvent) {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    press = null;
    if (!p.moved) return;
    dragged = true;
    cancelAnimationFrame(raf);
    if (!p.loose || !bridge) {
      void bridge?.place(cy / H);
      return;
    }
    // Where the circle was let go, on the screen; the window then jumps to that side's edge.
    const sx = e.screenX - p.gx;
    const sy = e.screenY - p.gy;
    hidden = true;
    await frame();
    const res = await bridge.dock(sx, sy);
    let from = DIST;
    if (res) {
      edge = res.edge;
      cy = clampCy(sy - res.y);
      from = Math.min(Math.max(res.edge === 'right' ? res.x + W - sx : sx - res.x, DIST), W - R - 4);
    }
    dist = from;
    await frame();
    hidden = false;
    // It flows back into the edge from where it was let go.
    void snapTo(520, (x) => easeOutBack(x, 1.4), (k) => {
      attach = k;
      dist = from + (DIST - from) * k;
    });
  }
  function click() {
    if (dragged) {
      dragged = false;
      return;
    }
    if (open) void collapse();
    else void expand();
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      void collapse();
    }
  }

  /** "42", "4.2"; "–" without a reading. The % sign is drawn on its own. */
  const num = (v: number | null) => pct(v).replace('%', '');
  // The gauge's 270° arc, open at the bottom like the app's gauges; drawn from the bottom left round to the bottom right.
  const K = Math.SQRT1_2;
  const arcPath = (r: number) => `M ${R - r * K} ${R + r * K} A ${r} ${r} 0 1 1 ${R + r * K} ${R + r * K}`;
  const share = $derived(used === null ? 0 : Math.max(0, Math.min(100, used)));
  const budgetDeg = $derived(budget === null ? null : 2.7 * Math.max(0, Math.min(100, budget)));
  const summary = $derived(
    !live
      ? '5-hour limit: not connected to Clauto'
      : (used === null
          ? '5-hour limit: no usage reading yet'
          : `5-hour limit: ${pct(used)} used${counted > 1 ? ` on average over ${counted} accounts` : ''}` +
            resets.map((x) => `; ${PROVIDER_SHORT[x.p]} resets ${resetAt(x.at, app.now)}`).join('')) +
        (ap?.working ? `. Autopilot working${cur ? ` on ${cur.title}` : ''}` : ap?.mode === 'paused' ? '. Autopilot paused' : ''),
  );
  /** Where a reading comes from, when it isn't the provider's own report. */
  function note(r: { p: Provider; source: string; error: string | null }): string {
    if (r.error && (r.source === 'none' || r.source === 'api')) return 'check in Clauto';
    if (r.source === 'none') return 'no reading yet';
    if (r.source === 'local') return 'estimated';
    if (r.source === 'api') return 'API budget';
    return '';
  }
  /** The panel's text slides out of the edge as it appears. */
  const reveal = $derived(
    `opacity: ${content}; transform: translateX(${(1 - content) * 14 * (edge === 'right' ? 1 : -1)}px); visibility: ${content > 0.01 ? 'visible' : 'hidden'};`,
  );
  const idle = $derived(!open && t === 0 && !hovering && !press);
  // Pointed at while folded, the middle of the circle swaps the percentage for the countdowns.
  const showTimes = $derived(resets.length > 0 && hovering && !open && t === 0 && !press);
  // Every 3 seconds the countdowns give way to the times they reach, and back.
  const showClocks = $derived(showTimes && Math.floor(app.now / 3000) % 2 === 1);
  // Clauto's own app window, as the launcher opens it; a browser tab only if that can't be done.
  async function openApp() {
    try {
      await api.post('/open-window');
    } catch {
      if (bridge) void bridge.openApp();
      else window.open('/', '_blank');
    }
  }
</script>

<svelte:window onkeydown={key} onmousemove={track} onmouseout={(e) => !e.relatedTarget && left()} />

<div
  class="wg-strip wg-{edge}"
  class:wg-browser={!bridge}
  class:wg-idle={idle}
  class:wg-hidden={hidden || !placed}
  bind:clientWidth={W}
  bind:clientHeight={H}
>
  <svg class="wg-shape" width={W} height={H} viewBox="0 0 {W} {H}" aria-hidden="true">
    <path class="wg-fill wg-hit" d={fillPath(shape)} />
    <path class="wg-rim" d={rimPath(shape)} />
  </svg>

  <button
    type="button"
    class="wg-dot wg-hit"
    style="{edge}: {dist - R}px; top: {cy - R}px"
    aria-label={open ? 'Hide details' : `${summary}. Show details`}
    aria-expanded={open}
    title={open ? undefined : summary}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onlostpointercapture={up}
    onclick={click}
  >
    <svg class="wg-dial" width={2 * R} height={2 * R} viewBox="0 0 {2 * R} {2 * R}" aria-hidden="true">
      <!-- Each account's time left in its window, on the outer ring, in its own colour. -->
      {#each timers as x (x.p)}
        <path class="wg-time-track wg-p-{x.p}" d={arcPath(OUTER)} pathLength="100" style="stroke-dasharray: {x.len} 200; stroke-dashoffset: {-x.from}" />
        {#if x.fill > 0.5}
          <path class="wg-time wg-p-{x.p}" d={arcPath(OUTER)} pathLength="100" style="stroke-dasharray: {x.fill} 200; stroke-dashoffset: {-x.fillFrom}" />
        {/if}
      {/each}
      <!-- The gauge: average use on the arc, the autopilot budget as the orange dot riding it. -->
      <path class="wg-track" d={arcPath(ARC)} />
      <path class="wg-arc" class:wg-empty={share <= 0} d={arcPath(ARC)} pathLength="100" style="stroke-dashoffset: {100 - share}" />
      {#if budgetDeg !== null}
        <g class="wg-budget" style="transform: rotate({budgetDeg}deg); transform-origin: {R}px {R}px">
          <circle cx={R - ARC * K} cy={R + ARC * K} r="2.6" />
        </g>
      {/if}
    </svg>
    <span class="wg-value tabular" class:wg-away={showTimes}>
      <span class="wg-num" class:wg-over={over}>{num(used)}{#if used !== null}<small>%</small>{/if}</span>
    </span>
    <span class="wg-unit" class:wg-away={showTimes} aria-hidden="true">5h</span>
    {#if resets.length}
      <span class="wg-times tabular" class:wg-away={!showTimes} aria-hidden="true">
        {#each resets as x (x.p)}
          <span class="wg-time-line" class:wg-clock={showClocks}><span class="wg-sq wg-p-{x.p}"></span>{showClocks ? clockTight(x.at) : x.clock}</span>
        {/each}
      </span>
    {/if}
    {#if pip}<span class="wg-pip wg-pip-{pip}" aria-hidden="true"></span>{/if}
  </button>

  <div class="wg-head wg-hit" style="{edge}: {DIST + R + 10}px; top: {cy - HEAD}px; width: {PW - DIST - R - 26}px; height: {2 * HEAD}px; {reveal}" aria-hidden={!open}>
    <span class="wg-eyebrow">{counted > 1 ? `5-hour · average of ${counted}` : '5-hour window'}</span>
    <span class="wg-big tabular" class:wg-over={over}>{num(used)}{#if used !== null}<small>%</small>{/if}{#if budget !== null && used !== null}<span class="wg-of">{over ? 'over' : 'of'} {pct(budget)}</span>{/if}</span>
    <span class="wg-sub tabular">
      {#if !live}
        {app.auth.needed ? 'Open Clauto to sign in' : 'Connecting to Clauto…'}
      {:else if used === null}
        No usage reading yet
      {:else}
        Week {pct(week)}{resets.length ? ` · ↻ ${resetAt(Math.min(...resets.map((x) => x.at)), app.now)}` : ''}
      {/if}
    </span>
  </div>

  {#snippet limit(label: string, g: GaugeView)}
    <span class="wg-limit-name">{label}</span>
    <Meter size="sm" label={g.label} value={g.value} limit={g.limit} />
    <strong class="wg-limit-pct tabular" class:wg-over={isOver(g)}>{pct(g.value)}</strong>
    <span class="wg-limit-reset tabular">{g.resetsAt && g.resetsAt > app.now ? `↻ ${resetAt(g.resetsAt, app.now)}` : 'No reset yet'}</span>
  {/snippet}

  <section class="wg-body wg-hit" style="{edge}: 12px; width: {PW - 24}px; top: {bodyTop}px; height: {bodyShown}px; overflow-y: {bodyNatural > bodyShown ? 'auto' : 'hidden'}; {reveal}" aria-label="Autopilot, and 5-hour and weekly use by account" inert={!open}>
    <div class="wg-body-in" bind:offsetHeight={bodyNatural}>
      {#if ap}
        <div class="wg-sec" aria-label="Autopilot">
          <div class="wg-sec-head">
            <span class="wg-eyebrow">{cur ? 'Now playing' : next ? 'Up next' : 'Autopilot'}</span>
            <span class="wg-state tabular"><StatusDot tone={ap.tone} size="sm" />{ap.short}{ap.timeShort ? ` · ${ap.timeShort}` : ''}</span>
          </div>
          <div class="wg-card">
            {#if mark}<span class="wg-mono" style="--c: {mark.color}" aria-hidden="true">{mark.letters}</span>{:else}<span class="wg-mono wg-mono-empty" aria-hidden="true"><Icon name="board" size={15} /></span>{/if}
            <span class="wg-card-txt">
              <span class="wg-card-t" title={cardTitle}>{cardTitle}</span>
              <span class="wg-card-sub tabular">{cardSub}</span>
            </span>
            <button
              type="button"
              class="wg-play"
              aria-label={enabled ? (ap.working ? 'Pause after this card' : 'Pause autopilot') : ap.mode === 'paused' ? 'Resume autopilot' : 'Start autopilot'}
              title={enabled ? (ap.working ? 'Pause after this card' : 'Pause') : ap.mode === 'paused' ? 'Resume' : 'Start autopilot'}
              aria-busy={!!pending.autopilot || undefined}
              disabled={!enabled && !anyEnabled}
              onclick={play}
            >
              {#if pending.autopilot === 'start' || pending.autopilot === 'pause'}<Spinner size={14} />{:else}<Icon name={enabled ? 'pause' : 'play'} size={15} fill={!enabled} />{/if}
            </button>
          </div>
          <div class="wg-stages" role="img" aria-label={stage >= 0 ? `Stage ${stage + 1} of ${STAGES.length}: ${STAGES[stage]}` : 'No card in progress'}>
            {#each STAGES as name, i (name)}
              <span class="wg-seg" class:wg-done={i < stage} class:wg-now={i === stage} title={name}></span>
            {/each}
          </div>
        </div>
      {/if}

      {#each rows as r (r.p)}
        <div class="wg-sec" aria-label="{PROVIDER_NAMES[r.p]}: 5-hour {pct(r.g.window.value)}, week {pct(r.g.week.value)}">
          <div class="wg-sec-head">
            <span class="wg-eyebrow wg-name"><span class="wg-sq wg-p-{r.p}" aria-hidden="true"></span>{PROVIDER_SHORT[r.p]}</span>
            {#if note(r)}<span class="wg-note">{note(r)}</span>{/if}
          </div>
          <div class="wg-limits">
            {@render limit(r.p === 'codex' ? 'Window' : '5h', r.g.window)}
            {@render limit('Week', r.g.week)}
          </div>
        </div>
      {/each}

      <footer class="wg-foot">
        <span class="wg-link"><StatusDot tone={app.connected ? 'good' : 'warning'} size="sm" />{app.connected ? 'Live' : 'Reconnecting'}</span>
        {#if bridge}
          <button type="button" class="wg-pill wg-pill-quiet" onclick={() => void setDesktopWidget(false)} title="Turn the desktop widget off (turn it back on from Clauto's sidebar)">
            Turn off
          </button>
        {/if}
        <button type="button" class="wg-pill" onclick={openApp}>Open Clauto<Icon name="external" size={12} /></button>
      </footer>
    </div>
  </section>
</div>

<style>
  .wg-strip {
    position: fixed;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    user-select: none;
    color: var(--ink-1);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
  }
  /* In a browser tab: the same strip, at the right of the page. */
  .wg-browser {
    inset: 0 0 0 auto;
    width: 340px;
  }
  .wg-hidden {
    visibility: hidden;
  }
  .wg-hit {
    pointer-events: auto;
  }

  .wg-shape {
    position: absolute;
    inset: 0;
    overflow: visible;
    pointer-events: none;
    transition: opacity var(--dur-3, 220ms) var(--ease-out, ease-out);
  }
  .wg-left .wg-shape {
    transform: scaleX(-1);
  }
  /* Flat, like the app's panels: one surface, a hairline, and a soft shadow off the desktop. */
  .wg-fill {
    fill: var(--surface-1);
    pointer-events: visiblePainted;
    filter: drop-shadow(0 8px 18px rgb(0 0 0 / 0.22)) drop-shadow(0 1px 2px rgb(0 0 0 / 0.14));
  }
  .wg-rim {
    fill: none;
    stroke: var(--line);
    stroke-width: 1;
    pointer-events: none;
  }
  /* Folded and left alone it stays faint, until the pointer comes near. */
  .wg-idle .wg-shape,
  .wg-idle .wg-dot {
    opacity: 0.62;
  }

  .wg-dot {
    position: absolute;
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--ink-1);
    cursor: grab;
    touch-action: none;
    transition: opacity var(--dur-3, 220ms) var(--ease-out, ease-out);
  }
  .wg-dot:active {
    cursor: grabbing;
  }
  .wg-dot[aria-expanded='true'] {
    cursor: pointer;
  }
  .wg-dial {
    position: absolute;
    inset: 0;
    overflow: visible;
  }
  /* The gauge, as the app draws its gauges: the usage blue sweeping up the arc, the budget an orange dot on it. */
  .wg-track,
  .wg-arc {
    fill: none;
    stroke-width: 3.5;
    stroke-linecap: round;
  }
  .wg-track {
    stroke: var(--usage-track);
  }
  .wg-arc {
    stroke: url(#clauto-usage-grad) var(--usage);
    stroke-dasharray: 100 100;
    transition:
      stroke-dashoffset var(--dur-data, 600ms) var(--ease-out, ease-out),
      opacity var(--dur-3, 220ms);
  }
  .wg-arc.wg-empty {
    opacity: 0;
  }
  .wg-budget {
    transition: transform var(--dur-data, 600ms) var(--ease-in-out, ease-in-out);
  }
  .wg-budget circle {
    fill: var(--limit);
    stroke: var(--surface-1);
    stroke-width: 1.5;
  }
  /* Around it, each account's part of the time ring, in the colour the app marks that account with. */
  .wg-time-track,
  .wg-time {
    fill: none;
    stroke-width: 2;
    stroke-linecap: round;
  }
  .wg-time {
    transition:
      stroke-dasharray var(--dur-4, 320ms) var(--ease-out, ease-out),
      stroke-dashoffset var(--dur-4, 320ms) var(--ease-out, ease-out);
  }
  .wg-time-track {
    --c: var(--limit);
    stroke: color-mix(in oklab, var(--c) 20%, transparent);
  }
  .wg-time {
    --c: var(--limit);
    stroke: var(--c);
  }
  .wg-p-codex {
    --c: var(--series-aqua);
  }
  .wg-p-antigravity {
    --c: var(--series-violet);
  }
  /* The square each account is marked with, as on the Cockpit's usage card. */
  .wg-sq {
    --c: var(--limit);
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 1.5px;
    background: var(--c);
  }
  .wg-sq.wg-p-codex {
    --c: var(--series-aqua);
  }
  .wg-sq.wg-p-antigravity {
    --c: var(--series-violet);
  }

  /* The percentage and the countdowns share the middle, one fading out as the other comes in. */
  .wg-value,
  .wg-times,
  .wg-unit {
    grid-area: 1 / 1;
    transition:
      opacity var(--dur-2, 160ms) var(--ease-out, ease-out),
      transform var(--dur-2, 160ms) var(--ease-out, ease-out);
  }
  .wg-away {
    opacity: 0;
    transform: scale(0.9);
  }
  .wg-value {
    position: relative;
    line-height: 1;
    margin-top: -2px;
  }
  .wg-num {
    font-size: 14px;
    font-weight: 650;
    letter-spacing: -0.03em;
  }
  .wg-num small,
  .wg-big small {
    margin-left: 0.5px;
    font-size: 0.6em;
    font-weight: 600;
    color: var(--ink-3);
  }
  .wg-over,
  .wg-over small {
    color: var(--critical-ink);
  }
  /* In the gauge's opening at the bottom. */
  .wg-unit {
    position: relative;
    align-self: end;
    margin-bottom: 7px;
    font-size: 7.5px;
    line-height: 8px;
    font-weight: 650;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .wg-times {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    font-size: 9px;
    font-weight: 650;
    line-height: 10px;
    letter-spacing: -0.02em;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .wg-time-line {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .wg-time-line .wg-sq {
    width: 4px;
    height: 4px;
    border-radius: 1px;
  }
  .wg-clock {
    color: var(--ink-1);
  }
  /* Autopilot at work: a blue pip at the circle's shoulder, breathing; paused, an amber one. */
  .wg-pip {
    position: absolute;
    top: 5px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    box-shadow: 0 0 0 2px var(--surface-1);
  }
  .wg-right .wg-pip {
    left: 5px;
  }
  .wg-left .wg-pip {
    right: 5px;
  }
  .wg-pip-work {
    background: var(--usage);
    animation: wg-breathe 2.4s var(--ease-in-out, ease-in-out) infinite;
  }
  .wg-pip-paused {
    background: var(--warning);
  }
  @keyframes wg-breathe {
    50% {
      box-shadow:
        0 0 0 2px var(--surface-1),
        0 0 0 5px color-mix(in oklab, var(--usage) 28%, transparent);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .wg-pip-work {
      animation: none;
    }
  }

  .wg-head,
  .wg-body {
    position: absolute;
  }
  /* Next to the circle, the header reads towards it. */
  .wg-head {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
  }
  .wg-right .wg-head {
    align-items: flex-end;
    text-align: right;
  }
  .wg-eyebrow {
    font-size: calc(10px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .wg-big {
    display: inline-flex;
    align-items: baseline;
    font-size: calc(24px * var(--fs, 1));
    line-height: calc(28px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.04em;
  }
  .wg-of {
    margin-left: 6px;
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 550;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .wg-sub {
    color: var(--ink-3);
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    white-space: nowrap;
  }

  /* It scrolls only when the screen is too short for it. */
  .wg-body {
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  /* Its own block, so the first section's margin counts in its measured height. */
  .wg-body-in {
    display: flow-root;
  }
  /* Sections as on the app's panels: a hairline between them and an uppercase eyebrow heading each. */
  .wg-sec {
    margin-top: 10px;
    padding: 10px 4px 2px;
    border-top: 1px solid var(--line-subtle);
  }
  .wg-sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 18px;
  }
  .wg-name {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    color: var(--ink-2);
  }
  .wg-state,
  .wg-note {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--ink-3);
    font-size: calc(11px * var(--fs, 1));
    white-space: nowrap;
  }

  /* Now playing: the project's monogram, the card, and play/pause, as the player bar has them. */
  .wg-card {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    margin-top: 8px;
  }
  .wg-mono {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 9px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 12px;
    font-weight: 700;
  }
  .wg-mono-empty {
    background: var(--surface-3);
    color: var(--ink-3);
  }
  .wg-card-txt {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .wg-card-t,
  .wg-card-sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wg-card-t {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 600;
  }
  .wg-card-sub {
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    color: var(--ink-3);
  }
  .wg-play {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: var(--ink-1);
    color: var(--ink-inverse);
    transition:
      transform var(--dur-1, 100ms) var(--ease-out, ease-out),
      opacity var(--dur-2, 160ms);
  }
  .wg-play:active:not(:disabled) {
    transform: scale(0.94);
  }
  .wg-play:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
  .wg-stages {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 3px;
    margin-top: 10px;
  }
  .wg-seg {
    height: 3px;
    border-radius: 2px;
    background: var(--line);
    transition: background-color var(--dur-3, 220ms);
  }
  .wg-seg.wg-done {
    background: var(--good);
  }
  .wg-seg.wg-now {
    background: linear-gradient(90deg, var(--usage-hi), var(--usage));
  }

  /* An account: label | bar with the limit notch | reading, and under the bar when it resets. */
  .wg-limits {
    display: grid;
    grid-template-columns: 3.4em minmax(0, 1fr) 3.2em;
    align-items: center;
    gap: 0 10px;
    margin-top: 6px;
  }
  .wg-limit-name {
    color: var(--ink-2);
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 550;
  }
  .wg-limit-pct {
    text-align: right;
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 650;
  }
  .wg-limit-reset {
    grid-column: 2 / -1;
    margin-bottom: 4px;
    color: var(--ink-3);
    font-size: calc(10.5px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .wg-foot {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
    padding: 10px 0 2px;
    border-top: 1px solid var(--line-subtle);
  }
  .wg-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-right: auto;
    padding-left: 4px;
    color: var(--ink-3);
    font-size: calc(11px * var(--fs, 1));
  }
  /* The app's pills, at its small size. */
  .wg-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-full, 999px);
    background: var(--surface-1);
    color: var(--ink-1);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 550;
    white-space: nowrap;
    transition:
      border-color var(--dur-2, 160ms),
      background-color var(--dur-2, 160ms);
  }
  .wg-pill:hover {
    border-color: var(--line-strong);
  }
  .wg-pill-quiet {
    border-color: transparent;
    color: var(--ink-3);
  }
  .wg-pill-quiet:hover {
    border-color: transparent;
    background: var(--hover);
    color: var(--ink-2);
  }
</style>
