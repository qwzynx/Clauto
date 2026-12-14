// The folded desktop widget is on the screen all day, always in the same spot: what wears an OLED panel unevenly.
// So it wanders, a pixel at a time, up and down along its edge and a few pixels in and out from it. Nobody sees a
// pixel a minute, and over the hours no hard edge of it stays on the same row or column.

/** A pixel this often. */
export const ORBIT_MS = 60_000;
/** How far from its place along the edge, either way: for everyone, and to spare an OLED screen (Settings). */
export const REACH = 6;
export const REACH_OLED = 18;
/** How far in from the edge. */
export const REACH_IN = 3;

/** 0, 1 … n, n - 1 … 0, 1 … */
const swing = (step: number, n: number) => {
  const at = step % (2 * n);
  return at <= n ? at : 2 * n - at;
};

/** Where it is after so many steps: `y` along the edge (-reach to reach, from 0), `x` in from it (0 to REACH_IN). */
export function orbit(step: number, reach: number): { x: number; y: number } {
  // Inwards once for every sweep along the edge, so the two never repeat together soon.
  return { x: swing(Math.floor(step / (2 * reach + 1)), REACH_IN), y: swing(step + reach, 2 * reach) - reach };
}
