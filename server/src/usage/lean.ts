import { EFFORTS, type AutopilotEffort, type Rung } from '../../../shared/types.ts';
import { EFFORT_MULT, weight } from './estimator.ts';
import { family } from './presets.ts';

/** What each autopilot effort may spend on a card, relative to what Auto picks for it (each effort step costs about 1.6×). */
export const LEAN: Record<AutopilotEffort, number> = { fastest: 0.15, fast: 0.3, auto: 1, thorough: 1.6, max: 2.5 };
/** A pick may go this far over its budget, so a near miss keeps the stronger option. */
const SLACK = 1.25;

/** What a run on this rung costs relative to the others (Haiku 4.5 has no effort setting). */
export function relCost(r: Rung): number {
  return weight(r.model) * (family(r.model) === 'haiku' ? 1 : EFFORT_MULT[EFFORTS.indexOf(r.effort)]);
}

/**
 * Autopilot's effort applied to what Auto picked for a card (`base`). The effort sets a budget
 * relative to that pick, and the pick becomes the strongest option within it, where a stronger
 * model beats more effort on a weaker one. So Fast keeps a card that needs Opus on Opus and turns
 * its effort down, and a card only moves to a cheaper model when its own can't fit the budget at
 * any effort. The options are the card's model at every effort plus the ladder's rungs, or only
 * the card's model when a pin or a tag chose it.
 */
export function lean(ladder: Rung[], base: Rung, effort: AutopilotEffort, keepModel: boolean): Rung {
  const f = LEAN[effort];
  if (f === 1) return base;
  // Models rank by where the ladder (cheapest first) first lists them; one it lacks sits by its price.
  const rank = (model: string) => {
    const i = ladder.findIndex((r) => r.model === model);
    if (i >= 0) return i;
    const above = ladder.findIndex((r) => weight(r.model) > weight(model));
    return (above < 0 ? ladder.length : above) - 0.5;
  };
  const cmp = (a: Rung, b: Rung) => rank(a.model) - rank(b.model) || EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort);
  const own = family(base.model) === 'haiku' ? [base] : EFFORTS.map((e) => ({ model: base.model, effort: e }));
  // Leaning down never picks anything stronger than the card's own pick, leaning up nothing weaker.
  const options = (keepModel ? own : [...own, ...ladder]).filter((r) => (f < 1 ? cmp(r, base) <= 0 : cmp(r, base) >= 0));
  const budget = relCost(base) * f * SLACK;
  const fits = options.filter((r) => relCost(r) <= budget);
  if (fits.length) return fits.reduce((a, b) => (cmp(b, a) > 0 ? b : a));
  // Nothing is that cheap: the cheapest there is.
  return options.reduce((a, b) => (relCost(b) < relCost(a) || (relCost(b) === relCost(a) && cmp(b, a) > 0) ? b : a));
}
