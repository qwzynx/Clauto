import type { UsageState } from './types.ts';

/** Every provider's short usage window is 5 hours (WINDOW_MS on the server). */
export const WINDOW_HOURS = 5;
/** Below this much time left the rate is read as if this much were left, so it never runs off to thousands of % an hour. */
const MIN_HOURS = 5 / 60;

export interface RateLeft {
  /** % of the window an hour that can still be used and land on the budget when the window resets. */
  perHour: number;
  /** What is left of the budget, in % of the window. */
  leftPct: number;
  hoursLeft: number;
  /** No window running: the budget starts over with the next prompt, over a whole window. */
  fresh: boolean;
}

/** What is left of the window budget, spread over the time until the window resets; null without a reading. */
export function windowRateLeft(usage: Pick<UsageState, 'window'>, budgetPct: number, now: number): RateLeft | null {
  const { usedPct, resetsAt } = usage.window;
  if (usedPct === null || !Number.isFinite(usedPct)) return null;
  const budget = Math.max(0, budgetPct);
  if (resetsAt === null || resetsAt <= now) return { perHour: budget / WINDOW_HOURS, leftPct: budget, hoursLeft: WINDOW_HOURS, fresh: true };
  const leftPct = Math.max(0, budget - usedPct);
  const hoursLeft = Math.max(MIN_HOURS, (resetsAt - now) / 3_600_000);
  return { perHour: leftPct / hoursLeft, leftPct, hoursLeft, fresh: false };
}
