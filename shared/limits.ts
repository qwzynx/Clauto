import type { Settings } from './types.ts';

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** Each day's share (%) of the weekly cap when it's spread evenly; adds up to 100. */
export const EVEN_WEEK = [14, 14, 14, 14, 14, 15, 15];

/** 0 on Monday .. 6 on Sunday, in local time. */
export const weekdayIndex = (at: Date) => (at.getDay() + 6) % 7;

/**
 * The weekly cap in force today. Planned by day, each day may spend its share of the cap
 * and whatever earlier days left unused, so the limit is the cap times the shares so far.
 */
export function weekCapToday(s: Pick<Settings, 'weeklyCapPct' | 'weeklyRamp' | 'weeklyDays'>, at = new Date()): number {
  if (!s.weeklyRamp) return s.weeklyCapPct;
  const sofar = s.weeklyDays.slice(0, weekdayIndex(at) + 1).reduce((a, b) => a + b, 0);
  return Math.min(s.weeklyCapPct, Math.round((s.weeklyCapPct * sofar) / 100));
}
