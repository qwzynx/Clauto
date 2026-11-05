import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { pace, paceFor, recentWeekRate, taskMultiplier, windowNeed } from '../src/usage/budget.ts';
import { forecast } from '../src/usage/forecast.ts';
import { codexUnits } from '../src/usage/limits.ts';
import { nextPlanDay, planDay, planDayName, weekCapToday } from '../../shared/limits.ts';
import type { Estimate, Settings, UsageState } from '../../shared/types.ts';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const tmpDb = () => new Db(join(mkdtempSync(join(tmpdir(), 'clauto-budget-')), 'c.db'));

const est = (over: Partial<Estimate> = {}): Estimate => ({
  units: { lo: 0.1, mid: 0.2, hi: 0.8 },
  window: { lo: 0.5, mid: 1, hi: 4 },
  week: { lo: 0.05, mid: 0.1, hi: 0.4 },
  basis: 'prior',
  samples: 0,
  calibrated: true,
  ...over,
});

test('what a task needs of the window: p90 of its first run until the estimate is calibrated on enough runs, p75 after, plus the runs a task adds', () => {
  const sigma = Math.log(4) / 1.2816;
  // Not calibrated on enough runs: the top of the range.
  assert.ok(Math.abs(windowNeed(est(), 1) - 4) < 1e-9);
  assert.ok(Math.abs(windowNeed(est({ basis: 'model', samples: 11 }), 1) - 4) < 1e-9, '11 runs are not enough');
  assert.ok(Math.abs(windowNeed(est({ basis: 'model', samples: 12, calibrated: false }), 1) - 4) < 1e-9, 'nor is a ratio that was never learned');
  const p75 = Math.exp(0.674 * sigma);
  assert.ok(Math.abs(windowNeed(est({ basis: 'model', samples: 12 }), 1) - p75) < 1e-9);
  assert.ok(p75 > 2 && p75 < 2.2);
  // Later runs of the task (fixes, review) add the multiplier's extra at the middle of the range.
  assert.ok(Math.abs(windowNeed(est(), 1.5) - 4.5) < 1e-9);
  assert.ok(Math.abs(windowNeed(est({ basis: 'model', samples: 40 }), 2) - (p75 + 1)) < 1e-9);
  // Nothing is known: nothing is held back.
  assert.equal(windowNeed(est({ window: null }), 2), 0);
  assert.equal(windowNeed(est({ window: { lo: 0, mid: 0, hi: 0 } }), 2), 0);
});

/** A finished task whose runs spent `runs` units, in order. */
function addTask(db: Db, runs: number[], extra: { state?: string; workflow?: string; provider?: string; tokens?: boolean } = {}) {
  const id = Number(
    db.sql
      .prepare("INSERT INTO tasks (project_id, card_id, title, round, state, created_at, updated_at, workflow) VALUES (1, ?, 't', 1, ?, 1, 1, ?)")
      .run(`c${Math.random()}`, extra.state ?? 'testing', extra.workflow ?? 'claude').lastInsertRowid,
  );
  for (const u of runs) {
    // Codex runs are measured in tokens: a unit is 1,000,000 / 10 output tokens.
    const tokens = extra.tokens ? JSON.stringify({ input: 0, cacheRead: 0, output: u * 100_000, cacheWrite: 0, thinking: 0 }) : null;
    db.sql
      .prepare("INSERT INTO runs (kind, project_id, task_id, provider, model, effort, preset, prompt, status, started_at, cost_units, tokens) VALUES ('task', 1, ?, ?, 'opus', 'high', 'balanced', 'x', 'done', 1, ?, ?)")
      .run(id, extra.provider ?? 'claude', extra.tokens ? null : u, tokens);
  }
  return id;
}

test('the multiplier of a task: history pulled toward a prior, shrunk by how little there is, kept within 1 to 3', () => {
  const db = tmpDb();
  // No history: the priors, and the paired one is higher.
  assert.equal(taskMultiplier(db, 'claude', 'claude'), 1.3);
  assert.equal(taskMultiplier(db, 'claude', 'both'), 1.9);
  // One task that cost 2× its first run: (1.3 × 2 + 2) / (2 + 1).
  addTask(db, [1, 0.5, 0.5]);
  assert.ok(Math.abs(taskMultiplier(db, 'claude', 'claude') - (2.6 + 2) / 3) < 1e-9);
  // The paired workflow keeps its own history.
  assert.equal(taskMultiplier(db, 'claude', 'both'), 1.9);
  // Tasks still running or blocked say nothing about what a finished one costs; neither do another provider's.
  addTask(db, [1, 9], { state: 'running' });
  addTask(db, [1, 9], { state: 'blocked' });
  addTask(db, [1, 9], { provider: 'codex', tokens: true });
  assert.ok(Math.abs(taskMultiplier(db, 'claude', 'claude') - (2.6 + 2) / 3) < 1e-9);
  // Plenty of history is mostly the history, and the result never leaves 1..3.
  const many = tmpDb();
  for (let i = 0; i < 60; i++) addTask(many, [1, 4]);
  assert.equal(taskMultiplier(many, 'claude', 'claude'), 3, '5× is clamped');
  const clean = tmpDb();
  for (let i = 0; i < 60; i++) addTask(clean, [1]);
  assert.ok(taskMultiplier(clean, 'claude', 'claude') < 1.05);
  const mid = tmpDb();
  for (let i = 0; i < 60; i++) addTask(mid, [1, 1]);
  const m = taskMultiplier(mid, 'claude', 'claude');
  assert.ok(m > 1.8 && m < 2, `${m}`);
  // Recent tasks count more than old ones: the same tasks, the costly ones last, give a higher number.
  const old = tmpDb();
  const recent = tmpDb();
  for (let i = 0; i < 20; i++) addTask(old, i < 10 ? [1, 2] : [1]);
  for (let i = 0; i < 20; i++) addTask(recent, i < 10 ? [1] : [1, 2]);
  assert.ok(taskMultiplier(recent, 'claude', 'claude') > taskMultiplier(old, 'claude', 'claude'));
  // Codex is measured in token units.
  const codex = tmpDb();
  addTask(codex, [1, 1], { provider: 'codex', tokens: true });
  assert.ok(Math.abs(taskMultiplier(codex, 'codex', 'claude') - (2.6 + 2) / 3) < 1e-9);
  assert.equal(codexUnits({ input: 1_000_000, cacheRead: 0, output: 0 }), 1.25);
  assert.equal(codexUnits({ input: 0, cacheRead: 1_000_000, output: 0 }), 0.125);
  assert.equal(codexUnits({ input: 0, cacheRead: 0, output: 1_000_000 }), 10);
});

const NOW = new Date(2026, 9, 1, 12, 0).getTime();
const week = (usedPct: number, daysLeft: number) => ({ usedPct, resetsAt: NOW + daysLeft * DAY });
const usage = (w: { usedPct: number | null; resetsAt: number | null }, k: { usedPct: number | null; resetsAt: number | null }, source: UsageState['source'] = 'server'): UsageState => ({
  window: w, week: k, source, spentUsd: null, calibrated: true, updatedAt: NOW, rateLimitedUntil: null, weeklyCapHit: false,
});
const settings: Settings = { ...DEFAULT_SETTINGS, weeklyCapPct: 80, windowBudgetPct: 60, weeklyRamp: false };
const idleWindow = { usedPct: 5, resetsAt: NOW + 4 * HOUR };

test('pacing leans up when the week will leave its cap unused, and down when it will pass it', () => {
  const lean = (st: UsageState, recent: number | null = null, s: Settings = settings) => pace(st, s, recent, NOW);
  // Under: 10% used, 2 days left, 2%/day so far: heading for about 14% of the 80% cap.
  const under = lean(usage(idleWindow, week(10, 2)));
  assert.equal(under?.step, 1);
  assert.match(under!.why, /^pacing ↑: 2\.0 days left and only 14% of the 80% cap in sight$/);
  // Early in the week there is time to catch up on its own: no lean.
  assert.equal(lean(usage(idleWindow, week(10, 5)))?.step, 0);
  // On track: heading for 70% of an 80% cap is within 25% of it.
  const on = lean(usage(idleWindow, week(50, 2)));
  assert.deepEqual(on, { step: 0, why: 'pacing: on track' });
  // Ahead: 70% used with 3 days left is heading for about 122%.
  const ahead = lean(usage(idleWindow, week(70, 3)));
  assert.equal(ahead?.step, -1);
  assert.match(ahead!.why, /heading for 123% of the 80% cap/);
  // The last three days count as much as the whole week: a burst makes a quiet week look on track, and a lull the other way.
  assert.equal(lean(usage(idleWindow, week(30, 2)))?.step, 1);
  assert.equal(lean(usage(idleWindow, week(30, 2)), 50)?.step, 0);
  assert.equal(lean(usage(idleWindow, week(30, 2)), 80)?.step, -1, 'a burst of 80%/day with 2 days left would pass the cap');
  // Down needs the week to be more than nearly over.
  assert.equal(lean(usage(idleWindow, week(95, 0.5)))?.step, 0);
  // Up needs room in the window too.
  assert.equal(lean(usage({ usedPct: 50, resetsAt: NOW + 4 * HOUR }, week(10, 2)))?.step, 0);
  // A window about to end with a good part of its budget unused leans up, whatever the week.
  const expiring = lean(usage({ usedPct: 5, resetsAt: NOW + 60 * 60_000 }, week(50, 2)));
  assert.equal(expiring?.step, 1);
  assert.match(expiring!.why, /55% of the window budget unused and it resets in 60 min/);
  assert.equal(lean(usage({ usedPct: 40, resetsAt: NOW + 60 * 60_000 }, week(50, 2)))?.step, 0, 'only 20% of it is left to waste');
  assert.equal(lean(usage({ usedPct: 5, resetsAt: NOW + 120 * 60_000 }, week(50, 2)))?.step, 0, 'and not with two hours to go');
  // Down wins over every lean up.
  assert.equal(lean(usage({ usedPct: 5, resetsAt: NOW + 60 * 60_000 }, week(70, 3)))?.step, -1);
  // With the cap planned by day, using more than today's share is no time to lean up.
  const ramp = { ...settings, weeklyRamp: true, weeklyDays: [0, 0, 0, 0, 100, 0, 0] };
  assert.equal(lean(usage(idleWindow, week(10, 2)), null, ramp)?.step, 0, 'the plan saves everything for Friday, the last day before the reset, so 10% is already past the share of today');
  // Only where the plan's limits apply, with readings the CLI reported, and when it is turned on.
  assert.equal(lean(usage(idleWindow, week(10, 2), 'api')), null);
  assert.equal(lean(usage(idleWindow, week(10, 2), 'local')), null);
  assert.equal(lean(usage(idleWindow, week(10, 2)), null, { ...settings, pacing: false }), null);
  assert.deepEqual(lean(usage({ usedPct: null, resetsAt: null }, { usedPct: null, resetsAt: null })), { step: 0, why: '' });
});

test('the recent pace comes from the week\'s own readings of the last three days', () => {
  const db = tmpDb();
  const reset = NOW + 2 * DAY;
  const snap = (ts: number, pct: number, resets = reset + 1234) =>
    db.sql.prepare("INSERT INTO usage_snapshots (ts, provider, window_pct, window_resets, week_pct, week_resets, source) VALUES (?, 'claude', 1, 1, ?, ?, 'server')").run(ts, pct, resets);
  assert.equal(recentWeekRate(db, 'claude', reset, NOW), null, 'no readings');
  snap(NOW - 2 * DAY, 20);
  assert.equal(recentWeekRate(db, 'claude', reset, NOW), null, 'one reading');
  snap(NOW - 1 * DAY, 26);
  snap(NOW, 32);
  assert.ok(Math.abs(recentWeekRate(db, 'claude', reset, NOW)! - 6) < 1e-9);
  // Readings from before the weekly reset, with a higher percentage, don't count.
  snap(NOW - 2.5 * DAY, 95, reset - 7 * DAY);
  assert.ok(Math.abs(recentWeekRate(db, 'claude', reset, NOW)! - 6) < 1e-9);
  // Older than 72 hours, or another provider's, doesn't either.
  snap(NOW - 4 * DAY, 0);
  assert.ok(Math.abs(recentWeekRate(db, 'claude', reset, NOW)! - 6) < 1e-9);
  assert.equal(recentWeekRate(db, 'codex', reset, NOW), null);
  const st = usage(idleWindow, { usedPct: 32, resetsAt: reset });
  assert.equal(paceFor(db, 'claude', st, settings, NOW)?.step, 1);
});

test('plan days count from the weekly reset when it is known: the shares rotate to start on its weekday', () => {
  const s = { weeklyCapPct: 80, weeklyRamp: true, weeklyDays: [10, 10, 15, 15, 15, 20, 15] };
  const at = (d: number, h: number) => new Date(2026, 9, d, h, 0); // 1 Oct 2026 is a Thursday
  const reset = at(1, 9).getTime();
  // Without the reset it is as before: Monday first.
  assert.equal(weekCapToday(s, at(1, 15)), Math.round(0.8 * 50), 'Thursday is the fourth day: 10+10+15+15');
  assert.equal(planDay(at(1, 15)), 3);
  assert.equal(planDay(at(1, 15), null), 3);
  // With it, the first day runs from Thursday 09:00. Wednesday 23:00 is the last day of the week before: the whole cap.
  assert.equal(planDay(at(7, 23), reset), 6);
  assert.equal(weekCapToday(s, at(7, 23), reset), 80);
  // From Thursday 09:00 the first day's share is Thursday's own (15%), then Friday's, and so on.
  assert.equal(planDay(at(1, 9), reset), 0);
  assert.equal(weekCapToday(s, at(1, 9), reset), 12);
  assert.equal(weekCapToday(s, at(1, 23), reset), 12);
  assert.equal(weekCapToday(s, at(2, 8), reset), 12, 'still the first day at 08:00 on Friday');
  assert.equal(weekCapToday(s, at(2, 9), reset), 24, 'Thursday 15 + Friday 15');
  assert.equal(weekCapToday(s, at(3, 12), reset), 40, '+ Saturday 20');
  assert.equal(weekCapToday(s, at(4, 12), reset), 52, '+ Sunday 15');
  assert.equal(weekCapToday(s, at(5, 12), reset), 60, '+ Monday 10');
  // The reset may be remembered a week or more back, or ahead: same answer.
  assert.equal(weekCapToday(s, at(2, 9), reset + 7 * DAY), 24);
  assert.equal(weekCapToday(s, at(2, 9), reset - 14 * DAY), 24);
  assert.equal(planDayName(at(2, 9), reset), 'Friday');
  assert.equal(planDayName(at(7, 23), reset), 'Wednesday');
  // Without a ramp the whole cap applies.
  assert.equal(weekCapToday({ ...s, weeklyRamp: false }, at(1, 9), reset), 80);
  // The next day starts 24 hours after the reset time, else at midnight.
  assert.equal(nextPlanDay(at(1, 15), reset), at(2, 9).getTime());
  assert.equal(nextPlanDay(at(1, 8), reset), at(1, 9).getTime());
  assert.equal(nextPlanDay(at(1, 15)), new Date(2026, 9, 2).getTime());
  assert.equal(nextPlanDay(at(1, 15), null), new Date(2026, 9, 2).getTime());
});

test('the forecast: the window\'s pace from its last 90 minutes, the week\'s from what pacing uses', () => {
  const db = tmpDb();
  const windowReset = NOW + 6 * HOUR;
  const weekReset = NOW + 2 * DAY;
  const snap = (ts: number, w: number | null, wk: number | null, wr = windowReset + 500) =>
    db.sql.prepare("INSERT INTO usage_snapshots (ts, provider, window_pct, window_resets, week_pct, week_resets, source) VALUES (?, 'claude', ?, ?, ?, ?, 'server')").run(ts, w, wr, wk, weekReset + 500);
  const st = usage({ usedPct: 30, resetsAt: windowReset }, { usedPct: 38, resetsAt: weekReset });
  // Idle: nothing known about the window, and the week goes by its average.
  const idle = forecast(db, 'claude', st, settings, NOW);
  assert.deepEqual(idle.window, { ratePerHour: null, budgetAt: null, limitAt: null });
  assert.equal(idle.provider, 'claude');
  assert.equal(idle.week.state, 'under');
  assert.ok(Math.abs(idle.week.ratePerDay! - 38 / 5) < 1e-9);

  // 1% every 10 minutes for the last hour: 6% an hour, so the 60% budget is 5 hours away, which is before the window resets.
  for (let i = 6; i >= 0; i--) snap(NOW - i * 10 * 60_000, 24 + (6 - i), null);
  const f = forecast(db, 'claude', st, settings, NOW);
  assert.ok(Math.abs(f.window.ratePerHour! - 6) < 1e-6, `${f.window.ratePerHour}`);
  assert.ok(Math.abs(f.window.budgetAt! - (NOW + 5 * HOUR)) < 1000);
  assert.equal(f.window.limitAt, null, 'the limit is 11 hours away, after the window resets');
  const late = forecast(db, 'claude', usage({ usedPct: 30, resetsAt: NOW + 12 * HOUR }, st.week), settings, NOW);
  assert.equal(late.window.ratePerHour, null, 'readings of another window are not this one\'s');
  const soon = forecast(db, 'claude', usage({ usedPct: 30, resetsAt: windowReset }, st.week), { ...settings, windowBudgetPct: 100 }, NOW);
  assert.equal(soon.window.budgetAt, null, 'a budget of 100% is as far off as the limit');
  // Fewer than 3 readings, or all within 15 minutes, say nothing.
  const few = tmpDb();
  few.sql.prepare("INSERT INTO usage_snapshots (ts, provider, window_pct, window_resets, week_pct, week_resets, source) VALUES (?, 'claude', 1, ?, 1, 1, 'server')").run(NOW - 60_000, windowReset);
  few.sql.prepare("INSERT INTO usage_snapshots (ts, provider, window_pct, window_resets, week_pct, week_resets, source) VALUES (?, 'claude', 2, ?, 1, 1, 'server')").run(NOW, windowReset);
  assert.equal(forecast(few, 'claude', st, settings, NOW).window.ratePerHour, null);

  // The week: 6%/day over the last three days against 7.6%/day all week, heading for about 51.6% at the reset.
  for (let i = 6; i >= 0; i--) snap(NOW - i * 12 * HOUR, null, 38 - i * 3);
  const w = forecast(db, 'claude', st, settings, NOW);
  assert.ok(Math.abs(w.week.ratePerDay! - 6.8) < 0.01, `${w.week.ratePerDay}`);
  assert.ok(Math.abs(w.week.projectedPct! - 51.6) < 0.1, `${w.week.projectedPct}`);
  assert.equal(w.week.daysLeft, 2);
  assert.equal(w.week.state, 'under');
  assert.equal(w.week.capAt, null);
  assert.equal(w.pace.step, 1);
  // With a cap of 50% the pace reaches it before the reset, about 1.8 days from now.
  const capped = forecast(db, 'claude', st, { ...settings, weeklyCapPct: 50 }, NOW);
  assert.ok(Math.abs(capped.week.capAt! - (NOW + (12 / 6.8) * DAY)) < 1000);
  assert.ok(capped.week.capAt! < weekReset);
  assert.equal(capped.week.state, 'on-track');
  assert.equal(forecast(db, 'claude', st, { ...settings, weeklyCapPct: 40 }, NOW).week.state, 'ahead');
  assert.equal(forecast(db, 'claude', st, { ...settings, weeklyCapPct: 40 }, NOW).pace.step, -1);
  // Without readings the week is unknown.
  const none = forecast(db, 'claude', usage({ usedPct: null, resetsAt: null }, { usedPct: null, resetsAt: null }), settings, NOW);
  assert.equal(none.week.state, 'unknown');
  assert.equal(none.week.projectedPct, null);
  assert.deepEqual(none.pace, { step: 0, why: '' });
});

test("the week day by day: each 24 hours from the week's start, from this week's readings, today ending at the current reading", () => {
  const db = tmpDb();
  // The week resets in 3.5 days, so it started 3.5 days ago: days 0 to 2 are over, day 3 is half gone.
  const weekReset = NOW + 3.5 * DAY;
  const start = weekReset - 7 * DAY;
  const snap = (ts: number, wk: number, resets = weekReset + 500) =>
    db.sql.prepare("INSERT INTO usage_snapshots (ts, provider, window_pct, window_resets, week_pct, week_resets, source) VALUES (?, 'claude', NULL, NULL, ?, ?, 'server')").run(ts, wk, resets);
  snap(start - HOUR, 90, weekReset - 7 * DAY); // last week's: left out
  snap(start + 6 * HOUR, 5);
  snap(start + 20 * HOUR, 12);
  snap(start + DAY + 10 * HOUR, 20);
  // Nothing read on day 2, so its use shows on day 3, with the first reading after it.
  snap(start + 3 * DAY + 2 * HOUR, 41);
  const st = usage({ usedPct: null, resetsAt: null }, { usedPct: 45, resetsAt: weekReset });
  const days = forecast(db, 'claude', st, settings, NOW).week.days;
  assert.deepEqual(days, [12, 8, 0, 25, null, null, null]);
  // Without the week's use or reset there is nothing to split.
  assert.deepEqual(forecast(db, 'claude', usage({ usedPct: null, resetsAt: null }, { usedPct: 45, resetsAt: null }), settings, NOW).week.days, []);
  assert.deepEqual(forecast(db, 'claude', usage({ usedPct: null, resetsAt: null }, { usedPct: null, resetsAt: weekReset }), settings, NOW).week.days, []);
});
