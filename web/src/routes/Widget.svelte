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
  import { setDesktopWidget } from '../lib/actions.ts';
  import { api } from '../lib/api.ts';
  import { reloadFresh } from '../lib/reload.ts';
  import { clockTight, pct, resetAt } from '../lib/format.ts';
  import { dur } from '../lib/motion.svelte.ts';
  import { averageGauges, gauges, type GaugeView } from '../shell/status.svelte.ts';
  import { blob, easeInOut, easeOut, easeOutBack, fillPath, morph, panel, rimPath } from '../components/widget/shape.ts';
  import { heat, heatInk } from '../components/widget/heat.ts';
  import StatusDot from '../ui/StatusDot.svelte';
  import Icon from '../components/Icon.svelte';

  // The desktop widget. Its window (desktop/main.js) is a see-through strip down one side of the screen;
  // this page draws in it a circle grown out of the edge, with how much of the 5-hour limit is used on
  // average over the accounts, coloured by how close that is to 100%, and opens it into a panel grown
  // out of the edge the same way, with each account's 5-hour and weekly use. The mouse goes through the strip
  // everywhere but the widget. Drag the circle along the edge to move it, or away from the edge to carry
  // it to the other side. Opened in a browser it draws the same at the right of the page.
  const bridge = typeof window !== 'undefined' ? window.clautoWidget : undefined;

  /** The circle: its radius, the usage ring's, the time ring's around it, and how far its centre is from the edge. */
  const R = 26;
  const RING = 17;
  const OUTER = 21.5;
  const DIST = 32;
  /** Between one provider's part of the time ring and the next, in degrees (the round ends take some of it). */
  const SEG_GAP = 20;
  const OUTER_LEN = 2 * Math.PI * OUTER;
  /** The 5-hour window, for how much of it is left. */
  const WINDOW_MS = 5 * 3600_000;
  /** How far along the edge the circle's fillets reach beyond it. */
  const SPREAD = 30;
  /** The open panel: its width, half its header's height (the circle sits in the middle of it), its fillets. */
  const PW = 300;
  const HEAD = 32;
  const FILLET = 20;
  /** Dragged this far from the edge, the circle comes loose and the window follows the pointer. */
  const LOOSEN = 110;
  /** Gone from under the pointer this long, the open panel folds. */
  const LINGER_MS = 1400;

  const live = $derived(app.connected && !!app.state);
  // The average of the accounts that report usage, like the Usage panel's Average row.
  const avg = $derived(live ? averageGauges() : null);
  const used = $derived(avg?.window.value ?? null);
  const week = $derived(avg?.week.value ?? null);
  const counted = $derived(avg?.of.length ?? 0);
  const rows = $derived(
    live && app.state
      ? providers().map((p) => ({ p, g: gauges(p)!, source: app.state!.providerUsage[p].source, error: app.state!.providerErrors[p] }))
      : [],
  );
  // The time left until each provider's 5-hour limit resets: around the usage ring, a ring shared out between
  // the providers (all of it for one, a half each for two, …), each part in its own colour emptying like a timer;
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
  /** Each provider's part, clockwise from the top in the order the countdowns read; empty until its window starts.
   *  What is left sits at the part's far end, so the gap opens at its start and sweeps round like a clock hand. */
  const timers = $derived.by(() => {
    const n = rows.length;
    const span = 360 / Math.max(1, n);
    const len = n > 1 ? span - SEG_GAP : 360;
    const px = (deg: number) => (deg / 360) * OUTER_LEN;
    return rows.map((r, i) => {
      const share = resets.find((x) => x.p === r.p)?.share ?? 0;
      const from = -90 + i * span + (n > 1 ? SEG_GAP / 2 : 0);
      return { p: r.p, from, track: px(len), fillFrom: from + len * (1 - share), fill: px(len * share) };
    });
  });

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
  const bodyTop = $derived(dir === 'down' ? cy + HEAD - 2 : cy - HEAD - bodyShown + 2);

  const folded = $derived(blob({ w: W, cy, dist, r: R, attach, spread: SPREAD }));
  const opened = $derived(panel({ w: W, top: panelTop, bottom: panelBottom, width: PW, fillet: FILLET }));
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
  const RING_LEN = 2 * Math.PI * RING;
  const share = $derived(used === null ? 0 : Math.max(0, Math.min(1, used / 100)));
  const summary = $derived(
    !live
      ? '5-hour limit: not connected to Clauto'
      : used === null
        ? '5-hour limit: no usage reading yet'
        : `5-hour limit: ${pct(used)} used${counted > 1 ? ` on average over ${counted} accounts` : ''}` +
          resets.map((x) => `; ${PROVIDER_SHORT[x.p]} resets ${resetAt(x.at, app.now)}`).join(''),
  );
  /** Where a reading comes from, when it isn't the provider's own report. */
  function note(r: { p: Provider; source: string; error: string | null }): string {
    if (r.error && (r.source === 'none' || r.source === 'api')) return 'check this account in Clauto';
    if (r.source === 'none') return 'no reading yet';
    if (r.source === 'local') return 'estimated by Clauto';
    if (r.source === 'api') return 'API key: % of your spending budget';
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
    <defs>
      <!-- Darker where it meets the screen's edge, as if it came out of it. -->
      <linearGradient id="wg-fill" x1="1" x2="0" y1="0" y2="0">
        <stop offset="0" style="stop-color: var(--surface-2)" />
        <stop offset="0.45" style="stop-color: var(--surface-raised)" />
      </linearGradient>
    </defs>
    <path class="wg-fill wg-hit" d={fillPath(shape)} fill="url(#wg-fill)" />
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
      <circle class="wg-track" cx={R} cy={R} r={RING} />
      <circle class="wg-arc" cx={R} cy={R} r={RING} stroke-dasharray="{share * RING_LEN} {RING_LEN}" transform="rotate(-90 {R} {R})" />
      {#each timers as x (x.p)}
        <circle class="wg-time-track" class:wg-codex={x.p === 'codex'} class:wg-antigravity={x.p === 'antigravity'} cx={R} cy={R} r={OUTER} stroke-dasharray="{x.track} {OUTER_LEN}" transform="rotate({x.from} {R} {R})" />
        {#if x.fill > 0}
          <circle class="wg-time" class:wg-codex={x.p === 'codex'} class:wg-antigravity={x.p === 'antigravity'} cx={R} cy={R} r={OUTER} stroke-dasharray="{x.fill} {OUTER_LEN}" transform="rotate({x.fillFrom} {R} {R})" />
        {/if}
      {/each}
    </svg>
    <span class="wg-value tabular" class:wg-away={showTimes}>
      <span class="wg-num" style:color={live && used !== null && used > 50 ? heatInk(used) : undefined}>{num(used)}{#if used !== null}<small>%</small>{/if}</span>
      <span class="wg-unit">5h</span>
    </span>
    {#if resets.length}
      <span class="wg-times tabular" class:wg-away={!showTimes} aria-hidden="true">
        {#each resets as x (x.p)}
          {#if showClocks}
            <span class="wg-time-line wg-clock" class:wg-codex={x.p === 'codex'} class:wg-antigravity={x.p === 'antigravity'}>{clockTight(x.at)}</span>
          {:else}
            <span class="wg-time-line"><span class="wg-mark" class:wg-codex={x.p === 'codex'} class:wg-antigravity={x.p === 'antigravity'}>{x.p === 'claude' ? '✳' : x.p === 'codex' ? '⌘' : '✦'}</span>{x.clock}</span>
          {/if}
        {/each}
      </span>
    {/if}
  </button>

  <div class="wg-head wg-hit" style="{edge}: {DIST + R + 8}px; top: {cy - HEAD}px; width: {PW - DIST - R - 22}px; height: {2 * HEAD}px; {reveal}" aria-hidden={!open}>
    <div class="wg-big tabular" style:color={heatInk(used)}>{pct(used)}<span>of the 5-hour limit</span></div>
    <div class="wg-sub tabular">
      {#if !live}
        {app.auth.needed ? 'Open Clauto to sign in' : 'Connecting to Clauto…'}
      {:else if used === null}
        No usage reading yet
      {:else}
        Week {pct(week)}{counted > 1 ? ` · average of ${counted} accounts` : ''}
      {/if}
    </div>
  </div>

  {#snippet limit(label: string, g: GaugeView, what: string)}
    <div class="wg-limit">
      <span class="wg-limit-name">{label}</span>
      <span class="wg-bar" title="{what}: {pct(g.limit)}">
        <span class="wg-bar-fill" style="width: {Math.max(0, Math.min(100, g.value ?? 0))}%; background: {heat(g.value)}"></span>
        <span class="wg-bar-mark" style="left: {Math.max(0, Math.min(100, g.limit))}%"></span>
      </span>
      <strong class="wg-limit-pct tabular" style:color={heatInk(g.value)}>{pct(g.value)}</strong>
      {#if g.resetsAt}<span class="wg-limit-reset tabular">resets {resetAt(g.resetsAt, app.now)}</span>{/if}
    </div>
  {/snippet}

  <section class="wg-body wg-hit" style="{edge}: 14px; width: {PW - 28}px; top: {bodyTop}px; height: {bodyShown}px; overflow-y: {bodyNatural > bodyShown ? 'auto' : 'hidden'}; {reveal}" aria-label="5-hour and weekly use by account" inert={!open}>
    <div class="wg-body-in" bind:offsetHeight={bodyNatural}>
      {#each rows as r (r.p)}
        <div class="wg-account" aria-label="{PROVIDER_NAMES[r.p]}: 5-hour {pct(r.g.window.value)}, week {pct(r.g.week.value)}">
          <div class="wg-account-head">
            <span class="wg-name"><span class="wg-mark" class:wg-codex={r.p === 'codex'} class:wg-antigravity={r.p === 'antigravity'} aria-hidden="true">{r.p === 'claude' ? '✳' : r.p === 'codex' ? '⌘' : '✦'}</span>{PROVIDER_SHORT[r.p]}</span>
            {#if note(r)}<span class="wg-note">{note(r)}</span>{/if}
          </div>
          {@render limit('5-hour', r.g.window, 'Autopilot budget')}
          {@render limit('Week', r.g.week, 'Weekly cap today')}
        </div>
      {/each}
      <footer class="wg-foot">
        <span class="wg-link"><StatusDot tone={app.connected ? 'good' : 'warning'} size="sm" />{app.connected ? 'Live' : 'Reconnecting'}</span>
        <button type="button" class="btn btn-ghost btn-sm" onclick={openApp}><Icon name="external" size={13} />Open Clauto</button>
        {#if bridge}
          <button type="button" class="btn btn-ghost btn-sm" onclick={() => void setDesktopWidget(false)} title="Turn the desktop widget off (turn it back on from the dashboard)">
            <Icon name="close" size={13} />Turn off
          </button>
        {/if}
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
  .wg-fill {
    pointer-events: visiblePainted;
    filter: drop-shadow(0 6px 14px rgb(0 0 0 / 0.26)) drop-shadow(0 1px 2px rgb(0 0 0 / 0.16));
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
    width: 52px;
    height: 52px;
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
  }
  /* Two rings, one weight: the average use in Clauto's usage blue (past 50% the number in the middle warms to amber and red),
     and around it each provider's part of the time ring in its own colour, for how much of its 5-hour window is left. */
  .wg-track,
  .wg-time-track {
    fill: none;
    stroke: var(--usage-track);
    stroke-width: 3;
  }
  .wg-arc,
  .wg-time {
    fill: none;
    stroke: var(--usage);
    stroke-width: 3;
    stroke-linecap: round;
    transition: stroke-dasharray var(--dur-4, 320ms) var(--ease-out, ease-out);
  }
  .wg-time-track {
    stroke: color-mix(in oklab, var(--limit) 22%, transparent);
    stroke-linecap: round;
  }
  .wg-time {
    stroke: var(--limit);
  }
  .wg-time-track.wg-codex {
    stroke: color-mix(in oklab, var(--series-aqua) 22%, transparent);
  }
  .wg-time.wg-codex {
    stroke: var(--series-aqua);
  }
  .wg-time-track.wg-antigravity { stroke: color-mix(in oklab, var(--series-violet) 22%, transparent); }
  .wg-time.wg-antigravity { stroke: var(--series-violet); }
  /* The percentage and the countdowns share the middle, one fading out as the other comes in. */
  .wg-value,
  .wg-times {
    grid-area: 1 / 1;
    transition:
      opacity var(--dur-2, 160ms) var(--ease-out, ease-out),
      transform var(--dur-2, 160ms) var(--ease-out, ease-out);
  }
  .wg-away {
    opacity: 0;
    transform: scale(0.9);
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
    gap: 2px;
  }
  .wg-time-line .wg-mark {
    font-size: 7px;
  }
  /* The reset times, each in its provider's colour in place of the mark. */
  .wg-clock {
    color: var(--limit);
  }
  .wg-clock.wg-codex {
    color: var(--series-aqua);
  }
  .wg-clock.wg-antigravity { color: var(--series-violet); }
  .wg-value {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1;
  }
  .wg-num {
    font-size: 13px;
    font-weight: 650;
    letter-spacing: -0.03em;
  }
  .wg-num small {
    margin-left: 0.5px;
    font-size: 8px;
    font-weight: 600;
  }
  .wg-unit {
    margin-top: 1px;
    font-size: 7px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--ink-3);
  }

  .wg-head,
  .wg-body {
    position: absolute;
  }
  .wg-head {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
  }
  /* Next to the circle, the header reads towards it. */
  .wg-right .wg-head {
    text-align: right;
  }
  .wg-big {
    font-size: calc(22px * var(--fs, 1));
    line-height: calc(26px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.04em;
  }
  .wg-big span {
    margin-left: 4px;
    font-size: calc(11px * var(--fs, 1));
    font-weight: 550;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .wg-sub {
    color: var(--ink-3);
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
  }
  /* It scrolls only when the screen is too short for it. */
  .wg-body {
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  /* Its own block, so the first row's margin counts in its measured height. */
  .wg-body-in {
    display: flow-root;
  }
  .wg-account {
    padding: 8px 2px 0;
    margin-top: 6px;
    border-top: 1px solid var(--line-subtle);
  }
  .wg-account-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .wg-name {
    display: flex;
    align-items: center;
    gap: 5px;
    font-weight: 600;
  }
  .wg-mark {
    color: var(--limit);
  }
  .wg-mark.wg-codex {
    color: var(--series-aqua);
  }
  .wg-mark.wg-antigravity { color: var(--series-violet); }
  .wg-note {
    color: var(--ink-3);
    font-size: calc(10px * var(--fs, 1));
  }
  .wg-limit {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) 38px;
    align-items: center;
    gap: 8px;
    margin-top: 5px;
  }
  .wg-limit-name,
  .wg-limit-reset {
    color: var(--ink-3);
    font-size: calc(11px * var(--fs, 1));
  }
  /* Under the bar: when the limit resets and how long until then. */
  .wg-limit-reset {
    grid-column: 2 / -1;
    margin-top: -4px;
    font-size: calc(10px * var(--fs, 1));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wg-limit-pct {
    text-align: right;
    font-weight: 650;
  }
  /* How much is used, with a mark at Clauto's own limit for autopilot: the window budget, or today's weekly cap. */
  .wg-bar {
    position: relative;
    height: 6px;
    border-radius: var(--r-full, 999px);
    background: var(--usage-track);
  }
  .wg-bar-fill {
    position: absolute;
    inset: 0 auto 0 0;
    border-radius: inherit;
    transition:
      width var(--dur-4, 320ms) var(--ease-out, ease-out),
      background var(--dur-4, 320ms) var(--ease-out, ease-out);
  }
  .wg-bar-mark {
    position: absolute;
    top: -2px;
    bottom: -2px;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--ink-3);
    opacity: 0.6;
  }
  .wg-foot {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-top: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--line-subtle);
  }
  .wg-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-right: auto;
    color: var(--ink-3);
    font-size: calc(11px * var(--fs, 1));
  }
  .wg-foot .btn {
    gap: 4px;
    height: 26px;
    padding-inline: 8px;
    font-size: calc(11px * var(--fs, 1));
  }
</style>
