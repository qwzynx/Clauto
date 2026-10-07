import type { Limits, Provider, Settings } from './types.ts';

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** Each day's share (%) of the weekly cap when it's spread evenly; adds up to 100. */
export const EVEN_WEEK = [14, 14, 14, 14, 14, 15, 15];

/** The fields of Limits, for copying one set to another. */
export const LIMIT_KEYS = ['windowBudgetPct', 'weeklyCapPct', 'weeklyRamp', 'weeklyDays'] as const satisfies readonly (keyof Limits)[];

/** The limits autopilot keeps to on a provider's account: Codex's own with perProviderLimits on, else the shared ones. */
export function limitsFor(s: Pick<Settings, keyof Limits | 'perProviderLimits' | 'codexLimits'>, provider: Provider): Limits {
  const from = provider === 'codex' && s.perProviderLimits ? s.codexLimits : s;
  return { windowBudgetPct: from.windowBudgetPct, weeklyCapPct: from.weeklyCapPct, weeklyRamp: from.weeklyRamp, weeklyDays: from.weeklyDays };
}

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** 0 on Monday .. 6 on Sunday, in local time. */
export const weekdayIndex = (at: Date) => (at.getDay() + 6) % 7;

/**
 * Which day of the plan it is, 0..6. The weekly limit resets at one fixed moment (say Thursday 09:00),
 * so with that moment known the plan's days run from it, 24 hours at a time; without it they are the
 * calendar days of a week starting on Monday.
 */
export function planDay(at: Date, resetsAt?: number | null): number {
  if (resetsAt == null) return weekdayIndex(at);
  return Math.floor((((at.getTime() - resetsAt) % WEEK_MS) + WEEK_MS) % WEEK_MS / DAY_MS);
}

/** The weekday (0 = Monday) a plan day is named after: the plan day counted from the reset's weekday. */
export const planWeekday = (at: Date, resetsAt?: number | null) => ((resetsAt == null ? 0 : weekdayIndex(new Date(resetsAt))) + planDay(at, resetsAt)) % 7;

export const planDayName = (at: Date, resetsAt?: number | null) => WEEKDAYS[planWeekday(at, resetsAt)];

/** When the next plan day starts (ms): 24 hours on from the reset time, else the next local midnight. */
export function nextPlanDay(at: Date, resetsAt?: number | null): number {
  if (resetsAt == null) {
    const d = new Date(at);
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }
  return at.getTime() - ((((at.getTime() - resetsAt) % DAY_MS) + DAY_MS) % DAY_MS) + DAY_MS;
}

/**
 * The weekly cap in force today. Planned by day, each day may spend its share of the cap
 * and whatever earlier days left unused, so the limit is the cap times the shares so far.
 * Shares are listed Monday first; with the weekly reset known, the plan's first day is the
 * reset's weekday, so the shares are rotated to start there.
 */
export function weekCapToday(s: Pick<Limits, 'weeklyCapPct' | 'weeklyRamp' | 'weeklyDays'>, at = new Date(), resetsAt?: number | null): number {
  if (!s.weeklyRamp) return s.weeklyCapPct;
  const first = resetsAt == null ? 0 : weekdayIndex(new Date(resetsAt));
  const days = [...s.weeklyDays.slice(first), ...s.weeklyDays.slice(0, first)];
  const sofar = days.slice(0, planDay(at, resetsAt) + 1).reduce((a, b) => a + b, 0);
  return Math.min(s.weeklyCapPct, Math.round((s.weeklyCapPct * sofar) / 100));
}
