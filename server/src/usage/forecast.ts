import type { Db } from '../db.ts';
import type { Forecast, Provider, Settings, UsageState } from '../../../shared/types.ts';
import { pace, recentWeekRate, weekCourse } from './budget.ts';
import { providerSettings } from '../providers.ts';

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
/** The window's pace is read from the last 90 minutes: at least 3 readings spread over 15 minutes or more. */
const LOOKBACK_MS = 90 * MIN_MS;
const MIN_POINTS = 3;
const MIN_SPAN_MS = 15 * MIN_MS;

/** Least-squares slope of y over t, per ms; null for fewer than 2 distinct times. */
function slope(points: { t: number; y: number }[]): number | null {
  const n = points.length;
  const mt = points.reduce((s, p) => s + p.t, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  const den = points.reduce((s, p) => s + (p.t - mt) ** 2, 0);
  return den > 0 ? points.reduce((s, p) => s + (p.t - mt) * (p.y - my), 0) / den : null;
}

/**
 * Where a provider's usage is heading, from the readings Clauto stored. The window's pace is the slope
 * of its last 90 minutes of readings, and says when the budget (and the limit) would be reached if that
 * held, as long as that comes before the window resets. The week's pace is the same mix of its average
 * and last three days that pacing uses, projected to the weekly reset. Budgets and caps are the provider's own.
 */
export function forecast(db: Db, provider: Provider, state: UsageState, settings: Settings, now: number): Forecast {
  const s = providerSettings(settings, provider);
  const resets = state.window.resetsAt;
  const used = state.window.usedPct;
  let ratePerHour: number | null = null;
  let budgetAt: number | null = null;
  let limitAt: number | null = null;
  if (resets !== null && used !== null) {
    const rows = db.sql
      .prepare('SELECT ts, window_pct, window_resets FROM usage_snapshots WHERE provider = ? AND ts >= ? AND ts <= ? AND window_pct IS NOT NULL ORDER BY ts')
      .all(provider, now - LOOKBACK_MS, now) as { ts: number; window_pct: number; window_resets: number | null }[];
    const same = rows.filter((r) => r.window_resets !== null && Math.abs(r.window_resets - resets) < 10 * MIN_MS);
    if (same.length >= MIN_POINTS && same[same.length - 1].ts - same[0].ts >= MIN_SPAN_MS) {
      const perMs = slope(same.map((r) => ({ t: r.ts, y: r.window_pct })));
      if (perMs !== null) {
        ratePerHour = Math.max(0, perMs) * 3_600_000;
        const reach = (target: number) => {
          const at = perMs > 0 && used < target ? now + (target - used) / perMs : null;
          return at !== null && at < resets ? Math.round(at) : null;
        };
        budgetAt = reach(s.windowBudgetPct);
        limitAt = reach(100);
      }
    }
  }

  const recent = recentWeekRate(db, provider, state.week.resetsAt, now);
  const course = weekCourse(state, s.weeklyCapPct, recent, now);
  const weekUsed = state.week.usedPct;
  let weekState: Forecast['week']['state'] = 'unknown';
  let capAt: number | null = null;
  if (course) {
    weekState = course.slack >= Math.max(15, 0.25 * s.weeklyCapPct) ? 'under' : course.slack <= -10 ? 'ahead' : 'on-track';
    if (weekUsed !== null && weekUsed < s.weeklyCapPct && course.burn > 0 && course.projected > s.weeklyCapPct) {
      capAt = Math.round(now + ((s.weeklyCapPct - weekUsed) / course.burn) * DAY_MS);
    }
  }
  const lean = pace(state, s, recent, now);
  return {
    provider,
    window: { ratePerHour, budgetAt, limitAt },
    week: { ratePerDay: course?.burn ?? null, projectedPct: course?.projected ?? null, capAt, state: weekState, daysLeft: course?.daysLeft ?? null },
    pace: lean ?? { step: 0, why: '' },
  };
}
