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
    layout(): Promise<Layout | null>;
    /** Newer windows return a function that stops listening; older ones return nothing. */
    onLayout(fn: (l: Layout) => void): void | (() => void);
    setInteractive(on: boolean): Promise<void>;
    // The optional ones are missing in a widget window started before they were added.
    /** Windows and macOS: where the cursor is over the widget while the mouse goes through, and null once it has left. */
    onCursor?(fn: (at: { x: number; y: number } | null) => void): () => void;
    /** Linux: false when the cursor, as X knows it, has not moved of late, so a mouse event is no sign that it came. */
    came?(): Promise<boolean | null>;
    /** Whether nobody has been at the computer for a few minutes: called with it now and as it changes. */
    onAway?(fn: (away: boolean) => void): () => void;
    /** A press on the widget keeps the mouse until it is let go. */
    hold?(on: boolean): Promise<void>;
    /** A click on the widget went missing (`lost`), or only its end did (components/widget/press.ts). */
    missed?(why: string, lost: boolean): Promise<void>;
    alive?(beat: { hidden: boolean; frameAt: number; waiting?: boolean }): Promise<void>;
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
  import { onMount, tick, untrack } from 'svelte';
  import { app, pending, providers } from '../lib/store.svelte.ts';
  import { refreshAllUsage, setDesktopWidget } from '../lib/actions.ts';
  import { api } from '../lib/api.ts';
  import { reloadFresh, watchBuild } from '../lib/reload.ts';
  import { countdownShort } from '../lib/format.ts';
  import { nextStart, scheduleFor, windowEndsAt } from '../../../shared/windowPlan.ts';
  import type { Provider } from '../../../shared/types.ts';
  import { dur } from '../lib/motion.svelte.ts';
  import { effectiveTheme } from '../lib/prefs.svelte.ts';
  import { autopilotView } from '../shell/status.svelte.ts';
  import { Morph, around, type Rect } from '../components/widget/morph.ts';
  import { ORBIT_MS, REACH, REACH_OLED, orbit } from '../components/widget/orbit.ts';
  import { Rest } from '../components/widget/rest.ts';
  import { CLICK_DUE_MS, Presses } from '../components/widget/press.ts';
  import { PACE, paceOf, verdict, type PaceView } from '../components/widget/pace.ts';
  import StatusDot from '../ui/StatusDot.svelte';
  import Icon from '../components/Icon.svelte';

  // The desktop widget. Its window (desktop/main.js) is a see-through strip down one side of the screen; this page
  // draws in it a small box against the edge that says how well each account's week is being used: a thin upright
  // bar per account, filled with the week's use, a white tick where the week should be by now, the bar in the
  // account's own colour tinted yellow (plan going unused), green (used well) or red (running out before the reset),
  // and a lamp in the worst of those colours.
  //
  // It is one widget at every step, growing rather than changing pages: the same bars get bigger and words appear
  // around them (components/widget/morph.ts).
  //   pointed at   each account's 5-hour bar joins its week bar, with the numbers, the verdict and the countdowns;
  //   clicked      the two bars grow, with the words for each under it; a strip down the outer side folds it;
  //   details      under them, the week day by day, where it is heading and what autopilot does about it.
  // The details button fills the widget's width at its bottom, and the widget opens downwards; placed low on the
  // screen, the button is at the top and it opens upwards. The mouse goes through the strip everywhere but the
  // widget. Drag it along the edge to move it, or away from the edge to carry it to the other side. Opened in a
  // browser it draws the same at the right of the page.
  const bridge = typeof window !== 'undefined' ? window.clautoWidget : undefined;

  type Mode = 'folded' | 'hover' | 'minimal' | 'detailed';
  /** Each step's bars: the week's width, the 5-hour bar's width (none folded), their height, and the gap between. */
  const BARS: Record<Mode, { week: number; win: number; h: number; gap: number }> = {
    folded: { week: 10, win: 0, h: 76, gap: 0 },
    hover: { week: 12, win: 8, h: 96, gap: 6 },
    minimal: { week: 16, win: 12, h: 124, gap: 10 },
    detailed: { week: 16, win: 12, h: 124, gap: 10 },
  };
  /** How wide each step is, by how many accounts there are (the strip is 340px wide); pointed at, the numbers just fit. */
  const HOVER_W = [176, 224, 310];
  const MINIMAL_W = [308, 308, 336];
  const DETAILED_W = [308, 336, 336];
  /** The folded box's height, give or take: where it sits is worked out from it. */
  const FOLD_H = 150;
  /** Opening downwards needs this much room below, unless there is more below than above anyway. */
  const ROOM_DOWN = 560;
  /** Dragged this far past the widget from the edge, it comes loose and the window follows the pointer. */
  const LOOSEN = 60;
  /** How far from the edge it floats while loose. */
  const LOOSE_GAP = 14;
  /** Gone from under the pointer this long, the opened widget folds; it stays a moment, so a slip off it loses nothing. */
  const LINGER_MS = 600;
  /** The same when it was the widget that moved away: it got smaller under a pointer that stayed. */
  const LINGER_SHRUNK_MS = 1500;
  /** And only pointed at, so it doesn't flicker at its border. */
  const HOVER_OUT_MS = 120;
  /**
   * On Linux a sign that the pointer left can go missing: for certain under Wayland when it came in one leap and never
   * moved over the widget. So only pointed at, it folds when the pointer has not stirred for long, and soon when it
   * has not stirred at all since it came. The next move brings it back.
   */
  const STILL_MS = 30_000;
  const LEAP_MS = 2500;
  /** How close its middle may come to the screen's top or bottom. */
  const HALF = 80;
  /** How long a step takes to grow, and to fold back. */
  const GROW_MS = 240;
  const FOLD_MS = 200;
  /** A step asked for with the pointer that has not been drawn by then: the window is told (desktop/widget.js). */
  const DRAWN_MS = 1500;
  /** Sparing an OLED screen, it dims once it has been folded and left alone for this long. */
  const DIM_MS = 60_000;

  const live = $derived(app.connected && !!app.state);
  // The pace (with its date arithmetic) moves by the minute; only the countdown text below ticks every second.
  const views = $derived<PaceView[]>(live && app.state ? providers().map((p) => paceOf(app.state!, p, app.minute)) : []);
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
  let linux = false;
  /** The folded widget's middle, px from the strip's top. */
  let cy = $state(0);
  /** Where that is as a share of the strip's height: it is what is kept, so a new height can work cy out again. */
  let ratio = $state(0.3);
  /** How far its near side is from the edge: 0 against it, more while it is loose. */
  let inset = $state(0);
  let loose = $state(false);
  let open = $state<null | 'minimal' | 'detailed'>(null);
  let hovering = $state(false);
  let dragging = $state(false);
  /** For the frame the window jumps to the other side, so nothing flashes in between. */
  let hidden = $state(false);
  /** The pointer is over it, whether or not it has rested there yet. */
  let near = $state(false);
  let box = $state<HTMLElement>();

  // Never long in quite the same place (components/widget/orbit.ts), and with "Protect an OLED screen" on (Settings):
  // black, dimmed while it is left alone, and gone while nobody is at the computer.
  const oled = $derived(app.state?.settings.widgetOled === true);
  let steps = $state(Math.floor(Date.now() / ORBIT_MS));
  const drift = $derived(orbit(steps, oled ? REACH_OLED : REACH));
  /** Against the edge it stays attached to it: what it moves inwards by is added to its width there. */
  const pad = $derived(loose ? 0 : drift.x);
  let dimmed = $state(false);
  let away = $state(false);
  onMount(() => {
    // Only while nobody uses it: it never moves under the pointer.
    const t = setInterval(() => idle && !hidden && steps++, ORBIT_MS);
    return () => clearInterval(t);
  });
  $effect(() => {
    dimmed = false;
    // Back at the computer, it is bright again for a while.
    if (!oled || !idle || away) return;
    const t = setTimeout(() => (dimmed = true), DIM_MS);
    return () => clearTimeout(t);
  });
  $effect(() => {
    away = false;
    if (oled) return bridge?.onAway?.((a) => (away = a));
  });
  $effect(() => {
    document.documentElement.dataset.theme = oled ? 'dark' : effectiveTheme();
  });

  const mode = $derived<Mode>(open ?? (hovering && !dragging && !loose ? 'hover' : 'folded'));
  const opened = $derived(mode === 'minimal' || mode === 'detailed');
  const shown = $derived(mode !== 'folded');
  const bars = $derived(BARS[mode]);
  const boxW = $derived(
    mode === 'folded'
      ? Math.max(50, n * BARS.folded.week + (n - 1) * 8 + 24)
      : mode === 'hover'
        ? HOVER_W[n - 1]
        : mode === 'minimal'
          ? MINIMAL_W[n - 1]
          : DETAILED_W[n - 1],
  );
  // Where the folded widget is, and which way it opens from there: down, keeping its top where it is, unless the
  // room below is short and there is more above; then up, keeping its bottom. Taller than the room, it scrolls.
  const foldTop = $derived(Math.min(Math.max(cy + drift.y - FOLD_H / 2, 8), Math.max(8, H - FOLD_H - 8)));
  const below = $derived(H - 8 - foldTop);
  const above = $derived(foldTop + FOLD_H - 8);
  const dir = $derived<'down' | 'up'>(below >= ROOM_DOWN || below >= above ? 'down' : 'up');
  const room = $derived(Math.max(FOLD_H, dir === 'down' ? below : above));
  const anchor = $derived(dir === 'down' ? `top: ${foldTop}px` : `bottom: ${H - foldTop - FOLD_H}px`);
  const clampCy = (y: number) => Math.min(Math.max(y, Math.min(HALF, H / 2)), Math.max(Math.min(HALF, H / 2), H - HALF));

  onMount(() => {
    document.documentElement.classList.add('widget-mode');
    document.title = 'Clauto widget';
    // The window refuses (null) when it is gone or not ready: keep the last good layout.
    const place = (l: Layout | null | undefined) => {
      if (!l || (l.edge !== 'left' && l.edge !== 'right') || !Number.isFinite(l.ratio)) return;
      edge = l.edge;
      ratio = l.ratio;
      linux = l.platform === 'linux';
      cy = clampCy(l.ratio * H);
      placed = true;
    };
    let off: void | (() => void);
    let offCursor: (() => void) | undefined;
    if (bridge) {
      bridge.layout().then(place, () => {});
      off = bridge.onLayout((l) => {
        fold();
        place(l);
        // The window may have lost its shape to the new screen.
        sentRegion = null;
        settle();
      });
      offCursor = bridge.onCursor?.((at) => point(at, true));
    } else {
      place({ edge: 'right', ratio: 0.3, platform: '' });
    }
    return () => {
      document.documentElement.classList.remove('widget-mode');
      if (typeof off === 'function') off();
      offCursor?.();
      rest.cancel();
      clearTimeout(leaving);
      morph?.stop();
    };
  });
  // A new resolution or monitor changes the window's height after the layout message may have arrived: the place
  // along the edge is the stored ratio of whatever the height is now.
  $effect(() => {
    void H;
    untrack(() => {
      if (placed && !dragging && !loose && !press) cy = clampCy(ratio * H);
    });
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
  // A rebuild of the web UI alone leaves the server as it was, so the page it serves is checked too. The new build
  // loads once the widget is folded and no one is pointing at it, so it never changes under the mouse.
  let newBuild = $state(false);
  onMount(() => watchBuild(() => (newBuild = true)));
  $effect(() => {
    if (newBuild && idle) reloadFresh();
  });

  // ---- motion: each step is laid out at once, and what is seen moves there (components/widget/morph.ts) ----
  let morph: Morph | null = null;
  /** The steps it grows or folds between: another one, or another number of accounts. */
  const step = $derived(`${mode} ${n} ${live}`);
  $effect.pre(() => {
    void step;
    untrack(() => morph?.before());
  });
  $effect(() => {
    void step;
    untrack(() => {
      if (!box) return;
      morph ??= new Morph(box);
      morph.play(dur(shown ? GROW_MS : FOLD_MS), cover, settle);
      if (shown) awaitFrame();
    });
  });
  /** A frame, or a moment when none is drawn: what waits for it must go on either way. */
  const frame = () =>
    new Promise<void>((r) => {
      requestAnimationFrame(() => r());
      setTimeout(r, 100);
    });
  /** Glide sideways to where it is from `px` further away from the edge. */
  async function slideFrom(px: number, ms: number) {
    if (!box || !dur(ms) || Math.abs(px) < 1) return;
    const a = box.animate([{ transform: `translateX(${edge === 'right' ? -px : px}px)` }, { transform: 'none' }], { duration: ms, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' });
    await new Promise((r) => setTimeout(r, ms));
    a.cancel();
  }

  /** When it last got smaller by a click, maybe from under the pointer. */
  let shrunkAt = 0;
  function expand(to: 'minimal' | 'detailed') {
    stay();
    if (open === 'detailed' && to === 'minimal') shrunkAt = Date.now();
    open = to;
  }
  /** Back to the edge at once, past the step for pointing at it. */
  function fold() {
    stay();
    rest.cancel();
    open = null;
    hovering = false;
    near = false;
    stirred = 0;
    setInteractive(false);
  }

  // ---- the mouse: through the strip, except over the widget ----
  let interactive = false;
  function setInteractive(on: boolean) {
    if (on === interactive) return;
    interactive = on;
    void bridge?.setInteractive(on);
  }
  let leaving: ReturnType<typeof setTimeout> | undefined;
  function stay() {
    clearTimeout(leaving);
    leaving = undefined;
  }
  interface Spot {
    x: number;
    y: number;
  }
  /** Where on the screen the pointer was last seen while the widget was on its way back to the edge. */
  let landing: (Spot & { lookedUp: boolean }) | null = null;
  // The folded widget answers the mouse only once it has come to rest on it, never to one passing over it.
  const rest = new Rest(() => {
    hovering = true;
    setInteractive(true);
  });
  /**
   * Where the pointer is in the window, or null once it has left: from the page's own mouse events, and on Windows
   * and macOS also from the window, which looks up the cursor while the mouse goes through. `on`: on the screen.
   */
  function point(at: Spot | null, lookedUp = false, on = at && { x: window.screenX + at.x, y: window.screenY + at.y }) {
    // The window lets go of the mouse by itself as it leaves.
    if (!at) {
      interactive = false;
      presses.left();
    }
    if (press) return;
    if (loose) {
      // On its way back to the edge it answers nothing. A pointer waiting for it there is looked at as it lands,
      // since one that lies still says nothing more.
      landing = on && { ...on, lookedUp };
      rest.cancel();
      near = false;
      hovering = false;
      return;
    }
    const over = !!at && !!document.elementFromPoint(at.x, at.y)?.closest('.wg-hit');
    if (over) {
      stay();
      if (open || hovering) {
        near = true;
        setInteractive(true);
        return;
      }
      const sure = () => {
        rest.sure();
        near = rest.here;
      };
      if (on && rest.over(on.x, on.y)) {
        // Looked up, it is here. Told by an event, it is too once a first one has been seen to leave; until then
        // the window knows whether the cursor really moved here (rest.ts).
        if (lookedUp || seenLeaving || !bridge?.came) rest.sure();
        else void bridge.came().then((yes) => yes !== false && sure(), sure);
      }
      near = rest.here;
      return;
    }
    near = false;
    rest.cancel();
    setInteractive(false);
    // Counted from when it left, however much it moves around outside.
    if (leaving !== undefined || (!open && !hovering)) return;
    const slipped = Date.now() - shrunkAt < FOLD_MS + 200;
    leaving = setTimeout(fold, !open ? HOVER_OUT_MS : slipped ? LINGER_SHRUNK_MS : LINGER_MS);
  }
  let still: ReturnType<typeof setTimeout> | undefined;
  /** How many times the pointer was seen to move since it came over the window. */
  let stirred = 0;
  function watchStill() {
    clearTimeout(still);
    if (linux && mode === 'hover') still = setTimeout(fold, stirred > 1 ? STILL_MS : LEAP_MS);
  }
  $effect(() => {
    void mode;
    untrack(watchStill);
    return () => clearTimeout(still);
  });
  function track(e: MouseEvent) {
    stirred++;
    watchStill();
    // Its release never came (the screen was locked, another window took the mouse): it is over all the same.
    if (press && !(e.buttons & 1)) void release(press);
    if (presses.moved(e.buttons, onFace(e))) missedClick('the button was held down on it, and no press came');
    point({ x: e.clientX, y: e.clientY }, false, { x: e.screenX, y: e.screenY });
  }
  /** It was told that the pointer left, so X has it right: only a page that just started is told of one that isn't there. */
  let seenLeaving = false;
  function left() {
    stirred = 0;
    seenLeaving = true;
    presses.left();
    if (!press) point(null);
  }

  // Where the widget is in the window. Linux can't pass the mouse through a window by itself: the window takes its
  // shape instead, and draws nothing outside it. Elsewhere the window looks for the cursor there (desktop/widget.js).
  // Sent once as a step starts, for all it covers on the way, and once as it ends: not for every frame between.
  let sentRegion: Rect | null = null;
  function sendRegion(r: Rect) {
    if (!bridge || !placed) return;
    const m = { x: Math.floor(r.x) - 8, y: Math.floor(r.y) - 8, width: Math.ceil(r.width) + 17, height: Math.ceil(r.height) + 17 };
    const s = sentRegion;
    if (s && s.x === m.x && s.y === m.y && s.width === m.width && s.height === m.height) return;
    sentRegion = m;
    void bridge.setRegion(m).catch(() => (sentRegion = null));
  }
  /** Where it rests, whatever is still moving on the screen. */
  const resting = (b: HTMLElement): Rect => ({ x: b.offsetLeft, y: b.offsetTop, width: b.offsetWidth, height: b.offsetHeight });
  function cover(r: Rect) {
    // Carried loose, it has the whole strip. Slid along the edge, it can be anywhere down the side.
    if (!loose) sendRegion(dragging ? { ...r, y: 0, height: H } : r);
  }
  function settle() {
    if (box && (dragging || !morph?.moving)) cover(resting(box));
  }
  // Moved, or its words changed its size.
  $effect(() => {
    void [placed, anchor, edge, inset, dragging, loose, W, H];
    untrack(settle);
  });
  $effect(() => {
    if (!box) return;
    const ro = new ResizeObserver(() => settle());
    ro.observe(box);
    return () => ro.disconnect();
  });

  // Every second while the page runs: a window whose page has stopped (hung, broken by an error, or drawing no
  // frames) reloads it. A frame asked for each second says when the last one was drawn.
  let frameAt = 0;
  let awaited: ReturnType<typeof setTimeout> | undefined;
  /** Someone is pointing at it: a step that isn't drawn soon is a picture that froze. */
  function awaitFrame() {
    clearTimeout(awaited);
    awaited = setTimeout(() => void bridge?.alive?.({ hidden: document.hidden, frameAt, waiting: true }), DRAWN_MS);
    requestAnimationFrame(() => {
      frameAt = Date.now();
      clearTimeout(awaited);
    });
  }
  $effect(() => {
    void app.now;
    requestAnimationFrame(() => (frameAt = Date.now()));
    void bridge?.alive?.({ hidden: document.hidden, frameAt });
  });

  // ---- dragging: along the edge it slides; away from it, it comes loose and joins the side it is let go nearer ----
  interface Press {
    id: number;
    /** Where it went down, and where it was last, on the screen. */
    sx: number;
    sy: number;
    x: number;
    y: number;
    gx: number;
    gy: number;
    moved: boolean;
    loose: boolean;
  }
  let press: Press | null = null;
  let dragged = false;
  let raf = 0;
  /** The box's middle across, where the pointer holds it while it is loose. */
  const middleX = () => (edge === 'right' ? W - inset - boxW / 2 : inset + boxW / 2);

  let draggedTimer: ReturnType<typeof setTimeout> | undefined;
  function down(e: PointerEvent) {
    if (open || e.button !== 0) return;
    // A drag with no click after it must not swallow this press's click.
    dragged = false;
    rest.cancel();
    void bridge?.hold?.(true);
    press = { id: e.pointerId, sx: e.screenX, sy: e.screenY, x: e.screenX, y: e.screenY, gx: e.clientX - middleX(), gy: e.clientY - cy, moved: false, loose: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    p.x = e.screenX;
    p.y = e.screenY;
    if (!p.moved && Math.hypot(e.screenX - p.sx, e.screenY - p.sy) < 4) return;
    p.moved = true;
    dragging = true;
    const fromEdge = edge === 'right' ? W - e.clientX : e.clientX;
    if (!p.loose && bridge && fromEdge > boxW + LOOSEN) {
      p.loose = true;
      loose = true;
      hovering = false;
      // Loose, it hangs from the pointer by its middle.
      p.gx = 0;
      // The whole strip moves from here on, and nothing outside it has to be reached.
      sendRegion({ x: 0, y: 0, width: W, height: H });
      inset = LOOSE_GAP;
      void slideFrom(-LOOSE_GAP, 160);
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
  function up(e: PointerEvent) {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    // One that was cut short says nothing of where: it is let go where it was last.
    if (e.type === 'pointerup') {
      p.x = e.screenX;
      p.y = e.screenY;
      // It came up where it went down: a click, whether or not the browser says so (components/widget/press.ts).
      if (!p.moved) {
        clearTimeout(clickDue);
        clickDue = setTimeout(() => missedClick('a press came up, and no click followed', false), CLICK_DUE_MS);
      }
    }
    void release(p);
  }
  async function release(p: Press) {
    press = null;
    dragging = false;
    void bridge?.hold?.(false);
    if (!p.moved) return;
    // The click that ends a drag comes right after the release; if none does, forget the drag.
    dragged = true;
    clearTimeout(draggedTimer);
    draggedTimer = setTimeout(() => (dragged = false), 300);
    cancelAnimationFrame(raf);
    if (!p.loose || !bridge) {
      ratio = cy / H;
      void bridge?.place(ratio)?.catch?.(() => {});
      return;
    }
    // Where its middle was let go, on the screen; the window then jumps to that side's edge.
    const sx = p.x - p.gx;
    const sy = p.y - p.gy;
    landing = null;
    hidden = true;
    try {
      await frame();
      const res = await bridge.dock(sx, sy).catch(() => null);
      let from = LOOSE_GAP;
      if (res) {
        edge = res.edge;
        cy = clampCy(sy - res.y);
        ratio = cy / H;
        const half = boxW / 2;
        from = Math.min(Math.max(res.edge === 'right' ? res.x + W - sx - half : sx - half - res.x, 0), W - boxW);
      }
      inset = 0;
      await tick();
      await frame();
      if (box) sendRegion(around(resting(box), { ...resting(box), x: edge === 'right' ? W - boxW - from : from }));
      hidden = false;
      // It flows back into the edge from where it was let go.
      await slideFrom(from, 300);
    } finally {
      // Whatever went wrong, the widget must not stay invisible or loose.
      hidden = false;
      await land();
    }
  }
  async function land() {
    // Caught on its way, it is carried again.
    if (press?.loose) return;
    inset = 0;
    loose = false;
    await tick();
    const l = landing;
    landing = null;
    if (l) point({ x: l.x - window.screenX, y: l.y - window.screenY }, l.lookedUp, l);
  }
  function click() {
    clearTimeout(clickDue);
    clickDue = undefined;
    if (dragged) {
      dragged = false;
      return;
    }
    expand('minimal');
  }

  // Clicks that never reached the page whole (components/widget/press.ts): what arrived of one opens the widget all
  // the same, and the window is told, which makes itself anew if that keeps happening.
  const presses = new Presses();
  let clickDue: ReturnType<typeof setTimeout> | undefined;
  /** Over the widget's face: the button that covers it folded or pointed at. */
  const onFace = (e: Event) => !open && e.target instanceof Element && !!e.target.closest('.wg-cover');
  function missedClick(why: string, lost = true) {
    clickDue = undefined;
    void bridge?.missed?.(why, lost)?.catch?.(() => {});
    if (!open && !loose) expand('minimal');
  }
  function released(e: PointerEvent) {
    if (presses.released(e.button === 0, onFace(e))) missedClick('the button came up on it, and no press came');
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      fold();
    }
  }

  // ---- what it says ----
  const whole = (n: number | null) => (n === null ? '–' : `${Math.round(n)}%`);
  const until = (t: number | null) => (t && t > app.now ? countdownShort(t, app.now) : '–');
  /** "2d20h", "4h5m": a countdown as narrow as it goes. */
  const tight = (t: number | null) => until(t).replace(' ', '');
  /** Narrow columns (three accounts) take the narrow countdowns. */
  const cd = (t: number | null) => (n >= 3 ? tight(t) : until(t));
  const windowName = (x: PaceView) => (x.p === 'codex' ? 'Window' : '5-hour');
  /** On a window schedule with no window running: when Clauto starts the next one. */
  function nextWindow(p: Provider): number | null {
    const st = app.state;
    if (!st) return null;
    const sched = scheduleFor(st.settings, p);
    if (sched.mode !== 'schedule' || windowEndsAt(st.providerUsage[p], app.minute) !== null) return null;
    const w = nextStart(sched, app.minute, null);
    return w ? Math.max(w.start, app.now + 60_000) : null;
  }
  /** When the account's 5-hour window resets, when the schedule starts the next one (▸), or why there is no countdown. */
  const windowLeft = (x: PaceView) => {
    if (x.window.resetsAt && x.window.resetsAt > app.now) return `↻ ${cd(x.window.resetsAt)}`;
    const next = nextWindow(x.p);
    return next ? `▸ ${cd(next)}` : x.window.used === null ? 'no reading' : 'idle';
  };
  const windowFill = (x: PaceView) => Math.max(0, Math.min(100, x.window.used ?? 0));
  const status = $derived(!live ? (app.auth.needed ? 'Open Clauto to sign in' : 'Connecting to Clauto…') : '');
  const summary = $derived(
    !live
      ? `Weekly pace: ${status}`
      : `Weekly pace: ${v.text}. ` +
          views
            .map(
              (x) =>
                `${x.name} ${PACE[x.state].label.toLowerCase()}${x.used !== null ? `, ${whole(x.used)} of the week used against ${whole(x.expected)} expected by now` : ''}` +
                `${x.window.used !== null ? `, ${windowName(x).toLowerCase()} ${whole(x.window.used)}${x.window.resetsAt && x.window.resetsAt > app.now ? ` resetting in ${until(x.window.resetsAt)}` : nextWindow(x.p) ? `, next window in ${until(nextWindow(x.p))}` : ''}` : ''}`,
            )
            .join('; ') +
          (nearest ? `. Next weekly reset in ${until(nearest)}` : '') +
          (ap?.working ? (app.state?.settings.simpleMode ? '. A card is running' : '. Autopilot working') : ap?.mode === 'paused' ? (app.state?.settings.simpleMode ? '. A card is paused' : '. Autopilot paused') : ''),
  );
  /** Opened, each column says its own state, so beside Open Clauto the verdict only needs a few words. */
  const headText = $derived(n === 1 || v.state === 'unknown' ? PACE[v.state].label : v.state === 'good' ? 'All used well' : v.short);
  const idle = $derived(mode === 'folded' && !near && !dragging && !loose);
  /** The details arrow points out of the widget, away from the edge and the way it opens; back in, it points home. */
  const arrowFlip = $derived(`scale(${edge === 'right' ? -1 : 1}, ${dir === 'down' ? -1 : 1})`);
  const arrowBack = $derived(mode === 'detailed');

  // Every added account's usage read again at once. The widget shows no toasts, so a reading that fails turns the
  // button red for a while, saying so on it.
  let refreshFailed = $state(false);
  let failTimer: ReturnType<typeof setTimeout> | undefined;
  async function refreshAll() {
    clearTimeout(failTimer);
    refreshFailed = false;
    const ok = await refreshAllUsage(providers());
    if (!ok) {
      refreshFailed = true;
      failTimer = setTimeout(() => (refreshFailed = false), 6000);
    }
  }
  const refreshLabel = $derived(
    pending.usage ? 'Reading usage…' : refreshFailed ? "Some usage couldn't be read; try again" : n > 1 ? "Read every account's usage again" : 'Read the usage again',
  );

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

<svelte:window onkeydown={key} onmousemove={track} onmouseout={(e) => !e.relatedTarget && left()} onpointerdowncapture={() => presses.pressed()} onpointerup={released} />

<!-- Opened by pointing at it or more: a button the width of the widget, out to the details and back. -->
<!-- data-k names what a step shares with the next, so it moves there; data-shape is stretched on the way (morph.ts). -->
{#snippet detailsBar()}
  {#if shown}
    <button type="button" class="wg-details" aria-label={arrowBack ? 'Fewer details' : 'Show the details'} onclick={() => expand(mode === 'detailed' ? 'minimal' : 'detailed')}>
      <span class="wg-details-back" data-k="details-back" data-shape></span>
      <span class="wg-details-text" data-k="details-{arrowBack}">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="transform: {arrowFlip}" aria-hidden="true">
          <path d="M18.5 13A7.5 7.5 0 1 1 11 5.5" />
          {#if arrowBack}<path d="M20 4l-8 8" /><path d="M12 6.5V12h5.5" />{:else}<path d="M11 13l9-9" /><path d="M14.5 4H20v5.5" />{/if}
        </svg>
        <span>{arrowBack ? 'Fewer details' : 'Details'}</span>
      </span>
    </button>
  {/if}
{/snippet}

<div class="wg-strip wg-{edge}" class:wg-browser={!bridge} class:wg-idle={idle} class:wg-oled={oled} class:wg-dimmed={dimmed} class:wg-away={away && !near} class:wg-hidden={hidden || !placed} bind:clientWidth={W} bind:clientHeight={H}>
  <div class="wg-box wg-hit wg-{dir}" class:wg-loose={loose} bind:this={box} style="{edge}: {inset}px; {anchor}; width: {boxW + pad}px; padding-{edge}: {pad}px">
    <div class="wg-in wg-m-{mode}" class:wg-tight={opened && n >= 3} style="width: {boxW - (loose ? 2 : 1)}px">
      <!-- Opened: a strip down the outer side, the widget's whole height, folds it back. -->
      {#if opened}
        <button type="button" class="wg-rail" data-k="rail" aria-label="Fold the widget" title="Fold" onclick={fold}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d={edge === 'right' ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'} />
          </svg>
        </button>
      {/if}

      <div class="wg-body" style="max-height: {room}px">
        {#if dir === 'up'}{@render detailsBar()}{/if}

        <div class="wg-core">
          <!-- The verdict: folded a lamp, then the lamp with its words, and opened Open Clauto beside it. -->
          <div class="wg-head">
            <span class="wg-verdict wg-s-{live ? v.state : 'unknown'}">
              {#if shown}<span class="wg-pill" data-k="pill" data-shape></span>{/if}
              <span class="wg-lamp" data-k="lamp" data-shape aria-hidden="true">{live ? PACE[v.state].glyph : '·'}</span>
              {#if shown}
                {@const words = live ? (opened ? headText : v.text) : status}
                <span class="wg-verdict-text" data-k="verdict-{words}">{words}</span>
              {/if}
            </span>
            {#if opened}
              <span class="wg-actions">
                <button
                  type="button"
                  class="wg-refresh"
                  class:wg-failed={refreshFailed}
                  data-k="refresh"
                  aria-label={refreshLabel}
                  title={refreshLabel}
                  aria-busy={pending.usage || undefined}
                  disabled={pending.usage || !live}
                  onclick={refreshAll}
                >
                  <span class:wg-spin={pending.usage}><Icon name="refresh" size={14} /></span>
                </button>
                <button type="button" class="wg-open" data-k="open" onclick={openApp}>Open Clauto<Icon name="external" size={11} /></button>
              </span>
            {/if}
          </div>

          <div class="wg-cols" style="gap: {mode === 'folded' ? 8 : n >= 3 ? 0 : 4}px">
            {#each views as x (x.p)}
              <div class="wg-pc wg-tint wg-p-{x.p} wg-s-{x.state}">
                {#if shown}<span class="wg-pname" data-k="{x.p}-name"><span class="wg-sq" aria-hidden="true"></span>{x.name}</span>{/if}
                {#if opened}<span class="wg-state" data-k="{x.p}-state">{PACE[x.state].glyph} {PACE[x.state].label}</span>{/if}

                <div class="wg-pair">
                  <!-- The week: how well it is being used. -->
                  <div class="wg-stack">
                    {#if shown}<span class="wg-val tabular" data-k="{x.p}-val">{whole(x.used)}</span>{/if}
                    <span class="wg-bar" data-k="{x.p}-bar" data-shape style="width: {bars.week}px; height: {bars.h}px" aria-hidden="true">
                      {#if x.state !== 'unknown'}
                        <span class="wg-pre" class:wg-whole={x.post === 0 && x.gap === 0} style="height: {x.pre}%"></span>
                        {#if x.post > 0}<span class="wg-post" style="bottom: {x.tick}%; height: {x.post}%"></span>{/if}
                        {#if x.gap > 0}<span class="wg-gap" style="bottom: {x.fill}%; height: {x.gap}%"></span>{/if}
                        {#if x.expected !== null}<span class="wg-tick" style="bottom: {x.tick}%"></span>{/if}
                      {/if}
                    </span>
                    {#if opened}
                      <div class="wg-cap" data-k="{x.p}-cap">
                        <span class="wg-cap-name">Week</span>
                        <span class="tabular">exp. {whole(x.expected)}</span>
                        <span class="tabular">↻ {cd(x.resetsAt)}</span>
                      </div>
                    {/if}
                  </div>
                  <!-- Beside it, the 5-hour window, in the usage blue, with autopilot's budget marked. -->
                  {#if shown}
                    <div class="wg-stack" style="margin-inline-start: {opened && n >= 3 ? 4 : bars.gap}px">
                      <span class="wg-val wg-val-win tabular" data-k="{x.p}-win-val">{whole(x.window.used)}</span>
                      <span
                        class="wg-bar wg-win"
                        class:wg-win-over={x.window.used !== null && x.window.used >= x.window.budget}
                        data-k="{x.p}-win"
                        data-shape
                        style="width: {bars.win}px; height: {bars.h}px"
                        aria-hidden="true"
                      >
                        <span class="wg-win-fill" style="height: {windowFill(x)}%"></span>
                        {#if x.window.budget < 100}<span class="wg-win-budget" style="bottom: {x.window.budget}%"></span>{/if}
                      </span>
                      <div class="wg-cap">
                        {#if opened}<span class="wg-cap-name" data-k="{x.p}-win-name">{windowName(x)}</span>{/if}
                        <strong class="tabular" data-k="{x.p}-win-left">{windowLeft(x)}</strong>
                      </div>
                    </div>
                  {/if}
                </div>
                {#if !shown}<span class="wg-stripe" data-k="{x.p}-stripe" aria-hidden="true"></span>{/if}

                <!-- The details: the week day by day, where it is heading, and what autopilot does about it. -->
                {#if mode === 'detailed'}
                  <div class="wg-more" data-k="{x.p}-more">
                    {#if x.state === 'unknown'}
                      <p class="wg-note">{x.note}</p>
                    {:else}
                      {#if x.days.length}
                        <span class="wg-eyebrow">Day by day</span>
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
                      {/if}
                      {#if x.projected !== null}<span class="wg-at-reset tabular">→ <b>{whole(x.projected)}</b> at the reset</span>{/if}
                      <p class="wg-note">{x.note}</p>
                      {#if x.pacing}<p class="wg-pacing">{x.pacing}</p>{/if}
                    {/if}
                  </div>
                {/if}
              </div>
            {:else}
              <div class="wg-pc"><span class="wg-bar wg-unknown" data-k="none-bar" data-shape style="width: {bars.week}px; height: {bars.h}px"></span></div>
            {/each}
          </div>

          <!-- The next weekly reset: tight folded, in words when pointed at; opened, each account has its own. -->
          {#if !opened}
            <div class="wg-week tabular" data-k="week-{shown}">{#if shown}week ↻ {until(nearest)}{:else}{live ? tight(nearest) : '…'}{/if}</div>
          {/if}

          <!-- Folded or pointed at, the whole of it is one button: click to open, drag to move. -->
          {#if !opened}
            <button
              type="button"
              class="wg-cover"
              aria-label="{summary}. Show details"
              onpointerdown={down}
              onpointermove={move}
              onpointerup={up}
              onpointercancel={up}
              onlostpointercapture={up}
              onclick={click}
            ></button>
          {/if}
        </div>

        {#if dir === 'down'}{@render detailsBar()}{/if}

        {#if mode === 'detailed'}
          <div class="wg-meta" data-k="meta">
            <StatusDot tone={app.connected ? 'good' : 'warning'} size="sm" />{app.connected ? 'Live' : 'Reconnecting'}
            {#if bridge}
              <span aria-hidden="true">·</span>
              <button type="button" class="wg-quiet" onclick={() => void setDesktopWidget(false)} title="Turn the desktop widget off (turn it back on from Clauto's sidebar)">Turn off</button>
            {/if}
          </div>
        {/if}
      </div>
    </div>
    {#if pip}<span class="wg-pip wg-pip-{pip}" aria-hidden="true"></span>{/if}
  </div>
</div>

<style>
  .wg-strip {
    --ease: cubic-bezier(0.22, 0.9, 0.24, 1);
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

  /* The widget: a flat box against the edge, like the app's panels, rounded only on the side away from it. Its size
     is what it holds; from one step to the next its outline moves there (components/widget/morph.ts), uncovering
     what is already laid out inside it, held at the corner the widget grows from. */
  .wg-box {
    position: absolute;
    display: flex;
    box-sizing: border-box;
    overflow: hidden;
    background: var(--surface-1);
    border: 1px solid var(--line);
    box-shadow:
      0 8px 18px rgb(0 0 0 / 0.22),
      0 1px 2px rgb(0 0 0 / 0.14);
    transition:
      border-radius var(--dur-2, 160ms),
      opacity var(--dur-2, 160ms) var(--ease);
  }
  .wg-up {
    align-items: flex-end;
  }
  .wg-down {
    align-items: flex-start;
  }
  .wg-right .wg-box {
    justify-content: flex-end;
    border-right-width: 0;
    border-radius: 10px 0 0 10px;
  }
  .wg-left .wg-box {
    justify-content: flex-start;
    border-left-width: 0;
    border-radius: 0 10px 10px 0;
  }
  .wg-box.wg-loose {
    border-width: 1px;
    border-radius: 10px;
  }
  /* Folded and left alone it steps back a little, until the pointer comes near. */
  .wg-idle .wg-box {
    opacity: 0.85;
  }
  /* Sparing an OLED screen: black is a pixel that is off, so only what it says is lit. */
  .wg-oled {
    --surface-1: #000;
    --surface-2: #000;
    --line: #1a1d23;
  }
  .wg-oled .wg-box {
    box-shadow: none;
  }
  .wg-dimmed .wg-box {
    opacity: 0.45;
    transition-duration: 2s;
  }
  .wg-away .wg-box {
    opacity: 0;
    transition-duration: 2s;
  }
  .wg-in {
    display: flex;
    flex: none;
  }
  .wg-left .wg-in {
    flex-direction: row-reverse;
  }
  /* While it moves, parts come from outside where they will be; the outline alone cuts them off. */
  .wg-box:global(.wg-moving) .wg-body {
    overflow: visible;
  }
  .wg-box:global(.wg-moving) [data-k] {
    transform-origin: center;
    will-change: transform, opacity;
  }
  /* What the step before had and this one doesn't, fading out where it was. */
  .wg-in:global(.wg-ghost) {
    position: absolute;
    pointer-events: none;
  }
  .wg-up .wg-in:global(.wg-ghost) {
    bottom: 0;
  }
  .wg-down .wg-in:global(.wg-ghost) {
    top: 0;
  }
  .wg-right .wg-in:global(.wg-ghost) {
    right: 0;
  }
  .wg-left .wg-in:global(.wg-ghost) {
    left: 0;
  }
  .wg-body {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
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

  /* The fold strip: down the outer side, as tall as the widget. */
  .wg-rail {
    display: grid;
    place-items: center;
    flex: none;
    align-self: stretch;
    width: 24px;
    padding: 0;
    border: 0;
    background: var(--surface-2);
    color: var(--ink-3);
    cursor: pointer;
    transition:
      background-color var(--dur-2, 160ms),
      color var(--dur-2, 160ms);
  }
  .wg-right .wg-rail {
    border-right: 1px solid var(--line-subtle);
  }
  .wg-left .wg-rail {
    border-left: 1px solid var(--line-subtle);
  }
  .wg-rail:hover {
    background: var(--hover);
    color: var(--ink-1);
  }

  .wg-core {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 10px 6px 9px;
  }
  .wg-m-hover .wg-core {
    padding: 11px 10px 9px;
  }
  .wg-m-minimal .wg-core,
  .wg-m-detailed .wg-core {
    align-items: stretch;
    padding: 10px 10px 8px;
  }
  /* Folded or pointed at, one button over all of it, under the details button. */
  .wg-cover {
    position: absolute;
    inset: 0;
    z-index: 1;
    padding: 0;
    border: 0;
    background: none;
    cursor: grab;
    touch-action: none;
  }
  .wg-cover:active {
    cursor: grabbing;
  }

  /* The verdict: a lamp in the worst state's colour, with its mark for when colour isn't enough; then its words. */
  .wg-head {
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 9px;
  }
  .wg-m-minimal .wg-head,
  .wg-m-detailed .wg-head {
    justify-content: space-between;
    margin-bottom: 4px;
  }
  .wg-verdict {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-width: 0;
    color: var(--s);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 700;
    white-space: nowrap;
  }
  .wg-in:not(.wg-m-folded) .wg-verdict {
    padding: 3px 4px 3px 3px;
  }
  .wg-pill {
    position: absolute;
    inset: 0;
    border-radius: var(--r-full, 999px);
    background: color-mix(in oklab, var(--s) 14%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--s) 45%, transparent);
  }
  .wg-lamp {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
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
  .wg-verdict-text {
    position: relative;
    display: block;
    min-width: 0;
    padding: 0 6px 0 6px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wg-actions {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    margin-left: 8px;
  }
  .wg-refresh {
    display: grid;
    place-items: center;
    flex: none;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 50%;
    background: var(--surface-2);
    color: var(--ink-2);
    cursor: pointer;
    transition:
      border-color var(--dur-2, 160ms),
      color var(--dur-2, 160ms);
  }
  .wg-refresh:hover:not(:disabled) {
    border-color: var(--line-strong);
    color: var(--ink-1);
  }
  .wg-refresh:disabled {
    cursor: default;
  }
  .wg-refresh.wg-failed {
    border-color: color-mix(in oklab, var(--critical-ink) 60%, transparent);
    color: var(--critical-ink);
  }
  .wg-refresh span {
    display: grid;
  }
  .wg-spin {
    animation: wg-spin 0.9s linear infinite;
  }
  @keyframes wg-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .wg-open {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--r-full, 999px);
    background: var(--ink-1);
    color: var(--ink-inverse);
    font: inherit;
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
    cursor: pointer;
    transition: opacity var(--dur-2, 160ms);
  }
  .wg-open:hover {
    opacity: 0.88;
  }

  /* A column per account: its name and state, its two bars with their words under them, and the details. */
  .wg-cols {
    display: flex;
    justify-content: center;
    align-items: flex-start;
  }
  .wg-pc {
    display: flex;
    flex-direction: column;
    align-items: center;
    flex: 1 1 0;
    min-width: 0;
    text-align: center;
  }
  .wg-m-folded .wg-pc {
    flex: none;
  }
  .wg-pname {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    padding-bottom: 3px;
    color: var(--ink-2);
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
  }
  .wg-m-minimal .wg-pname,
  .wg-m-detailed .wg-pname {
    color: var(--ink-1);
    font-size: calc(12.5px * var(--fs, 1));
  }
  .wg-sq {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 2px;
    background: var(--c);
  }
  .wg-state {
    display: block;
    padding-bottom: 6px;
    color: var(--s);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
  }
  .wg-pair {
    display: flex;
    align-items: flex-start;
    justify-content: center;
  }
  .wg-stack {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .wg-val {
    display: block;
    padding-bottom: 4px;
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 650;
    white-space: nowrap;
  }
  .wg-val-win {
    color: var(--usage-ink);
  }
  .wg-m-minimal .wg-val,
  .wg-m-detailed .wg-val {
    font-size: calc(14px * var(--fs, 1));
  }
  .wg-cap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    padding-top: 6px;
    color: var(--ink-3);
    font-size: calc(10.5px * var(--fs, 1));
    line-height: calc(13px * var(--fs, 1));
    white-space: nowrap;
  }
  .wg-cap strong {
    color: var(--ink-1);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 650;
  }
  .wg-cap-name {
    color: var(--ink-2);
    font-weight: 600;
  }
  /* Three accounts side by side only just fit: closer together, with smaller words under the bars. */
  .wg-tight .wg-cols {
    margin-inline: -6px;
  }
  .wg-tight .wg-cap {
    font-size: calc(9.5px * var(--fs, 1));
  }
  .wg-tight .wg-cap strong {
    font-size: calc(10.5px * var(--fs, 1));
  }
  .wg-stripe {
    display: block;
    align-self: center;
    width: 10px;
    height: 3px;
    margin-top: 4px;
    border-radius: 1px;
    background: var(--c);
  }

  /* The week's bar. */
  .wg-bar {
    position: relative;
    display: block;
    flex: none;
    border-radius: 3px;
    background: color-mix(in oklab, var(--s) 13%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--s) 45%, transparent);
  }
  .wg-s-unknown .wg-bar:not(.wg-win),
  .wg-bar.wg-unknown {
    background: repeating-linear-gradient(135deg, color-mix(in oklab, var(--ink-3) 40%, transparent) 0 3px, transparent 3px 6px);
    box-shadow: none;
  }
  .wg-bar > span {
    position: absolute;
    left: 0;
    right: 0;
    transition:
      height var(--dur-data, 600ms) var(--ease),
      bottom var(--dur-data, 600ms) var(--ease);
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

  /* The 5-hour bar: the usage blue on its track, red past autopilot's budget, the budget a notch. */
  .wg-bar.wg-win {
    background: var(--usage-track);
    box-shadow: none;
  }
  .wg-win-fill {
    bottom: 0;
    border-radius: 3px;
    background: var(--usage);
  }
  .wg-win-over .wg-win-fill {
    background: var(--critical-ink);
  }
  .wg-bar > .wg-win-budget {
    left: -2px;
    right: -2px;
    height: 2px;
    margin-bottom: -1px;
    border-radius: 1px;
    background: var(--ink-3);
  }

  .wg-week {
    padding-top: 8px;
    color: var(--ink-2);
    font-size: 10px;
    line-height: 12px;
    white-space: nowrap;
    text-align: center;
  }
  .wg-m-hover .wg-week {
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
  }

  /* The details: under each account's bars, the week day by day, where it is heading, and pacing. */
  .wg-more {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    margin: 10px 4px 0;
    padding-top: 10px;
    border-top: 1px solid var(--line-subtle);
  }
  .wg-eyebrow {
    font-size: calc(9.5px * var(--fs, 1));
    line-height: calc(12px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .wg-days {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 64px;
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
    flex: 1;
    font-size: 9px;
    line-height: 10px;
    color: var(--ink-3);
  }
  .wg-day-labels .wg-today {
    color: var(--ink-1);
    font-weight: 700;
  }
  .wg-at-reset {
    color: var(--ink-2);
    font-size: calc(11.5px * var(--fs, 1));
  }
  .wg-at-reset b {
    color: var(--ink-1);
    font-weight: 650;
  }
  .wg-note {
    margin: 0;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    color: var(--s);
  }
  .wg-s-good .wg-note,
  .wg-s-unknown .wg-note {
    color: var(--ink-2);
  }
  .wg-pacing {
    margin: 0;
    font-size: calc(10.5px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    color: var(--ink-3);
  }

  /* The details button: the widget's whole width, at the end it opens towards. */
  .wg-details {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 100%;
    height: 42px;
    padding: 0 12px;
    border: 0;
    background: none;
    color: var(--ink-1);
    font: inherit;
    font-size: calc(12px * var(--fs, 1));
    font-weight: 650;
    cursor: pointer;
  }
  .wg-details-back {
    position: absolute;
    inset: 0;
    border-top: 1px solid var(--line);
    background: var(--surface-2);
    transition: background-color var(--dur-2, 160ms);
  }
  .wg-up .wg-details-back {
    border-top: 0;
    border-bottom: 1px solid var(--line);
  }
  .wg-details:hover .wg-details-back {
    background: var(--hover);
  }
  .wg-details-text {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .wg-details svg {
    flex: none;
  }

  .wg-meta {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 12px;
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

  /* Autopilot at work: a blue pip in the corner, breathing; paused, an amber one. */
  .wg-pip {
    position: absolute;
    top: 5px;
    z-index: 2;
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
  }
  /* A ring that fades in and out around it: opacity alone, which costs nothing to keep going all day. */
  .wg-pip-work::after {
    content: '';
    position: absolute;
    inset: -5px;
    border-radius: 50%;
    background: color-mix(in oklab, var(--usage) 28%, transparent);
    opacity: 0;
    animation: wg-breathe 2.4s var(--ease-in-out, ease-in-out) infinite;
  }
  .wg-pip-paused {
    background: var(--warning);
  }
  @keyframes wg-breathe {
    50% {
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .wg-pip-work::after {
      animation: none;
    }
  }
</style>
