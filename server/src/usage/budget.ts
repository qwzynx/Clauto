import type { Db } from '../db.ts';
import type { Estimate, Provider, ProviderMode, Settings, UsageState } from '../../../shared/types.ts';
import { weekCapToday } from '../../../shared/limits.ts';
import { antigravityUnits, codexUnits } from './limits.ts';
import { providerSettings } from '../providers.ts';

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

/** A task costs more than its first run: fixes after failing tests, errors, the reviewer. These are the guesses before there is history. */
const PRIOR_MULTIPLIER = 1.3;
const PRIOR_MULTIPLIER_PAIRED = 1.9;
/** How many tasks' worth of belief the prior carries, how far back to look, and how fast older tasks fade (half-life in tasks). */
const PRIOR_WEIGHT = 2;
const HISTORY = 60;
const HALF_LIFE = 20;

/**
 * How many times its first run a task costs in all, for `provider` on tasks run the way `workflow` says:
 * the decayed mean over the last finished tasks of everything the task's runs spent, over what its first
 * run spent (cost units for Claude, token units for Codex and Antigravity), pulled toward a prior while there is little
 * history, and never below 1 or above 3.
 */
export function taskMultiplier(db: Db, provider: Provider, workflow: ProviderMode): number {
  const rows = db.sql
    .prepare(
      `SELECT task_id, cost_units, tokens FROM runs
       WHERE provider = ? AND kind = 'task' AND status != 'running'
         AND task_id IN (SELECT id FROM tasks WHERE state IN ('testing', 'done', 'merged') AND workflow = ? ORDER BY id DESC LIMIT ${HISTORY})
       ORDER BY task_id DESC, id`,
    )
    .all(provider, workflow) as { task_id: number; cost_units: number | null; tokens: string | null }[];
  const perTask = new Map<number, number[]>();
  for (const r of rows) {
    let units = r.cost_units ?? 0;
    if (provider === 'codex' || provider === 'antigravity') {
      try {
        units = r.tokens ? (provider === 'codex' ? codexUnits(JSON.parse(r.tokens)) : antigravityUnits(JSON.parse(r.tokens))) : 0;
      } catch {
        units = 0;
      }
    }
    if (units > 0) perTask.set(r.task_id, [...(perTask.get(r.task_id) ?? []), units]);
  }
  let sum = 0;
  let weight = 0;
  let i = 0;
  // Newest first: the map keeps the query's order.
  for (const runs of perTask.values()) {
    const w = 0.5 ** (i++ / HALF_LIFE);
    sum += w * (runs.reduce((a, b) => a + b, 0) / runs[0]);
    weight += w;
  }
  const prior = workflow === 'both' ? PRIOR_MULTIPLIER_PAIRED : PRIOR_MULTIPLIER;
  return Math.min(3, Math.max(1, (prior * PRIOR_WEIGHT + sum) / (PRIOR_WEIGHT + weight)));
}

/**
 * What a whole task may need of the 5-hour window, in %: its first run's p75 once the estimate is
 * calibrated on enough of the user's runs, else its p90 (the top of the range), plus what the further
 * runs a task tends to need (the multiplier) add at the middle estimate. 0 when nothing is known.
 */
export function windowNeed(est: Estimate, multiplier: number): number {
  const w = est.window;
  if (!w || !(w.mid > 0) || !(w.hi > 0)) return 0;
  const calibrated = est.basis === 'model' && est.samples >= 12 && est.calibrated;
  const sigma = Math.log(w.hi / w.mid) / 1.2816;
  const first = w.mid * Math.exp((calibrated ? 0.674 : 1.2816) * sigma);
  return first + (multiplier - 1) * w.mid;
}

/** The week's use per day over the last 72 hours, from the readings taken within this week; null without enough of them. */
export function recentWeekRate(db: Db, provider: Provider, resetsAt: number | null, now: number): number | null {
  const rows = db.sql
    .prepare('SELECT ts, week_pct, week_resets FROM usage_snapshots WHERE provider = ? AND ts >= ? AND ts <= ? AND week_pct IS NOT NULL ORDER BY ts')
    .all(provider, now - 3 * DAY_MS, now) as { ts: number; week_pct: number; week_resets: number | null }[];
  // A reading from before the reset belongs to the last week, where the percentage was higher.
  const week = resetsAt === null ? rows : rows.filter((r) => r.week_resets !== null && Math.abs(r.week_resets - resetsAt) < 10 * MIN_MS);
  if (week.length < 2) return null;
  const days = (week[week.length - 1].ts - week[0].ts) / DAY_MS;
  return days < 0.25 ? null : Math.max(0, (week[week.length - 1].week_pct - week[0].week_pct) / days);
}

export interface WeekCourse {
  daysLeft: number;
  /** %/day over the week so far, and over the last 72 hours when known; their mix is what is expected to continue. */
  avg: number;
  recent: number | null;
  burn: number;
  projected: number;
  /** The cap minus where the week is heading: positive is room to spare. */
  slack: number;
}

/** Where the week is heading at the pace it has had, or null without its use and reset time. */
export function weekCourse(st: UsageState, cap: number, recent: number | null, now: number): WeekCourse | null {
  const used = st.week.usedPct;
  if (used === null || st.week.resetsAt === null) return null;
  const daysLeft = (st.week.resetsAt - now) / DAY_MS;
  if (!(daysLeft > 0)) return null;
  const avg = used / Math.max(0.5, 7 - daysLeft);
  const burn = recent === null ? avg : 0.5 * avg + 0.5 * recent;
  const projected = used + burn * daysLeft;
  return { daysLeft, avg, recent, burn, projected, slack: cap - projected };
}

/**
 * Whether to lean each card's effort a step up (+1) or down (-1), and why. Up when the week is heading
 * well short of its cap with only a few days left and the window has room, or when this 5-hour window is
 * about to end with a good part of its budget unused; down when the week is heading past its cap.
 * Down wins. Only for readings the CLI reported, under the plan's limits (not an API budget).
 */
export function pace(st: UsageState, s: Settings, recent: number | null, now: number): { step: -1 | 0 | 1; why: string } | null {
  if (!s.pacing || st.source !== 'server') return null;
  const course = weekCourse(st, s.weeklyCapPct, recent, now);
  const windowUsed = st.window.usedPct ?? 0;
  const ramp = s.weeklyRamp ? weekCapToday(s, new Date(now), st.week.resetsAt) : null;
  const shown = (n: number) => `${Math.round(n)}%`;
  if (course && course.slack <= -10 && course.daysLeft >= 0.75) {
    return { step: -1, why: `pacing ↓: the week is heading for ${shown(course.projected)} of the ${s.weeklyCapPct}% cap` };
  }
  if (course && course.slack >= Math.max(15, 0.25 * s.weeklyCapPct) && course.daysLeft <= 2.5 && windowUsed <= 0.7 * s.windowBudgetPct && (ramp === null || (st.week.usedPct ?? 0) < ramp)) {
    return { step: 1, why: `pacing ↑: ${course.daysLeft.toFixed(1)} days left and only ${shown(course.projected)} of the ${s.weeklyCapPct}% cap in sight` };
  }
  const left = st.window.resetsAt === null ? null : st.window.resetsAt - now;
  if (left !== null && left > 0 && left <= 90 * MIN_MS && s.windowBudgetPct - windowUsed >= 25) {
    return { step: 1, why: `pacing ↑: ${shown(s.windowBudgetPct - windowUsed)} of the window budget unused and it resets in ${Math.max(1, Math.round(left / MIN_MS))} min` };
  }
  return { step: 0, why: course ? 'pacing: on track' : '' };
}

/** pace() for a provider's current readings and its own limits, with the recent rate read from the stored ones. */
export const paceFor = (db: Db, provider: Provider, st: UsageState, s: Settings, now: number) =>
  pace(st, providerSettings(s, provider), st.source === 'server' ? recentWeekRate(db, provider, st.week.resetsAt, now) : null, now);
