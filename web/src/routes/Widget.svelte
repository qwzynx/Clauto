<script lang="ts" module>
  type Edge = 'left' | 'right';
  interface Layout {
    edge: Edge;
    /** How far down the widget sits, as a share of the strip's height. */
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
  import { app, providers } from '../lib/store.svelte.ts';
  import { setDesktopWidget } from '../lib/actions.ts';
  import { api } from '../lib/api.ts';
  import { reloadFresh } from '../lib/reload.ts';
  import { countdownShort } from '../lib/format.ts';
  import { dur } from '../lib/motion.svelte.ts';
  import { autopilotView } from '../shell/status.svelte.ts';
  import { easeOut, easeOutBack } from '../components/widget/shape.ts';
  import { PACE, paceOf, verdict, type PaceView } from '../components/widget/pace.ts';
  import StatusDot from '../ui/StatusDot.svelte';
  import Icon from '../components/Icon.svelte';

  // The desktop widget. Its window (desktop/main.js) is a see-through strip down one side of the screen; this page
  // draws in it a rectangle against the edge that says how well each account's week is being used: one upright bar
  // per account, filled with the week's use, a white tick where the week should be by now, the bar in the account's
  // own colour tinted yellow (plan going unused), green (used well) or red (running out before the reset), and the
  // worst of them as the verdict at the top. Pointed at, it widens with the numbers and a button out to the detailed
  // view; clicked, it opens a column per account; the button opens the same columns with the week day by day.
  // The mouse goes through the strip everywhere but the widget. Drag it along the edge to move it, or away from the
  // edge to carry it to the other side. Opened in a browser it draws the same at the right of the page.
  const bridge = typeof window !== 'undefined' ? window.clautoWidget : undefined;

  /** Bar sizes: folded and pointed at, and opened. */
  const BAR_W = 18;
  const BAR_H = 132;
  const OPEN_BAR_W = 26;
  const OPEN_BAR_H = 176;
  /** The opened widths, by how many accounts there are (the strip is 340px wide). */
  const MINIMAL_W = [168, 240, 300];
  const DETAILED_W = [188, 296, 336];
  /** Dragged this far past the widget from the edge, it comes loose and the window follows the pointer. */
  const LOOSEN = 60;
  /** How far from the edge it floats while loose. */
  const LOOSE_GAP = 14;
  /** Gone from under the pointer this long, the opened widget folds. */
  const LINGER_MS = 1400;
  /** Half the folded widget's height, give or take, so it never slides off the screen. */
  const HALF = 140;
  /** How long the box takes to change size (the --dur-3 token). */
  const RESIZE_MS = 220;

  const live = $derived(app.connected && !!app.state);
  const views = $derived<PaceView[]>(live && app.state ? providers().map((p) => paceOf(app.state!, p, app.now)) : []);
  const n = $derived(Math.max(1, Math.min(3, views.length)));
  const v = $derived(verdict(views));
  const nearest = $derived.by(() => {
    const at = views.map((x) => x.resetsAt).filter((t): t is number => t !== null && t > app.now);
    return at.length ? Math.min(...at) : null;
  });
  const ap = $derived(live ? autopilotView() : null);
  /** A pip in the corner says autopilot is at work (or paused on a card). */
  const pip = $derived(ap?.working ? 'work' : ap?.mode === 'paused' ? 'paused' : null);

  let W = $state(340);
  let H = $state(typeof window !== 'undefined' ? window.innerHeight : 800);
  let edge = $state<Edge>('right');
  let placed = $state(false);
  /** The widget's middle, px from the strip's top. */
  let cy = $state(0);
  /** How far its near side is from the edge: 0 against it, more while it is loose. */
  let inset = $state(0);
  let loose = $state(false);
  let open = $state<null | 'minimal' | 'detailed'>(null);
  let hovering = $state(false);
  let dragging = $state(false);
  /** For the frame the window jumps to the other side, so nothing flashes in between. */
  let hidden = $state(false);
  let contentH = $state(0);

  type Mode = 'folded' | 'hover' | 'minimal' | 'detailed';
  const mode = $derived<Mode>(open ?? (hovering && !dragging && !loose ? 'hover' : 'folded'));
  const boxW = $derived(
    mode === 'folded'
      ? Math.max(112, n * BAR_W + (n - 1) * 14 + 56)
      : mode === 'hover'
        ? Math.max(200, n * 62 + (n - 1) * 6 + 24)
        : mode === 'minimal'
          ? MINIMAL_W[n - 1]
          : DETAILED_W[n - 1],
  );
  const maxH = $derived(Math.max(120, H - 16));
  const boxH = $derived(Math.min(contentH, maxH));
  const top = $derived(Math.min(Math.max(cy - boxH / 2, 8), Math.max(8, H - boxH - 8)));
  const clampCy = (y: number) => Math.min(Math.max(y, Math.min(HALF, H / 2)), Math.max(Math.min(HALF, H / 2), H - HALF));

  onMount(() => {
    document.documentElement.classList.add('widget-mode');
    document.title = 'Clauto widget';
    const place = (l: Layout) => {
      edge = l.edge;
      cy = clampCy(l.ratio * H);
      placed = true;
    };
    if (bridge) {
      void bridge.layout().then(place);
      bridge.onLayout((l) => {
        collapse();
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

  // ---- motion: the box's size is a CSS transition; coming loose and flowing back are tweened here ----
  let snapId = 0;
  function snapTo(ms: number, ease: (x: number) => number, step: (k: number) => void) {
    return new Promise<void>((done) => {
      const me = ++snapId;
      const d = dur(ms);
      if (!d) {
        step(1);
        return done();
      }
      const t0 = performance.now();
      const tick = (now: number) => {
        if (me !== snapId) return done();
        const x = Math.min(1, (now - t0) / d);
        step(ease(x));
        if (x < 1) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
  }
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

  function expand(to: 'minimal' | 'detailed') {
    clearTimeout(linger);
    open = to;
  }
  function collapse() {
    clearTimeout(linger);
    open = null;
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
    clearTimeout(linger);
    if (!over) linger = setTimeout(collapse, LINGER_MS);
  }
  function left() {
    if (press) return;
    hovering = false;
    setInteractive(false);
    if (open) {
      clearTimeout(linger);
      linger = setTimeout(collapse, LINGER_MS);
    }
  }

  // Where the widget is in the window. Linux can't pass the mouse through a window by itself: the window takes
  // its shape instead. Elsewhere the window watches for the mouse coming over it (desktop/main.js). While the box
  // changes size the shape covers both sizes, so neither is cut off halfway.
  type Rect = { x: number; y: number; width: number; height: number };
  let lastRegion: Rect | null = null;
  let regionTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    if (!placed || !bridge) return;
    const x = edge === 'right' ? W - inset - boxW : inset;
    const r: Rect = { x: x - 8, y: top - 8, width: boxW + 16, height: boxH + 16 };
    const prev = lastRegion;
    lastRegion = r;
    clearTimeout(regionTimer);
    if (!prev) {
      void bridge.setRegion(r);
      return;
    }
    const x0 = Math.min(prev.x, r.x);
    const y0 = Math.min(prev.y, r.y);
    void bridge.setRegion({ x: x0, y: y0, width: Math.max(prev.x + prev.width, r.x + r.width) - x0, height: Math.max(prev.y + prev.height, r.y + r.height) - y0 });
    regionTimer = setTimeout(() => void bridge.setRegion(r), dur(RESIZE_MS) + 60);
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
  /** The box's middle across, where the pointer holds it while it is loose. */
  const middleX = () => (edge === 'right' ? W - inset - boxW / 2 : inset + boxW / 2);

  function down(e: PointerEvent) {
    if (open || e.button !== 0) return;
    press = { id: e.pointerId, sx: e.screenX, sy: e.screenY, gx: e.clientX - middleX(), gy: e.clientY - cy, moved: false, loose: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    if (!p.moved && Math.hypot(e.screenX - p.sx, e.screenY - p.sy) < 4) return;
    p.moved = true;
    dragging = true;
    const fromEdge = edge === 'right' ? W - e.clientX : e.clientX;
    if (!p.loose && bridge && fromEdge > boxW + LOOSEN) {
      p.loose = true;
      loose = true;
      // Loose, it hangs from the pointer by its middle.
      p.gx = 0;
      const i0 = inset;
      void snapTo(180, easeOut, (k) => (inset = i0 + (LOOSE_GAP - i0) * k));
    }
    if (p.loose && bridge) {
      // The box keeps its place in the window, and the window follows the pointer.
      const x = e.screenX - p.gx - middleX();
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
    dragging = false;
    if (!p.moved) return;
    dragged = true;
    cancelAnimationFrame(raf);
    if (!p.loose || !bridge) {
      void bridge?.place(cy / H);
      return;
    }
    // Where its middle was let go, on the screen; the window then jumps to that side's edge.
    const sx = e.screenX - p.gx;
    const sy = e.screenY - p.gy;
    hidden = true;
    await frame();
    const res = await bridge.dock(sx, sy);
    let from = LOOSE_GAP;
    if (res) {
      edge = res.edge;
      cy = clampCy(sy - res.y);
      const half = boxW / 2;
      from = Math.min(Math.max(res.edge === 'right' ? res.x + W - sx - half : sx - half - res.x, 0), W - boxW);
    }
    inset = from;
    await frame();
    hidden = false;
    // It flows back into the edge from where it was let go.
    await snapTo(520, (x) => easeOutBack(x, 1.2), (k) => (inset = Math.max(0, from * (1 - k))));
    loose = false;
  }
  function click() {
    if (dragged) {
      dragged = false;
      return;
    }
    if (open) collapse();
    else expand('minimal');
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      collapse();
    }
  }

  // ---- what it says ----
  const whole = (n: number | null) => (n === null ? '–' : `${Math.round(n)}%`);
  const windowShort = (x: PaceView) => (x.p === 'codex' ? 'win' : '5h');
  const windowLabel = (x: PaceView) => (x.p === 'codex' ? 'Window' : '5-hour');
  const windowLeft = (x: PaceView) =>
    x.window.resetsAt && x.window.resetsAt > app.now ? `↻ ${countdownShort(x.window.resetsAt, app.now)}` : x.window.used === null ? 'no reading' : 'not started';
  const status = $derived(!live ? (app.auth.needed ? 'Open Clauto to sign in' : 'Connecting to Clauto…') : '');
  const summary = $derived(
    !live
      ? `Weekly pace: ${status}`
      : `Weekly pace: ${v.text}. ` +
          views.map((x) => `${x.name} ${PACE[x.state].label.toLowerCase()}${x.used !== null ? `, ${whole(x.used)} of the week used against ${whole(x.expected)} expected by now` : ''}`).join('; ') +
          (nearest ? `. Next weekly reset in ${countdownShort(nearest, app.now)}` : '') +
          (ap?.working ? '. Autopilot working' : ap?.mode === 'paused' ? '. Autopilot paused' : ''),
  );
  const idle = $derived(mode === 'folded' && !hovering && !press);
  const dayW = $derived(n === 1 ? 14 : n === 2 ? 11 : 8);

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

{#snippet badge(text: string)}
  <span class="wg-verdict wg-s-{live ? v.state : 'unknown'}">
    <span class="wg-verdict-dot" aria-hidden="true"></span>
    {#if live && v.state !== 'unknown'}<span aria-hidden="true">{PACE[v.state].glyph}</span>{/if}
    <span class="wg-verdict-text">{live ? text : 'offline'}</span>
  </span>
{/snippet}

<!-- An account's week: its use rising from the bottom, the white tick where it should be by now, the bar in the
     account's colour tinted by how well the week is used, and the track washed and ringed in that state's colour. -->
{#snippet bar(x: PaceView, w: number, h: number)}
  <span class="wg-bar wg-tint wg-p-{x.p} wg-s-{x.state}" style="width: {w}px; height: {h}px" aria-hidden="true">
    {#if x.state !== 'unknown'}
      <span class="wg-pre" class:wg-whole={x.post === 0 && x.gap === 0} style="height: {x.pre}%"></span>
      {#if x.post > 0}<span class="wg-post" style="bottom: {x.tick}%; height: {x.post}%"></span>{/if}
      {#if x.gap > 0}<span class="wg-gap" style="bottom: {x.fill}%; height: {x.gap}%"></span>{/if}
      {#if x.expected !== null}<span class="wg-tick" style="bottom: {x.tick}%"></span>{/if}
    {/if}
  </span>
{/snippet}

{#snippet popout(back: boolean)}
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18.5 13A7.5 7.5 0 1 1 11 5.5" />
    {#if back}<path d="M20 4l-8 8" /><path d="M12 6.5V12h5.5" />{:else}<path d="M11 13l9-9" /><path d="M14.5 4H20v5.5" />{/if}
  </svg>
{/snippet}

<div class="wg-strip wg-{edge}" class:wg-browser={!bridge} class:wg-idle={idle} class:wg-hidden={hidden || !placed} bind:clientWidth={W} bind:clientHeight={H}>
  <div
    class="wg-box wg-hit"
    class:wg-loose={loose}
    class:wg-dragging={dragging}
    style="{edge}: {inset}px; top: {top}px; width: {boxW}px; height: {boxH}px; overflow-y: {contentH > maxH ? 'auto' : 'hidden'}"
  >
    {#if pip}<span class="wg-pip wg-pip-{pip}" aria-hidden="true"></span>{/if}
    <div class="wg-in" style="width: {boxW}px" bind:offsetHeight={contentH}>
      {#if mode === 'folded'}
        <button
          type="button"
          class="wg-main wg-view"
          aria-label="{summary}. Show details"
          title={summary}
          onpointerdown={down}
          onpointermove={move}
          onpointerup={up}
          onpointercancel={up}
          onlostpointercapture={up}
          onclick={click}
        >
          {@render badge(v.short)}
          <span class="wg-bars" style="gap: 14px">
            {#each views as x (x.p)}
              <span class="wg-col">
                {@render bar(x, BAR_W, BAR_H)}
                <span class="wg-stripe wg-p-{x.p}" style="width: {BAR_W}px"></span>
                <span class="wg-abbr">{x.abbr}</span>
              </span>
            {:else}
              <span class="wg-col">
                <span class="wg-bar wg-s-unknown" style="width: {BAR_W}px; height: {BAR_H}px"></span>
              </span>
            {/each}
          </span>
          <span class="wg-line tabular">{live ? `↻ ${nearest ? countdownShort(nearest, app.now) : '–'}` : '…'}</span>
        </button>
      {:else if mode === 'hover'}
        <div class="wg-view">
          <div class="wg-top">
            <button type="button" class="wg-round" aria-label="Open the detailed view" title="Details" onclick={() => expand('detailed')}>
              {@render popout(false)}
            </button>
            <span class="wg-top-badge">{@render badge(v.text)}</span>
          </div>
          <button
            type="button"
            class="wg-main"
            aria-label="{summary}. Show details"
            onpointerdown={down}
            onpointermove={move}
            onpointerup={up}
            onpointercancel={up}
            onlostpointercapture={up}
            onclick={click}
          >
            {#if live}
              <span class="wg-bars" style="gap: 6px">
                {#each views as x (x.p)}
                  <span class="wg-col" style="width: 62px">
                    <span class="wg-num tabular">{whole(x.used)}{#if x.expected !== null}<span class="wg-dim">/{Math.round(x.expected)}</span>{/if}</span>
                    {@render bar(x, BAR_W, BAR_H)}
                    <span class="wg-stripe wg-p-{x.p}" style="width: {BAR_W}px"></span>
                    <span class="wg-name">{x.name}</span>
                    <span class="wg-small tabular">{windowShort(x)} {windowLeft(x)}</span>
                  </span>
                {/each}
              </span>
              <span class="wg-line tabular">week ↻ {nearest ? countdownShort(nearest, app.now) : '–'}</span>
            {:else}
              <span class="wg-line">{status}</span>
            {/if}
          </button>
        </div>
      {:else}
        <section class="wg-view" aria-label="Weekly pace by account">
          <div class="wg-top">
            <button
              type="button"
              class="wg-round"
              aria-label={open === 'detailed' ? 'Back to the short view' : 'Open the detailed view'}
              title={open === 'detailed' ? 'Less' : 'Details'}
              onclick={() => expand(open === 'detailed' ? 'minimal' : 'detailed')}
            >
              {@render popout(open === 'detailed')}
            </button>
            <span class="wg-eyebrow">Weekly pace</span>
            <button type="button" class="wg-fold" aria-label="Fold the widget" title="Fold" onclick={collapse}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d={edge === 'right' ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'} />
              </svg>
            </button>
          </div>
          <div class="wg-verdict-row">{@render badge(v.text)}</div>

          {#if !live}
            <p class="wg-empty">{status}</p>
          {:else}
            <div class="wg-cols" style="grid-template-columns: repeat({n}, minmax(0, 1fr))">
              {#each views as x (x.p)}
                <div class="wg-pcol wg-tint wg-p-{x.p} wg-s-{x.state}">
                  <span class="wg-pname"><span class="wg-sq" aria-hidden="true"></span>{x.name}</span>
                  {#if open === 'detailed'}<span class="wg-state">{PACE[x.state].glyph} {PACE[x.state].label}</span>{/if}
                  <span class="wg-big tabular">{whole(x.used)}{#if x.expected !== null}<small>/{Math.round(x.expected)}</small>{/if}</span>
                  {@render bar(x, OPEN_BAR_W, OPEN_BAR_H)}
                  <span class="wg-stripe wg-p-{x.p}" style="width: {OPEN_BAR_W}px"></span>
                  {#if open === 'minimal'}<span class="wg-state">{PACE[x.state].glyph} {PACE[x.state].label}</span>{/if}

                  {#if x.state === 'unknown'}
                    <span class="wg-note">{x.note}</span>
                  {:else}
                    {#if x.projected !== null}<span class="wg-mono">→ {whole(x.projected)} at reset</span>{/if}
                    {#if open === 'minimal'}
                      <span class="wg-mono wg-dim">↻ {x.resetsAt ? countdownShort(x.resetsAt, app.now) : '–'}</span>
                    {:else}
                      {#if x.days.length}
                        <div class="wg-part">
                          <span class="wg-eyebrow">Day by day</span>
                          <span class="wg-days" style="--dw: {dayW}px" role="img" aria-label="{x.name}'s use each day this week, against an even share of the cap">
                            <span class="wg-share" style="bottom: {x.dayShare}%"></span>
                            {#each x.days as d, i (i)}
                              <span class="wg-day">
                                {#if d.aheadH > 0}<span class="wg-day-ahead" style="height: {d.aheadH}%"></span>{/if}
                                <span class="wg-day-used" class:wg-past={d.past} style="height: {d.usedH}%"></span>
                              </span>
                            {/each}
                          </span>
                          <span class="wg-day-labels" style="--dw: {dayW}px" aria-hidden="true">
                            {#each x.days as d, i (i)}<span class:wg-today={d.today}>{d.label}</span>{/each}
                          </span>
                        </div>
                      {/if}
                      <span class="wg-note">{x.note}</span>
                      <div class="wg-part">
                        <span class="wg-window">
                          <span class="wg-window-bar" aria-hidden="true"><span style="height: {Math.max(0, Math.min(100, x.window.used ?? 0))}%"></span></span>
                          <span class="wg-window-txt">
                            <span class="wg-dim">{windowLabel(x)}</span>
                            <span class="wg-mono">{whole(x.window.used)}</span>
                            <span class="wg-mono wg-dim">{windowLeft(x)}</span>
                          </span>
                        </span>
                        <span class="wg-mono wg-dim">week ↻ {x.resetsAt ? countdownShort(x.resetsAt, app.now) : '–'}</span>
                      </div>
                      {#if x.pacing}<span class="wg-pacing">{x.pacing}</span>{/if}
                    {/if}
                  {/if}
                </div>
              {/each}
            </div>
          {/if}

          {#if open === 'detailed'}
            <footer class="wg-foot">
              <button type="button" class="wg-pill" onclick={openApp}>Open Clauto<Icon name="external" size={12} /></button>
              <span class="wg-foot-meta">
                <StatusDot tone={app.connected ? 'good' : 'warning'} size="sm" />{app.connected ? 'Live' : 'Reconnecting'}
                {#if bridge}
                  <span aria-hidden="true">·</span>
                  <button type="button" class="wg-quiet" onclick={() => void setDesktopWidget(false)} title="Turn the desktop widget off (turn it back on from Clauto's sidebar)">Turn off</button>
                {/if}
              </span>
            </footer>
          {/if}
        </section>
      {/if}
    </div>
  </div>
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

  /* The widget: a flat box against the edge, like the app's panels, rounded only on the side away from it. */
  .wg-box {
    position: absolute;
    box-sizing: border-box;
    overflow-x: hidden;
    background: var(--surface-1);
    border: 1px solid var(--line);
    box-shadow:
      0 8px 18px rgb(0 0 0 / 0.22),
      0 1px 2px rgb(0 0 0 / 0.14);
    overscroll-behavior: contain;
    scrollbar-width: thin;
    transition:
      width var(--dur-3, 220ms) var(--ease-out, ease-out),
      height var(--dur-3, 220ms) var(--ease-out, ease-out),
      top var(--dur-3, 220ms) var(--ease-out, ease-out),
      border-radius var(--dur-2, 160ms),
      opacity var(--dur-3, 220ms) var(--ease-out, ease-out);
  }
  .wg-right .wg-box {
    border-right-width: 0;
    border-radius: 12px 0 0 12px;
  }
  .wg-left .wg-box {
    border-left-width: 0;
    border-radius: 0 12px 12px 0;
  }
  .wg-box.wg-loose {
    border-width: 1px;
    border-radius: 12px;
  }
  .wg-box.wg-dragging {
    transition:
      width var(--dur-3, 220ms) var(--ease-out, ease-out),
      height var(--dur-3, 220ms) var(--ease-out, ease-out);
  }
  /* Folded and left alone it steps back a little, until the pointer comes near. */
  .wg-idle .wg-box {
    opacity: 0.85;
  }
  .wg-in {
    display: flow-root;
  }
  .wg-view {
    animation: wg-in var(--dur-2, 160ms) var(--ease-out, ease-out);
  }
  @keyframes wg-in {
    from {
      opacity: 0;
    }
  }

  /* Each account's colour, and each state's. The bar is the account's colour, a third of the way to the state's. */
  .wg-p-claude {
    --c: var(--limit);
  }
  .wg-p-codex {
    --c: var(--series-aqua);
  }
  .wg-p-antigravity {
    --c: var(--series-violet);
  }
  .wg-s-under {
    --s: var(--warning-ink);
  }
  .wg-s-good {
    --s: var(--good-ink);
  }
  .wg-s-over,
  .wg-s-capped {
    --s: var(--critical-ink);
  }
  .wg-s-unknown {
    --s: var(--ink-3);
  }
  .wg-tint {
    --t: color-mix(in oklab, var(--c, var(--limit)) 65%, var(--s, var(--ink-3)));
  }

  /* The verdict: the worst state of any account, as a lit pill. */
  .wg-verdict {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 4px 10px 4px 8px;
    border-radius: var(--r-full, 999px);
    background: color-mix(in oklab, var(--s) 14%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--s) 45%, transparent);
    color: var(--s);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 700;
    white-space: nowrap;
  }
  .wg-verdict-dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--s);
    box-shadow: 0 0 8px var(--s);
  }
  .wg-verdict-text {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .wg-main {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 14px 10px 12px;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: grab;
    touch-action: none;
  }
  .wg-main:active {
    cursor: grabbing;
  }
  .wg-top + .wg-main {
    padding-top: 12px;
  }
  .wg-bars {
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }
  .wg-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .wg-stripe {
    display: block;
    height: 3px;
    border-radius: 1px;
    background: var(--c);
  }
  .wg-abbr {
    font-size: 10px;
    line-height: 12px;
    font-weight: 650;
    letter-spacing: 0.04em;
    color: var(--ink-3);
  }
  .wg-line {
    width: 100%;
    padding-top: 9px;
    border-top: 1px solid var(--line-subtle);
    text-align: center;
    font-size: calc(11px * var(--fs, 1));
    color: var(--ink-2);
    white-space: nowrap;
  }
  .wg-num {
    font-size: calc(11px * var(--fs, 1));
    white-space: nowrap;
  }
  .wg-dim {
    color: var(--ink-3);
  }
  .wg-name {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink-2);
    font-size: calc(11px * var(--fs, 1));
    font-weight: 600;
  }
  .wg-small {
    color: var(--ink-3);
    font-size: calc(10px * var(--fs, 1));
    white-space: nowrap;
  }

  /* The bar. */
  .wg-bar {
    position: relative;
    display: block;
    flex: none;
    border-radius: 4px;
    background: color-mix(in oklab, var(--s) 13%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--s) 45%, transparent);
  }
  .wg-bar.wg-s-unknown {
    background: repeating-linear-gradient(135deg, color-mix(in oklab, var(--ink-3) 40%, transparent) 0 3px, transparent 3px 6px);
    box-shadow: none;
  }
  .wg-bar > span {
    position: absolute;
    left: 0;
    right: 0;
    transition:
      height var(--dur-data, 600ms) var(--ease-out, ease-out),
      bottom var(--dur-data, 600ms) var(--ease-out, ease-out);
  }
  .wg-pre {
    bottom: 0;
    border-radius: 0 0 4px 4px;
    background: var(--t);
  }
  .wg-pre.wg-whole {
    border-radius: 4px;
  }
  /* Ahead of where it should be: the part past the tick bright, the rest dimmed, so the overshoot stands out. */
  .wg-s-over .wg-pre,
  .wg-s-capped .wg-pre {
    background: color-mix(in oklab, var(--t) 50%, transparent);
  }
  .wg-post {
    border-radius: 4px 4px 0 0;
    background: var(--t);
  }
  /* Behind it: the room going unused, dashed. */
  .wg-gap {
    box-sizing: border-box;
    border: 1px dashed color-mix(in oklab, var(--s) 70%, transparent);
    border-bottom: 0;
    border-radius: 4px 4px 0 0;
  }
  .wg-bar > .wg-tick {
    left: -4px;
    right: -4px;
    height: 2px;
    margin-bottom: -1px;
    border-radius: 1px;
    background: var(--ink-1);
  }

  /* Autopilot at work: a blue pip in the corner, breathing; paused, an amber one. */
  .wg-pip {
    position: absolute;
    top: 6px;
    z-index: 1;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    box-shadow: 0 0 0 2px var(--surface-1);
  }
  .wg-right .wg-pip {
    left: 6px;
  }
  .wg-left .wg-pip {
    right: 6px;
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
    .wg-pip-work,
    .wg-view {
      animation: none;
    }
  }

  /* The row above: the button out to the details, and what the widget is about. */
  .wg-top {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 10px 0;
  }
  .wg-left .wg-top {
    flex-direction: row-reverse;
  }
  .wg-top-badge {
    display: flex;
    justify-content: center;
    flex: 1;
    min-width: 0;
  }
  .wg-round,
  .wg-fold {
    display: grid;
    place-items: center;
    flex: none;
    width: 34px;
    height: 34px;
    padding: 0;
    color: var(--ink-1);
    cursor: pointer;
  }
  .wg-round {
    border: 1px solid var(--line);
    border-radius: 50%;
    background: var(--hover);
    transition:
      border-color var(--dur-2, 160ms),
      background-color var(--dur-2, 160ms);
  }
  .wg-round:hover {
    border-color: var(--line-strong);
    background: var(--pressed);
  }
  .wg-fold {
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--ink-2);
  }
  .wg-fold:hover {
    background: var(--hover);
  }
  .wg-eyebrow {
    flex: 1;
    min-width: 0;
    text-align: center;
    font-size: calc(10px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .wg-verdict-row {
    display: flex;
    justify-content: center;
    padding: 6px 12px 12px;
    border-bottom: 1px solid var(--line-subtle);
  }
  .wg-empty {
    margin: 0;
    padding: 18px 14px;
    text-align: center;
    color: var(--ink-3);
  }

  /* Opened: a column per account. */
  .wg-cols {
    display: grid;
    padding: 4px 4px 6px;
  }
  .wg-pcol {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    min-width: 0;
    padding: 10px 6px 12px;
    text-align: center;
  }
  .wg-pname {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    overflow: hidden;
    font-size: calc(12.5px * var(--fs, 1));
    font-weight: 600;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .wg-sq {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--c);
  }
  .wg-state {
    color: var(--s);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 650;
  }
  .wg-big {
    font-size: calc(16px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.02em;
    white-space: nowrap;
  }
  .wg-big small {
    margin-left: 1px;
    font-size: 0.68em;
    font-weight: 550;
    color: var(--ink-3);
  }
  .wg-mono {
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    font-variant-numeric: tabular-nums;
    color: var(--ink-2);
  }
  .wg-mono.wg-dim {
    color: var(--ink-3);
  }
  .wg-note {
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    color: var(--s);
  }
  .wg-s-good .wg-note,
  .wg-s-unknown .wg-note {
    color: var(--ink-2);
  }
  .wg-part {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    width: 100%;
    margin-top: 2px;
    padding-top: 9px;
    border-top: 1px solid var(--line-subtle);
  }
  .wg-part .wg-eyebrow {
    flex: none;
  }

  /* The week day by day: what each day used, the days ahead as the week's pace would fill them, and the even share. */
  .wg-days {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 56px;
  }
  .wg-share {
    position: absolute;
    left: -4px;
    right: -4px;
    border-top: 1px dashed color-mix(in oklab, var(--ink-1) 45%, transparent);
  }
  .wg-day {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    width: var(--dw);
    height: 100%;
  }
  .wg-day-used {
    border-radius: 2px 2px 0 0;
    background: var(--t);
  }
  .wg-day-used.wg-past {
    background: color-mix(in oklab, var(--t) 55%, transparent);
  }
  .wg-day-ahead + .wg-day-used {
    border-radius: 0;
  }
  .wg-day-ahead {
    box-sizing: border-box;
    border: 1px dashed color-mix(in oklab, var(--s) 60%, transparent);
    border-bottom: 0;
    border-radius: 2px 2px 0 0;
  }
  .wg-day-labels {
    display: flex;
    gap: 3px;
  }
  .wg-day-labels span {
    width: var(--dw);
    font-size: 9px;
    line-height: 10px;
    color: var(--ink-3);
  }
  .wg-day-labels .wg-today {
    color: var(--ink-1);
    font-weight: 700;
  }

  /* The short window, as a small upright bar in the usage blue beside its reading and countdown. */
  .wg-window {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .wg-window-bar {
    position: relative;
    width: 8px;
    height: 36px;
    border-radius: 2px;
    background: var(--usage-track);
  }
  .wg-window-bar span {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    border-radius: 2px;
    background: var(--usage);
  }
  .wg-window-txt {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    font-size: calc(10px * var(--fs, 1));
    line-height: calc(13px * var(--fs, 1));
    text-align: left;
    white-space: nowrap;
  }
  .wg-pacing {
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    color: var(--ink-3);
  }

  .wg-foot {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    padding: 10px 12px 12px;
    border-top: 1px solid var(--line-subtle);
  }
  /* The app's pill, at its small size. */
  .wg-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 32px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-full, 999px);
    background: var(--surface-1);
    color: var(--ink-1);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 550;
    white-space: nowrap;
    transition: border-color var(--dur-2, 160ms);
  }
  .wg-pill:hover {
    border-color: var(--line-strong);
  }
  .wg-foot-meta {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--ink-3);
    font-size: calc(10.5px * var(--fs, 1));
  }
  .wg-quiet {
    padding: 2px 4px;
    border: 0;
    border-radius: 4px;
    background: none;
    color: var(--ink-3);
    font: inherit;
    cursor: pointer;
  }
  .wg-quiet:hover {
    background: var(--hover);
    color: var(--ink-2);
  }
</style>
