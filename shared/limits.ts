import type { Limits, Provider, Settings } from './types.ts';

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/**
 * Whole numbers that add up to exactly `total` (rounded), in proportion to `weights` (largest remainder, a tie going
 * to the later day, so an even week puts its extra on the weekend). A zero weight gets nothing; with no weight at
 * all, `total` is spread evenly.
 */
export function apportion(weights: readonly number[], rawTotal: number): number[] {
  const total = Math.max(0, Math.round(rawTotal));
  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0);
  const w = sum > 0 ? weights.map((x) => Math.max(0, x)) : weights.map(() => 1);
  const exact = w.map((x) => (x * total) / (sum > 0 ? sum : w.length));
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, r: x - Math.floor(x) })).filter(({ i }) => w[i] > 0).sort((a, b) => b.r - a.r || b.i - a.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i]++;
    left--;
  }
  return out;
}

/** A weekly cap (% of the week) spread over the seven days as evenly as whole percentages go. */
export const evenWeek = (cap: number): number[] => apportion([1, 1, 1, 1, 1, 1, 1], cap);

/**
 * The days of a plan as they must be: whole percentages of the week that add up to the weekly cap, in the
 * proportions `days` has, so a cap that moves takes the days with it.
 */
export const planDays = (days: readonly number[], cap: number): number[] => (days.length === 7 ? apportion(days, cap) : evenWeek(cap));

/**
 * Day `i` may use `pct` (% of the week) and the other days split the rest of the weekly cap `cap` in the proportions
 * they have in `from`, so the days still add up to the cap. Other days that have nothing between them split it evenly.
 */
export function setDayShare(from: readonly number[], i: number, pct: number, cap: number): number[] {
  const total = Math.max(0, Math.round(cap));
  const v = Math.max(0, Math.min(total, Math.round(pct)));
  const rest = from.map((d, j) => (j === i ? 0 : d));
  const out = apportion(rest.some((d) => d > 0) ? rest : from.map((_, j) => (j === i ? 0 : 1)), total - v);
  out[i] = v;
  return out;
}

/** The fields of Limits, for copying one set to another. */
export const LIMIT_KEYS = ['windowBudgetPct', 'weeklyCapPct', 'weeklyRamp', 'weeklyDays'] as const satisfies readonly (keyof Limits)[];

/** The limits autopilot keeps to on a provider's account: its own with perProviderLimits on, else the shared ones. */
export function limitsFor(
  s: Pick<Settings, keyof Limits | 'perProviderLimits' | 'codexLimits'> & Partial<Pick<Settings, 'antigravityLimits' | 'simpleMode'>>,
  provider: Provider,
): Limits {
  // The limits are autopilot's own budget. Simple mode has no autopilot, so usage is measured against the whole account.
  if (s.simpleMode) return { windowBudgetPct: 100, weeklyCapPct: 100, weeklyRamp: false, weeklyDays: s.weeklyDays };
  const from =
    !s.perProviderLimits
      ? s
      : provider === 'codex'
        ? s.codexLimits
        : provider === 'antigravity'
          ? (s.antigravityLimits ?? s)
          : s;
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
 * The weekly cap in force today. Planned by day, each day may use its part of the week and
 * whatever earlier days left unused, so the limit is the days so far added up. The days add up
 * to the cap (see planDays); days that don't count as their proportions of it.
 * Days are listed Monday first; with the weekly reset known, the plan's first day is the
 * reset's weekday, so the days are rotated to start there.
 */
export function weekCapToday(s: Pick<Limits, 'weeklyCapPct' | 'weeklyRamp' | 'weeklyDays'>, at = new Date(), resetsAt?: number | null): number {
  if (!s.weeklyRamp) return s.weeklyCapPct;
  const total = s.weeklyDays.reduce((a, b) => a + b, 0);
  if (total <= 0) return s.weeklyCapPct;
  const first = resetsAt == null ? 0 : weekdayIndex(new Date(resetsAt));
  const days = [...s.weeklyDays.slice(first), ...s.weeklyDays.slice(0, first)];
  const sofar = days.slice(0, planDay(at, resetsAt) + 1).reduce((a, b) => a + b, 0);
  return Math.min(s.weeklyCapPct, Math.round((s.weeklyCapPct * sofar) / total));
}
