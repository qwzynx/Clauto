// The desktop widget's motion curves. Its outline is a CSS box now (see routes/Widget.svelte); these ease
// the tweens it still runs by hand: coming loose from the edge and flowing back into it.

/** Springy ease-out: passes 1 by a few percent and settles. */
export function easeOutBack(x: number, overshoot = 1.25): number {
  const c3 = overshoot + 1;
  return 1 + c3 * (x - 1) ** 3 + overshoot * (x - 1) ** 2;
}
export const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
export const easeOut = (x: number) => 1 - (1 - x) ** 3;
