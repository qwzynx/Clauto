// When a pointer over the folded desktop widget means it. One that only passes over it (on its way somewhere, or a
// cursor flashing at the screen's edge while turning fast in a full-screen game) must not open it or take a click;
// one that comes to the widget should find it open right away. So it is told by its speed, not by a long wait.
//
// It must also be there. On a Wayland desktop the widget is an X11 window, and X only knows where the pointer was last
// over one of its windows: a widget that appears or takes a new shape at that spot is told the pointer entered it,
// while it is really somewhere else, and is never told that it left. It would open by itself and stay open. So a first
// event alone doesn't count: either the window says that the cursor did move there (sure), or it moves on from there.

/** Over the widget at least this long. */
export const REST_MS = 80;
/** Slow enough by then: no more than SLOW_PX in the last SLOW_MS. */
export const SLOW_MS = 50;
export const SLOW_PX = 24;
/** Over it this long, it counts however fast it still moves. */
export const SURE_MS = 220;
/** Still fast: looked at again this soon. */
const AGAIN_MS = 20;

export class Rest {
  private since = 0;
  private there = false;
  private path: { x: number; y: number; t: number }[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private rested: () => void;
  private now: () => number;

  constructor(rested: () => void, now: () => number = () => performance.now()) {
    this.rested = rested;
    this.now = now;
  }

  /** The pointer is here, over the widget (x and y on the screen). Returns whether it was not over it before. */
  over(x: number, y: number): boolean {
    const t = this.now();
    const last = this.path.at(-1);
    if (!last) {
      this.since = t;
      this.there = false;
    } else if (last.x !== x || last.y !== y) this.sure();
    // One from before the span is kept, so how far it came within the span can be told.
    while (this.path.length > 1 && t - this.path[1].t > SLOW_MS) this.path.shift();
    this.path.push({ x, y, t });
    return !last;
  }

  /** It did come here, as far as it is still over the widget. */
  sure() {
    if (this.there || !this.path.length) return;
    this.there = true;
    this.timer = setTimeout(this.look, Math.max(0, this.since + REST_MS - this.now()));
  }

  /** It is over the widget, and did come here. */
  get here(): boolean {
    return this.there && this.path.length > 0;
  }

  /** It left, or was pressed: the wait is over. */
  cancel() {
    clearTimeout(this.timer);
    this.path = [];
  }

  /** How far it moved within the last SLOW_MS. */
  private moved(t: number): number {
    let px = 0;
    for (let i = 1; i < this.path.length; i++) {
      const a = this.path[i - 1];
      const b = this.path[i];
      if (t - b.t <= SLOW_MS) px += Math.hypot(b.x - a.x, b.y - a.y);
    }
    return px;
  }

  private look = () => {
    const t = this.now();
    if (t - this.since < SURE_MS && this.moved(t) > SLOW_PX) {
      this.timer = setTimeout(this.look, AGAIN_MS);
      return;
    }
    this.cancel();
    this.rested();
  };
}
