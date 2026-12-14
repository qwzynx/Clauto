// How the desktop widget grows from one step into the next. Each step is laid out once, at its final size; what is
// seen then moves there from where it was: the box from its old size, and the parts both steps have (data-k) from
// their old place and size. Parts only the new step has fade in, and what only the old one had fades out on a copy
// of it. Nothing inside the box is laid out again while it moves, so it stays smooth on a slow or busy computer, and
// a step asked for halfway through another goes on from what is on the screen.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Shot {
  box: Rect;
  parts: Map<string, { at: DOMRect; opacity: string }>;
  ghost: HTMLElement;
}

/** The smallest rectangle around both. */
export function around(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

const rectOf = (el: HTMLElement): Rect => {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
};
const partsOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[data-k]')];

const GROW = 'cubic-bezier(0.2, 0.9, 0.3, 1)';
const SHRINK = 'cubic-bezier(0.3, 0.1, 0.2, 1)';
const FADE_OUT_MS = 90;

export class Morph {
  private box: HTMLElement;
  private shot: Shot | null = null;
  private ghost: HTMLElement | null = null;
  private running: Animation[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private after: (() => void) | null = null;

  /** `box`: the widget's outline, whose first element child is what it holds. */
  constructor(box: HTMLElement) {
    this.box = box;
  }

  private get inner() {
    return this.box.querySelector<HTMLElement>(':scope > .wg-in')!;
  }

  get moving() {
    return this.after !== null;
  }

  /** Before the page changes: remember what is on the screen, halfway through another step or not. */
  before() {
    const inner = this.inner;
    const ghost = inner.cloneNode(true) as HTMLElement;
    const copies = partsOf(ghost);
    const parts = new Map<string, { at: DOMRect; opacity: string }>();
    partsOf(inner).forEach((el, i) => {
      const opacity = this.moving ? getComputedStyle(el).opacity : '1';
      parts.set(el.dataset.k!, { at: el.getBoundingClientRect(), opacity });
      if (opacity !== '1') copies[i].style.opacity = opacity;
    });
    const r = inner.getBoundingClientRect();
    ghost.style.height = `${r.height}px`;
    this.shot = { box: rectOf(this.box), parts, ghost };
  }

  /**
   * After it changed: move there in `ms` (0: at once). `start` gets where the box is to rest and everything it covers
   * on the way, and `done` is called once it has arrived, unless another step takes over first.
   */
  play(ms: number, start: (rest: Rect, covers: Rect) => void, done: () => void) {
    const shot = this.shot;
    this.shot = null;
    this.stop();
    const rest = rectOf(this.box);
    start(rest, shot ? around(shot.box, rest) : rest);
    if (!shot || !ms) return done();

    const now = partsOf(this.inner).map((el) => ({ el, k: el.dataset.k!, at: el.getBoundingClientRect() }));
    const stay = new Set(now.map((p) => p.k));
    const easing = rest.width * rest.height >= shot.box.width * shot.box.height ? GROW : SHRINK;
    const run = (el: Element, frames: Keyframe[], o: KeyframeAnimationOptions) => this.running.push(el.animate(frames, { fill: 'backwards', ...o }));

    this.box.classList.add('wg-moving');
    run(
      this.box,
      [
        { width: `${shot.box.width}px`, height: `${shot.box.height}px` },
        { width: `${rest.width}px`, height: `${rest.height}px` },
      ],
      { duration: ms, easing },
    );
    for (const { el, k, at } of now) {
      const old = shot.parts.get(k);
      if (!old || !old.at.width || !at.width) {
        run(el, [{ opacity: 0 }, { opacity: 1 }], { duration: ms * 0.6, delay: ms * 0.15, easing: 'ease-out' });
        continue;
      }
      const sy = old.at.height / at.height;
      // A bar is stretched into its new shape; words keep theirs.
      const sx = 'shape' in el.dataset ? old.at.width / at.width : sy;
      const dx = old.at.x + old.at.width / 2 - (at.x + at.width / 2);
      const dy = old.at.y + old.at.height / 2 - (at.y + at.height / 2);
      if (Math.abs(dx) + Math.abs(dy) > 0.5 || Math.abs(sx - 1) + Math.abs(sy - 1) > 0.01 || old.opacity !== '1')
        run(el, [{ transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: old.opacity }, { transform: 'none', opacity: 1 }], { duration: ms, easing });
    }

    // What the new step has too is already moving there: only the rest of the old one fades.
    const ghost = shot.ghost;
    for (const el of partsOf(ghost)) if (stay.has(el.dataset.k!)) el.style.visibility = 'hidden';
    ghost.classList.add('wg-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    this.box.append(ghost);
    this.ghost = ghost;
    run(ghost, [{ opacity: 1 }, { opacity: 0 }], { duration: Math.min(ms, FADE_OUT_MS), easing: 'linear', fill: 'both' });

    this.after = done;
    // A timer, not the animations' own end: with no frames drawn that never comes.
    this.timer = setTimeout(() => {
      this.stop();
      done();
    }, ms + 20);
  }

  /** Straight to where it was going. */
  stop() {
    clearTimeout(this.timer);
    this.after = null;
    for (const a of this.running) a.cancel();
    this.running = [];
    this.ghost?.remove();
    this.ghost = null;
    this.box.classList.remove('wg-moving');
  }
}
