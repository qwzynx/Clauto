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
  // draws in it a small rectangle against the edge that says how well each account's week is being used: one thin
  // upright bar per account, filled with the week's use, a white tick where the week should be by now, the bar in the
  // account's own colour tinted yellow (plan going unused), green (used well) or red (running out before the reset),
  // and a lamp in the worst of those colours. Three steps further, each its own kind of view:
  //   pointed at   a glance: the numbers on the bars, the verdict, and when each 5-hour window and the week reset;
  //   clicked      a summary: a sentence-sized row per account, and Open Clauto;
  //   the arrow    the details: the week day by day, the numbers side by side, the 5-hour window, pacing.
  // The arrow sits at the bottom and the widget opens downwards, unless it is placed low on the screen: then the
  // arrow is at the top and it opens upwards. The mouse goes through the strip everywhere but the widget. Drag it
  // along the edge to move it, or away from the edge to carry it to the other side. Opened in a browser it draws
  // the same at the right of the page.
  const bridge = typeof window !== 'undefined' ? window.clautoWidget : undefined;

  /** The thin bars of the folded widget and the glance, and the opened views' bars. */
  const BAR_W = 10;
  const BAR_H = 76;
  /** Widths of the opened views (the strip is 340px wide). */
  const SUMMARY_W = 256;
  const DETAILED_W = 336;
  /** Dragged this far past the widget from the edge, it comes loose and the window follows the pointer. */
  const LOOSEN = 60;
  /** How far from the edge it floats while loose. */
  const LOOSE_GAP = 14;
  /** Gone from under the pointer this long, the opened widget folds. */
  const LINGER_MS = 1400;
  /** How close its middle may come to the screen's top or bottom. */
  const HALF = 80;
  /** How long the box takes to change size (the --dur-3 token). */
  const RESIZE_MS = 220;
  /** Opening downwards needs this much room below, or as much as there is above, whichever is less. */
  const ROOM_DOWN = 520;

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
  /** The folded widget's middle, px from the strip's top. */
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
  /** The folded widget's height, as last measured. */
  let foldH = $state(150);

  type Mode = 'folded' | 'hover' | 'minimal' | 'detailed';
  const mode = $derived<Mode>(open ?? (hovering && !dragging && !loose ? 'hover' : 'folded'));
  const boxW = $derived(
    mode === 'folded'
      ? Math.max(50, n * BAR_W + (n - 1) * 6 + 24)
      : mode === 'hover'
        ? Math.max(184, n * 52 + 24)
        : mode === 'minimal'
          ? SUMMARY_W
          : DETAILED_W,
  );
  const maxH = $derived(Math.max(120, H - 16));
  const boxH = $derived(Math.min(contentH, maxH));
  $effect(() => {
    if (mode === 'folded' && contentH > 0) foldH = contentH;
  });
  // Where the folded widget is, and which way it opens from there: down, keeping its top where it is, unless
  // there is much more room above it; then up, keeping its bottom. Too tall for the room, it slides back on screen.
  const foldTop = $derived(Math.min(Math.max(cy - foldH / 2, 8), Math.max(8, H - foldH - 8)));
  const dir = $derived<'down' | 'up'>(H - 8 - foldTop >= Math.min(foldTop + foldH - 8, ROOM_DOWN) ? 'down' : 'up');
  const top = $derived(
    Math.max(8, dir === 'down' ? Math.min(foldTop, H - 8 - boxH) : Math.min(foldTop + foldH - boxH, H - 8 - boxH)),
  );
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
      place({ edge: 'right', ratio: 0.3, platform: '' });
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
  const until = (t: number | null) => (t && t > app.now ? countdownShort(t, app.now) : '–');
  /** "2d20h", "4h5m": the folded widget's countdown, as narrow as it goes. */
  const tight = (t: number | null) => until(t).replace(' ', '');
  const windowLabel = (x: PaceView) => (x.p === 'codex' ? 'Window' : '5-hour');
  /** When the account's 5-hour window resets, or why there is no countdown. */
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
  /** The arrow points out of the widget, away from the edge and the way it opens; back in, it points home. */
  const arrowFlip = $derived(`scale(${edge === 'right' ? -1 : 1}, ${dir === 'down' ? -1 : 1})`);
  const arrowBack = $derived(open === 'detailed');
  const arrowLabel = $derived(arrowBack ? 'Back to the summary' : 'Open the details');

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

<!-- The way into the details and back: an arrow out of a circle, large, at the end of the widget it opens towards. -->
{#snippet arrow()}
  <button
    type="button"
    class="wg-arrow"
    aria-label={arrowLabel}
    title={arrowLabel}
    onclick={() => expand(open === 'detailed' ? 'minimal' : 'detailed')}
  >
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="transform: {arrowFlip}" aria-hidden="true">
      <path d="M18.5 13A7.5 7.5 0 1 1 11 5.5" />
      {#if arrowBack}<path d="M20 4l-8 8" /><path d="M12 6.5V12h5.5" />{:else}<path d="M11 13l9-9" /><path d="M14.5 4H20v5.5" />{/if}
    </svg>
  </button>
{/snippet}

<!-- Opened: Open Clauto and the arrow, at the end the widget opens towards. -->
{#snippet controls()}
  <div class="wg-controls">
    <button type="button" class="wg-pill" onclick={openApp}>Open Clauto<Icon name="external" size={12} /></button>
    {@render arrow()}
  </div>
{/snippet}

{#snippet head(label: string)}
  <div class="wg-head">
    <span class="wg-eyebrow">{label}</span>
    {@render badge(v.text)}
    <button type="button" class="wg-fold" aria-label="Fold the widget" title="Fold" onclick={collapse}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d={edge === 'right' ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'} />
      </svg>
    </button>
  </div>
{/snippet}

<div class="wg-strip wg-{edge}" class:wg-browser={!bridge} class:wg-idle={idle} class:wg-hidden={hidden || !placed} bind:clientWidth={W} bind:clientHeight={H}>
  <div
    class="wg-box wg-hit wg-{dir}"
    class:wg-loose={loose}
    class:wg-dragging={dragging}
    style="{edge}: {inset}px; top: {top}px; width: {boxW}px; height: {boxH}px; overflow-y: {contentH > maxH ? 'auto' : 'hidden'}"
  >
    {#if pip}<span class="wg-pip wg-pip-{pip}" aria-hidden="true"></span>{/if}
    <div class="wg-in" style="width: {boxW}px" bind:offsetHeight={contentH}>
      {#if mode === 'folded'}
        <!-- Folded: a lamp in the verdict's colour, a thin bar per account, and the next weekly reset. -->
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
          <span class="wg-lamp wg-s-{live ? v.state : 'unknown'}" aria-hidden="true">{live ? PACE[v.state].glyph : '·'}</span>
          <span class="wg-bars" style="gap: 6px">
            {#each views as x (x.p)}
              <span class="wg-col">
                {@render bar(x, BAR_W, BAR_H)}
                <span class="wg-stripe wg-p-{x.p}" style="width: {BAR_W}px"></span>
              </span>
            {:else}
              <span class="wg-col"><span class="wg-bar wg-s-unknown" style="width: {BAR_W}px; height: {BAR_H}px"></span></span>
            {/each}
          </span>
          <span class="wg-tiny tabular">{live ? tight(nearest) : '…'}</span>
        </button>
      {:else if mode === 'hover'}
        <!-- Pointed at: a glance. The numbers on the bars, and when each limit resets. -->
        <div class="wg-view">
          {#if dir === 'up'}<div class="wg-arrow-row">{@render arrow()}</div>{/if}
          <button
            type="button"
            class="wg-main wg-glance"
            aria-label="{summary}. Show details"
            onpointerdown={down}
            onpointermove={move}
            onpointerup={up}
            onpointercancel={up}
            onlostpointercapture={up}
            onclick={click}
          >
            {@render badge(v.text)}
            {#if live}
              <span class="wg-bars" style="gap: 4px">
                {#each views as x (x.p)}
                  <span class="wg-col" style="width: 48px">
                    <span class="wg-num tabular">{whole(x.used)}</span>
                    {@render bar(x, BAR_W, BAR_H)}
                    <span class="wg-stripe wg-p-{x.p}" style="width: {BAR_W}px"></span>
                    <span class="wg-name">{x.name}</span>
                  </span>
                {/each}
              </span>
              <span class="wg-resets">
                <span class="wg-label">Resets</span>
                {#each views as x (x.p)}
                  <span class="wg-reset">
                    <span class="wg-sq wg-p-{x.p}" aria-hidden="true"></span>
                    <span class="wg-reset-what">{x.name} <span class="wg-dim">{x.p === 'codex' ? 'window' : '5h'}</span></span>
                    <strong class="tabular">{windowLeft(x)}</strong>
                  </span>
                {/each}
                <span class="wg-reset">
                  <span class="wg-sq wg-sq-week" aria-hidden="true"></span>
                  <span class="wg-reset-what">Week</span>
                  <strong class="tabular">↻ {until(nearest)}</strong>
                </span>
              </span>
            {:else}
              <span class="wg-line">{status}</span>
            {/if}
          </button>
          {#if dir === 'down'}<div class="wg-arrow-row">{@render arrow()}</div>{/if}
        </div>
      {:else if mode === 'minimal'}
        <!-- Clicked: a summary. A row per account that says how its week is going, and Open Clauto. -->
        <section class="wg-view" aria-label="This week, by account">
          {#if dir === 'up'}{@render controls()}{/if}
          {@render head('This week')}
          {#if !live}
            <p class="wg-empty">{status}</p>
          {:else}
            <ul class="wg-rows">
              {#each views as x (x.p)}
                <li class="wg-row wg-tint wg-p-{x.p} wg-s-{x.state}">
                  {@render bar(x, 12, 58)}
                  <span class="wg-row-txt">
                    <span class="wg-row-head">
                      <span class="wg-pname"><span class="wg-sq" aria-hidden="true"></span>{x.name}</span>
                      <span class="wg-state">{PACE[x.state].glyph} {PACE[x.state].label}</span>
                    </span>
                    {#if x.state === 'unknown'}
                      <span class="wg-sentence">{x.note}</span>
                    {:else}
                      <span class="wg-sentence tabular"><b>{whole(x.used)}</b> used, <b>{whole(x.expected)}</b> expected by now</span>
                      <span class="wg-sentence wg-dim tabular">{#if x.projected !== null}→ {whole(x.projected)} at reset · {/if}↻ {until(x.resetsAt)}</span>
                    {/if}
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
          {#if dir === 'down'}{@render controls()}{/if}
        </section>
      {:else}
        <!-- The arrow: the details. The week day by day, its numbers side by side, the 5-hour window and pacing. -->
        <section class="wg-view" aria-label="This week in detail, by account">
          {#if dir === 'up'}{@render controls()}{/if}
          {@render head('Details')}
          {#if !live}
            <p class="wg-empty">{status}</p>
          {:else}
            {#each views as x (x.p)}
              <div class="wg-sect wg-tint wg-p-{x.p} wg-s-{x.state}">
                <div class="wg-row-head">
                  <span class="wg-pname"><span class="wg-sq" aria-hidden="true"></span>{x.name}</span>
                  <span class="wg-state">{PACE[x.state].glyph} {PACE[x.state].label}</span>
                </div>
                {#if x.state === 'unknown'}
                  <p class="wg-note">{x.note}</p>
                {:else}
                  <div class="wg-chart-row">
                    {@render bar(x, 14, 96)}
                    {#if x.days.length}
                      <div class="wg-chart">
                        <span class="wg-days" role="img" aria-label="{x.name}'s use each day this week, against an even share of the cap">
                          <span class="wg-share" style="bottom: {x.dayShare}%"></span>
                          {#each x.days as d, i (i)}
                            <span class="wg-day">
                              {#if d.aheadH > 0}<span class="wg-day-ahead" style="height: {d.aheadH}%"></span>{/if}
                              <span class="wg-day-used" class:wg-past={d.past} style="height: {d.usedH}%"></span>
                            </span>
                          {/each}
                        </span>
                        <span class="wg-day-labels" aria-hidden="true">
                          {#each x.days as d, i (i)}<span class:wg-today={d.today}>{d.label}</span>{/each}
                        </span>
                      </div>
                    {:else}
                      <div class="wg-chart wg-chart-empty">No daily readings yet</div>
                    {/if}
                  </div>
                  <dl class="wg-stats">
                    <div><dt>Used</dt><dd class="tabular">{whole(x.used)}</dd></div>
                    <div><dt>Expected</dt><dd class="tabular">{whole(x.expected)}</dd></div>
                    <div><dt>At reset</dt><dd class="tabular">{whole(x.projected)}</dd></div>
                    <div><dt>Resets in</dt><dd class="tabular">{until(x.resetsAt)}</dd></div>
                  </dl>
                  <p class="wg-note">{x.note}</p>
                  <div class="wg-window">
                    <span class="wg-window-what">{windowLabel(x)}</span>
                    <span class="wg-window-bar" aria-hidden="true"><span style="width: {Math.max(0, Math.min(100, x.window.used ?? 0))}%"></span></span>
                    <span class="tabular">{whole(x.window.used)}</span>
                    <span class="wg-dim tabular">{windowLeft(x)}</span>
                  </div>
                  {#if x.pacing}<p class="wg-pacing">{x.pacing}</p>{/if}
                {/if}
              </div>
            {/each}
          {/if}
          {#if dir === 'down'}{@render controls()}{/if}
          <div class="wg-foot-meta">
            <StatusDot tone={app.connected ? 'good' : 'warning'} size="sm" />{app.connected ? 'Live' : 'Reconnecting'}
            {#if bridge}
              <span aria-hidden="true">·</span>
              <button type="button" class="wg-quiet" onclick={() => void setDesktopWidget(false)} title="Turn the desktop widget off (turn it back on from Clauto's sidebar)">Turn off</button>
            {/if}
          </div>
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
    border-radius: 10px 0 0 10px;
  }
  .wg-left .wg-box {
    border-left-width: 0;
    border-radius: 0 10px 10px 0;
  }
  .wg-box.wg-loose {
    border-width: 1px;
    border-radius: 10px;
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
  /* While the box changes width, what it shows stays against the edge it grows from. */
  .wg-right .wg-in {
    margin-left: auto;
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

  /* Folded, the verdict is a lamp: a lit dot in its colour, with its mark for when colour isn't enough. */
  .wg-lamp {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--s);
    box-shadow: 0 0 9px color-mix(in oklab, var(--s) 70%, transparent);
    color: var(--surface-1);
    font-size: 10px;
    line-height: 1;
    font-weight: 800;
  }
  /* Opened, it is a lit pill with the words. */
  .wg-verdict {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    min-width: 0;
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
    gap: 9px;
    width: 100%;
    padding: 10px 6px 9px;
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
  .wg-glance {
    gap: 10px;
    padding: 12px 12px 10px;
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
    gap: 4px;
    min-width: 0;
  }
  .wg-stripe {
    display: block;
    height: 3px;
    border-radius: 1px;
    background: var(--c);
  }
  .wg-tiny {
    font-size: 10px;
    line-height: 12px;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .wg-line {
    color: var(--ink-3);
    text-align: center;
  }
  .wg-num {
    font-size: calc(12px * var(--fs, 1));
    font-weight: 650;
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
    color: var(--ink-3);
    font-size: calc(10.5px * var(--fs, 1));
  }

  /* The glance's resets: each 5-hour window and the week, large enough to read at a look. */
  .wg-resets {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 5px 7px;
    width: 100%;
    padding-top: 9px;
    border-top: 1px solid var(--line-subtle);
  }
  .wg-label {
    grid-column: 1 / -1;
    text-align: left;
    font-size: calc(10px * var(--fs, 1));
    line-height: calc(12px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .wg-reset {
    display: contents;
  }
  .wg-reset-what {
    text-align: left;
    color: var(--ink-2);
    font-size: calc(11.5px * var(--fs, 1));
  }
  .wg-reset strong {
    text-align: right;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
  }
  .wg-sq {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--c);
  }
  .wg-sq-week {
    background: var(--ink-3);
  }

  /* The bar. */
  .wg-bar {
    position: relative;
    display: block;
    flex: none;
    border-radius: 3px;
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
    border-radius: 0 0 3px 3px;
    background: var(--t);
  }
  .wg-pre.wg-whole {
    border-radius: 3px;
  }
  /* Ahead of where it should be: the part past the tick bright, the rest dimmed, so the overshoot stands out. */
  .wg-s-over .wg-pre,
  .wg-s-capped .wg-pre {
    background: color-mix(in oklab, var(--t) 50%, transparent);
  }
  .wg-post {
    border-radius: 3px 3px 0 0;
    background: var(--t);
  }
  /* Behind it: the room going unused, dashed. */
  .wg-gap {
    box-sizing: border-box;
    border: 1px dashed color-mix(in oklab, var(--s) 70%, transparent);
    border-bottom: 0;
    border-radius: 3px 3px 0 0;
  }
  .wg-bar > .wg-tick {
    left: -3px;
    right: -3px;
    height: 2px;
    margin-bottom: -1px;
    border-radius: 1px;
    background: var(--ink-1);
  }

  /* Autopilot at work: a blue pip in the corner, breathing; paused, an amber one. */
  .wg-pip {
    position: absolute;
    top: 5px;
    z-index: 1;
    width: 6px;
    height: 6px;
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
    .wg-pip-work,
    .wg-view {
      animation: none;
    }
  }

  /* The arrow: a large round button out to the details (and back), at the end the widget opens towards. */
  .wg-arrow-row {
    display: flex;
    justify-content: center;
    padding: 2px 0 12px;
  }
  .wg-up .wg-arrow-row {
    padding: 12px 0 2px;
  }
  .wg-arrow {
    display: grid;
    place-items: center;
    flex: none;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 1px solid var(--line-strong);
    border-radius: 50%;
    background: var(--surface-3);
    color: var(--ink-1);
    cursor: pointer;
    transition:
      border-color var(--dur-2, 160ms),
      background-color var(--dur-2, 160ms),
      transform var(--dur-1, 100ms) var(--ease-out, ease-out);
  }
  .wg-arrow:hover {
    border-color: var(--ink-3);
    background: var(--pressed);
  }
  .wg-arrow:active {
    transform: scale(0.95);
  }
  .wg-arrow svg {
    transition: transform var(--dur-2, 160ms);
  }

  /* Opened: Open Clauto and the arrow side by side, at the end it opens towards. */
  .wg-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px 12px;
    border-top: 1px solid var(--line-subtle);
  }
  .wg-up .wg-controls {
    border-top: 0;
    border-bottom: 1px solid var(--line-subtle);
  }
  .wg-left .wg-controls {
    flex-direction: row-reverse;
  }
  .wg-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    gap: 6px;
    height: 36px;
    padding: 0 14px;
    border: 1px solid var(--line);
    border-radius: var(--r-full, 999px);
    background: var(--ink-1);
    color: var(--ink-inverse);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
    cursor: pointer;
    transition: opacity var(--dur-2, 160ms);
  }
  .wg-pill:hover {
    opacity: 0.9;
  }

  .wg-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 6px 10px 12px;
    border-bottom: 1px solid var(--line-subtle);
  }
  .wg-left .wg-head {
    flex-direction: row-reverse;
    padding: 10px 12px 10px 6px;
  }
  .wg-eyebrow {
    flex: 1;
    min-width: 0;
    font-size: calc(10px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .wg-left .wg-eyebrow {
    text-align: right;
  }
  .wg-fold {
    display: grid;
    place-items: center;
    flex: none;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--ink-2);
    cursor: pointer;
  }
  .wg-fold:hover {
    background: var(--hover);
  }
  .wg-empty {
    margin: 0;
    padding: 18px 14px;
    text-align: center;
    color: var(--ink-3);
  }

  /* The summary: a row per account, its bar small beside a few words on how its week is going. */
  .wg-rows {
    margin: 0;
    padding: 4px 0;
    list-style: none;
  }
  .wg-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 14px;
  }
  .wg-row + .wg-row {
    border-top: 1px solid var(--line-subtle);
  }
  .wg-row-txt {
    display: flex;
    flex-direction: column;
    gap: 3px;
    flex: 1;
    min-width: 0;
  }
  .wg-row-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .wg-pname {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    font-size: calc(12.5px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .wg-state {
    flex: none;
    color: var(--s);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
  }
  .wg-sentence {
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    color: var(--ink-2);
  }
  .wg-sentence b {
    color: var(--ink-1);
    font-weight: 650;
  }
  .wg-sentence.wg-dim {
    color: var(--ink-3);
  }

  /* The details: a section per account, with its week day by day and its numbers side by side. */
  .wg-sect {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px 14px;
  }
  .wg-sect + .wg-sect {
    border-top: 1px solid var(--line-subtle);
  }
  .wg-chart-row {
    display: flex;
    align-items: flex-end;
    gap: 14px;
  }
  .wg-chart {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
    min-width: 0;
  }
  .wg-chart-empty {
    align-self: stretch;
    justify-content: center;
    min-height: 96px;
    border: 1px dashed var(--line);
    border-radius: 6px;
    color: var(--ink-3);
    text-align: center;
    font-size: calc(11px * var(--fs, 1));
  }
  .wg-days {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 6px;
    height: 80px;
  }
  .wg-share {
    position: absolute;
    left: -3px;
    right: -3px;
    border-top: 1px dashed color-mix(in oklab, var(--ink-1) 45%, transparent);
  }
  .wg-day {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    flex: 1;
    height: 100%;
  }
  .wg-day-used {
    border-radius: 3px 3px 0 0;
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
    border-radius: 3px 3px 0 0;
  }
  .wg-day-labels {
    display: flex;
    gap: 6px;
  }
  .wg-day-labels span {
    flex: 1;
    text-align: center;
    font-size: 10px;
    line-height: 12px;
    color: var(--ink-3);
  }
  .wg-day-labels .wg-today {
    color: var(--ink-1);
    font-weight: 700;
  }
  .wg-stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
    margin: 0;
  }
  .wg-stats div {
    padding: 6px 7px;
    border-radius: 6px;
    background: var(--surface-2);
  }
  .wg-stats dt {
    font-size: calc(9.5px * var(--fs, 1));
    line-height: calc(12px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .wg-stats dd {
    margin: 2px 0 0;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
  }
  .wg-note {
    margin: 0;
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    color: var(--s);
  }
  .wg-s-good .wg-note,
  .wg-s-unknown .wg-note {
    color: var(--ink-2);
  }
  /* The short window: a thin bar in the usage blue, its reading and countdown. */
  .wg-window {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 8px;
    font-size: calc(11px * var(--fs, 1));
  }
  .wg-window-what {
    color: var(--ink-3);
  }
  .wg-window-bar {
    position: relative;
    height: 4px;
    border-radius: 2px;
    background: var(--usage-track);
  }
  .wg-window-bar span {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    border-radius: 2px;
    background: var(--usage);
  }
  .wg-pacing {
    margin: 0;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    color: var(--ink-3);
  }
  .wg-foot-meta {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 0 12px 10px;
    color: var(--ink-3);
    font-size: calc(10.5px * var(--fs, 1));
  }
  .wg-up .wg-foot-meta {
    padding-top: 10px;
    border-top: 1px solid var(--line-subtle);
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
