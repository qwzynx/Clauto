import type { Settings } from './types.ts';

/** 1 on Monday .. 7 on Sunday, in local time. */
const dayOfWeek = (at: Date) => ((at.getDay() + 6) % 7) + 1;

/** The weekly cap in force today: with the ramp on, Monday allows 1/7 of it, Tuesday 2/7, … Sunday all of it. */
export function weekCapToday(s: Pick<Settings, 'weeklyCapPct' | 'weeklyRamp'>, at = new Date()): number {
  if (!s.weeklyRamp) return s.weeklyCapPct;
  return Math.max(1, Math.round((s.weeklyCapPct * dayOfWeek(at)) / 7));
}
