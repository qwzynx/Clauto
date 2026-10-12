// The desktop widget's outline: one closed path that grows out of the side of the screen. Folded it is a
// circle, or a capsule when it is drawn longer, joined to the edge by two curved fillets; open it is a panel joined to the edge the same way.
// Both are the same seven cubic pieces, so one turns into the other by moving their points (morph).
// Drawn for the right side of the screen (the edge is x = w); the left side mirrors it.

export type Pt = [number, number];
/** One cubic Bézier piece: its two control points and where it ends. */
export type Seg = [Pt, Pt, Pt];
export interface Shape {
  start: Pt;
  /** Always seven: top fillet, five along the far side, bottom fillet. */
  segs: Seg[];
}

/** Control distance for a quarter circle drawn as one cubic, as a share of its radius. */
const QUARTER = 0.5523;
const rad = (d: number) => (d * Math.PI) / 180;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mixPt = (a: Pt, b: Pt, t: number): Pt => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const line = (a: Pt, b: Pt): Seg => [mixPt(a, b, 1 / 3), mixPt(a, b, 2 / 3), b];

/** A point of the circle at `a` degrees, counter-clockwise from 3 o'clock (the screen's y points down). */
const on = (cx: number, cy: number, r: number, a: number): Pt => [cx + r * Math.cos(rad(a)), cy - r * Math.sin(rad(a))];

/** The circle's arc from `a` to `b` degrees (counter-clockwise, at most about 100° apart) as one cubic. */
function arc(cx: number, cy: number, r: number, a: number, b: number): Seg {
  const k = (4 / 3) * Math.tan(rad(b - a) / 4) * r;
  const p0 = on(cx, cy, r, a);
  const p3 = on(cx, cy, r, b);
  return [
    [p0[0] - k * Math.sin(rad(a)), p0[1] - k * Math.cos(rad(a))],
    [p3[0] + k * Math.sin(rad(b)), p3[1] + k * Math.cos(rad(b))],
    p3,
  ];
}

/** Where the fillets meet the circle, and how far the far side's five pieces reach between them. */
const TOP = 100;
const BOTTOM = 260;

export interface BlobOpts {
  /** The edge (the window's width). */
  w: number;
  cy: number;
  /** How far the circle's centre is from the edge. */
  dist: number;
  r: number;
  /** 1 joined to the edge, 0 a loose circle (while it is dragged away). */
  attach: number;
  /** How far along the edge the fillets spread beyond the circle. */
  spread?: number;
  /** How much longer than a circle it is drawn downwards, as a capsule. */
  ext?: number;
}

/** The folded widget: a circle (or a capsule) grown out of the edge. */
export function blob({ w, cy, dist, r, attach, spread = 30, ext = 0 }: BlobOpts): Shape {
  const cx = w - dist;
  // The far side: the upper half-circle, straight down by `ext`, the lower half-circle.
  const low = cy + ext;
  const side: Seg[] = [
    arc(cx, cy, r, TOP, 140),
    arc(cx, cy, r, 140, 180),
    line(on(cx, cy, r, 180), on(cx, low, r, 180)),
    arc(cx, low, r, 180, 220),
    arc(cx, low, r, 220, BOTTOM),
  ];
  const T = on(cx, cy, r, TOP);
  const B = on(cx, low, r, BOTTOM);
  // Joined: fillets that leave the edge along it and meet the circle along its curve.
  const f = r + spread;
  const pull = spread * 0.85;
  const bend = Math.min(dist, r) * 0.9;
  const joinedStart: Pt = [w, cy - f];
  const joinedTop: Seg = [[w, cy - f + pull], [T[0] + bend * Math.sin(rad(TOP)), T[1] + bend * Math.cos(rad(TOP))], T];
  const joinedBottom: Seg = [[B[0] - bend * Math.sin(rad(BOTTOM)), B[1] - bend * Math.cos(rad(BOTTOM))], [w, low + f - pull], [w, low + f]];
  // Loose: the rest of the circle, so nothing reaches the edge.
  const looseStart = on(cx, cy, r, 0);
  const looseTop = arc(cx, cy, r, 0, TOP);
  const looseBottom = arc(cx, low, r, BOTTOM, 360);
  const t = Math.max(0, Math.min(1, attach));
  return {
    start: mixPt(looseStart, joinedStart, t),
    segs: [mixSeg(looseTop, joinedTop, t), ...side, mixSeg(looseBottom, joinedBottom, t)],
  };
}

export interface PanelOpts {
  w: number;
  top: number;
  bottom: number;
  width: number;
  /** Rounding of the two corners away from the edge. */
  corner?: number;
  /** Size of the fillets where it meets the edge. */
  fillet?: number;
}

/** The open widget: a panel grown out of the edge, its far corners rounded and the near ones curving into the edge. */
export function panel({ w, top, bottom, width, corner = 18, fillet = 20 }: PanelOpts): Shape {
  const x = w - width;
  const rc = Math.min(corner, (bottom - top) / 2);
  const k = QUARTER;
  return {
    start: [w, top - fillet],
    segs: [
      [[w, top - fillet + k * fillet], [w - fillet + k * fillet, top], [w - fillet, top]],
      line([w - fillet, top], [x + rc, top]),
      [[x + rc - k * rc, top], [x, top + rc - k * rc], [x, top + rc]],
      line([x, top + rc], [x, bottom - rc]),
      [[x, bottom - rc + k * rc], [x + rc - k * rc, bottom], [x + rc, bottom]],
      line([x + rc, bottom], [w - fillet, bottom]),
      [[w - fillet + k * fillet, bottom], [w, bottom + fillet - k * fillet], [w, bottom + fillet]],
    ],
  };
}

const mixSeg = (a: Seg, b: Seg, t: number): Seg => [mixPt(a[0], b[0], t), mixPt(a[1], b[1], t), mixPt(a[2], b[2], t)];

/** Partway from one shape to the other (t may overshoot 1 a little, for a spring). */
export function morph(a: Shape, b: Shape, t: number): Shape {
  return { start: mixPt(a.start, b.start, t), segs: a.segs.map((s, i) => mixSeg(s, b.segs[i], t)) };
}

const f = (n: number) => Math.round(n * 100) / 100;
const pts = (s: Seg) => s.map((p) => `${f(p[0])} ${f(p[1])}`).join(' ');

/** The filled outline, closed along the edge. */
export function fillPath(s: Shape): string {
  return `M${f(s.start[0])} ${f(s.start[1])}` + s.segs.map((g) => `C${pts(g)}`).join('') + 'Z';
}

/** The same outline without the stretch along the edge, for a hairline that stops where the screen does. */
export function rimPath(s: Shape): string {
  return `M${f(s.start[0])} ${f(s.start[1])}` + s.segs.map((g) => `C${pts(g)}`).join('');
}

/** Springy ease-out: passes 1 by a few percent and settles. */
export function easeOutBack(x: number, overshoot = 1.25): number {
  const c3 = overshoot + 1;
  return 1 + c3 * (x - 1) ** 3 + overshoot * (x - 1) ** 2;
}
export const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
export const easeOut = (x: number) => 1 - (1 - x) ** 3;
