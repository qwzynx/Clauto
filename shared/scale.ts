import type { Effort, Rung, RungRange } from './types.ts';

const HAIKU = /haiku/i;

/**
 * Every model on a ladder at every effort, weakest first: the models in the order the ladder (cheapest
 * first) first lists them, each from its lowest effort to its highest. Haiku has no effort setting, so it
 * only has the steps the ladder gives it. This is the line autopilot's range is set on.
 */
export function modelScale(ladder: Rung[], efforts: readonly Effort[]): Rung[] {
  const out: Rung[] = [];
  for (const model of [...new Set(ladder.map((r) => r.model))]) {
    const own = HAIKU.test(model) ? efforts.filter((e) => ladder.some((r) => r.model === model && r.effort === e)) : efforts;
    for (const effort of own) out.push({ model, effort });
  }
  return out;
}

/** Where a model and effort sit on the scale, -1 when they aren't on it. */
export const scaleIndex = (scale: Rung[], r: Rung) => scale.findIndex((s) => s.model === r.model && s.effort === r.effort);

/** The ends of a range on the scale: an end that isn't set, or names something no longer on the ladder, is the end of the scale. */
export function rangeBounds(scale: Rung[], range: RungRange | null | undefined): { lo: number; hi: number } {
  const lo = range?.min ? scaleIndex(scale, range.min) : -1;
  const hi = range?.max ? scaleIndex(scale, range.max) : -1;
  const out = { lo: lo < 0 ? 0 : lo, hi: hi < 0 ? scale.length - 1 : hi };
  return out.lo > out.hi ? { lo: out.hi, hi: out.lo } : out;
}
