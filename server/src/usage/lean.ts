import { modelScale, rangeBounds, scaleIndex } from '../../../shared/scale.ts';
import { EFFORTS, type AutopilotEffort, type Effort, type Rung, type RungRange } from '../../../shared/types.ts';
import { EFFORT_MULT, weight } from './estimator.ts';
import { family } from './presets.ts';

/** What each autopilot effort may spend on a card, relative to what Auto picks for it (each effort step costs about 1.6×). */
export const LEAN: Record<AutopilotEffort, number> = { fastest: 0.15, fast: 0.3, auto: 1, thorough: 1.6, max: 2.5 };
/** A pick may go this far over its budget, so a near miss keeps the stronger option. */
const SLACK = 1.25;
/** How far above what Auto picked a retry may climb under each effort: Fast and Fastest never past Auto's own pick. */
export const CEIL: Record<AutopilotEffort, number> = { fastest: 1, fast: 1, auto: 1.6, thorough: 2.5, max: 4 };
/** Pacing leans the budget one effort step: up when the week would leave the cap unused, down when it is heading past it. */
const PACE_STEP = 1.6;

/** What a run on this rung costs relative to the others (Haiku 4.5 has no effort setting). */
export function relCost(r: Rung): number {
  return weight(r.model) * (family(r.model) === 'haiku' ? 1 : EFFORT_MULT[EFFORTS.indexOf(r.effort)]);
}

/** The most a task may escalate to: what Auto picked, times how much the effort setting allows. Stored with the task, so a restart escalates the same way. */
export const escalationCap = (autoBase: Rung, stop: AutopilotEffort) => relCost(autoBase) * CEIL[stop] * SLACK;

/**
 * Autopilot's effort applied to what Auto picked for a card (`base`). The effort sets a budget
 * relative to that pick, and the pick becomes the strongest option within it, where a stronger
 * model beats more effort on a weaker one. So Fast keeps a card that needs Opus on Opus and turns
 * its effort down, and a card only moves to a cheaper model when its own can't fit the budget at
 * any effort. The options are the card's model at every effort plus the ladder's rungs, or only
 * the card's model when a pin or a tag chose it. `pace` (-1, 0, 1) leans the budget one effort
 * step down or up within the range the settings span, so Auto leaning up is Thorough and Fastest
 * leaning down stays Fastest. `efforts` are the ones the provider has (Codex has no "max").
 */
export function lean(ladder: Rung[], base: Rung, effort: AutopilotEffort, keepModel: boolean, pace = 0, efforts: readonly Effort[] = EFFORTS): Rung {
  const f = Math.min(LEAN.max, Math.max(LEAN.fastest, LEAN[effort] * PACE_STEP ** pace));
  if (Math.abs(f - 1) < 1e-9) return base;
  // Models rank by where the ladder (cheapest first) first lists them; one it lacks sits by its price.
  const rank = (model: string) => {
    const i = ladder.findIndex((r) => r.model === model);
    if (i >= 0) return i;
    const above = ladder.findIndex((r) => weight(r.model) > weight(model));
    return (above < 0 ? ladder.length : above) - 0.5;
  };
  const cmp = (a: Rung, b: Rung) => rank(a.model) - rank(b.model) || EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort);
  const own = family(base.model) === 'haiku' ? [base] : efforts.map((e) => ({ model: base.model, effort: e }));
  // Leaning down never picks anything stronger than the card's own pick, leaning up nothing weaker.
  const options = (keepModel ? own : [...own, ...ladder]).filter((r) => (f < 1 ? cmp(r, base) <= 0 : cmp(r, base) >= 0));
  const budget = relCost(base) * f * SLACK;
  const fits = options.filter((r) => relCost(r) <= budget);
  if (fits.length) return fits.reduce((a, b) => (cmp(b, a) > 0 ? b : a));
  // Nothing is that cheap: the cheapest there is.
  return options.reduce((a, b) => (relCost(b) < relCost(a) || (relCost(b) === relCost(a) && cmp(b, a) > 0) ? b : a));
}

/**
 * The next option up from `cur` for a retry: the cheapest one costing more than it, and no more than
 * `cap`. A pin or a tag without an effort (`keepModel`) only gets more effort, never another model;
 * Haiku has no effort to raise, so it only moves on when the model may change. `allow` keeps it inside
 * autopilot's range (see clampToRange). `cur` itself when nothing fits.
 */
export function stepUp(ladder: Rung[], cur: Rung, cap: number, keepModel: boolean, efforts: readonly Effort[] = EFFORTS, allow: (r: Rung) => boolean = () => true): Rung {
  const own = family(cur.model) === 'haiku' ? [cur] : efforts.map((e) => ({ model: cur.model, effort: e }));
  const here = relCost(cur);
  const up = (keepModel ? own : [...own, ...ladder]).filter((r) => relCost(r) > here * 1.0001 && relCost(r) <= cap && allow(r));
  return up.length ? up.reduce((a, b) => (relCost(b) < relCost(a) ? b : a)) : cur;
}

/**
 * Autopilot's range on a ladder: `allow` says whether a model and effort lie inside it, `clamp` moves
 * one outside it to the nearest end. Something not on the ladder's scale (only a tag or a pin names
 * one) is left alone. `open` when the range spans the whole scale.
 */
export function rangeOf(ladder: Rung[], range: RungRange | null | undefined, efforts: readonly Effort[] = EFFORTS) {
  const scale = modelScale(ladder, efforts);
  const { lo, hi } = rangeBounds(scale, range);
  const at = (r: Rung) => scaleIndex(scale, r);
  return {
    open: lo === 0 && hi === scale.length - 1,
    min: scale[lo],
    max: scale[hi],
    allow: (r: Rung) => {
      const i = at(r);
      return i < 0 || (i >= lo && i <= hi);
    },
    clamp: (r: Rung): Rung => {
      const i = at(r);
      return i < 0 ? r : i < lo ? scale[lo] : i > hi ? scale[hi] : r;
    },
  };
}
