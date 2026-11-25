import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WINDOW_MS,
  anchors,
  daysText,
  goalAt,
  goalStart,
  goalText,
  hhmm,
  nextStart,
  planChain,
  planMyDay,
  problems,
  pushesGoal,
  shiftGoal,
  suggestFixes,
  windowEndsAt,
} from '../../shared/windowPlan.ts';
import type { WindowGoal, WindowSchedule } from '../../shared/types.ts';

// Local time matters here (goals are times of day), and this zone changes its clocks on Sunday 1 November 2026.
process.env.TZ = 'America/New_York';

const H = 3_600_000;
const WEEKDAYS = [0, 1, 2, 3, 4];
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).getTime(); // November 2026; the 30th is a Monday
const clock = (t: number) => {
  const d = new Date(t);
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${hhmm(d.getHours() * 60 + d.getMinutes())}`;
};
const goal = (id: string, time: string, leftMin: number, days = WEEKDAYS, label = ''): WindowGoal => ({ id, at: time, leftMin, days, label });
const sched = (...goals: WindowGoal[]): WindowSchedule => ({ mode: 'schedule', goals, days: [] });
/** Your example: 3 h left when you get to work at 8:00, and a reset at 15:00. */
const yours = () => sched(goal('work', '08:00', 180, WEEKDAYS, 'Work'), goal('home', '15:00', 300));
const shown = (s: WindowSchedule, from: number, hours: number) =>
  planChain(s, from, null, hours * H).windows.map((w) => `${clock(w.start)}–${clock(w.end).slice(4)} ${w.kind}${w.anchor ? ` ${w.anchor.goal.id}` : ''}`);

test('a goal of time left starts its window that much short of five hours before', () => {
  const day = at(30, 0);
  assert.equal(clock(goalStart(goal('w', '08:00', 180), day)), 'Mon 06:00');
  // Its window can start the day before.
  assert.equal(clock(goalStart(goal('n', '01:00', 60), day)), 'Sun 21:00');
  assert.equal(clock(goalStart(goal('h', '18:00', 300), day)), 'Mon 18:00');
});

test('a goal keeps its time of day across a change of the clocks', () => {
  const g = goal('w', '08:00', 300, [0, 1, 2, 3, 4, 5, 6]);
  const sat = goalAt(g, new Date(2026, 9, 31).getTime()); // Saturday 31 October
  const sun = goalAt(g, new Date(2026, 10, 1).getTime()); // Sunday 1 November: the clocks go back at 2:00
  assert.equal(new Date(sat).getHours(), 8);
  assert.equal(new Date(sun).getHours(), 8);
  assert.equal(sun - sat, 25 * H);
  const list = anchors({ goals: [g], days: [] }, sat, sun + H);
  assert.equal(list.length, 2);
});

test('the windows between goals are lined up to end on the next goal, so the time left over comes first', () => {
  assert.deepEqual(shown(yours(), at(30, 0), 30), [
    'Mon 01:00–06:00 lineup',
    'Mon 06:00–11:00 goal work',
    'Mon 15:00–20:00 goal home',
    'Mon 20:00–01:00 lineup',
    'Tue 01:00–06:00 lineup',
    'Tue 06:00–11:00 goal work',
  ]);
  const gaps = planChain(yours(), at(30, 0), null, 30 * H).gaps.map((g) => `${clock(g.from)}–${clock(g.to).slice(4)} ${g.risky ? 'risky' : 'free'}`);
  // 11:00–15:00 can't hold a window: one started there would run past 15:00. Before 01:00 a whole window still fits.
  assert.deepEqual(gaps.slice(0, 2), ['Mon 00:00–01:00 free', 'Mon 11:00–15:00 risky']);
});

test('a weekend with no goals is filled with windows lined up to Monday morning, the spare time first', () => {
  const s = sched(goal('work', '08:00', 180), goal('home', '15:00', 300));
  const c = planChain(s, at(27, 21), null, 3 * 24 * H); // Friday 21:00
  const lineups = c.windows.filter((w) => w.kind === 'lineup');
  assert.equal(clock(lineups.at(-1)!.end), 'Mon 06:00');
  assert.equal(lineups.length, 11);
  assert.ok(c.gaps.every((g) => !g.risky || g.from >= at(30, 11)));
});

test('a day of its own can skip the goals of its weekday', () => {
  const s = { ...yours(), days: [{ date: '2026-12-01', goals: null }] };
  const c = planChain(s, at(30, 0), null, 3 * 24 * H);
  assert.ok(!c.windows.some((w) => w.anchor && new Date(w.anchor.start).getDate() === 1 && w.kind === 'goal'));
  assert.ok(c.windows.some((w) => w.kind === 'goal' && clock(w.start) === 'Wed 06:00'));
});

test('a window running now that started on a goal is that goal’s', () => {
  const c = planChain(yours(), at(30, 7), at(30, 11), 24 * H);
  assert.equal(c.windows[0].kind, 'current');
  assert.equal(c.windows[0].anchor?.goal.id, 'work');
});

test('a window that runs past a goal misses it, and the chain goes on from where that window ends', () => {
  // Your own prompt at 12:00 started a window until 17:00, past the 15:00 reset.
  const c = planChain(yours(), at(30, 12), at(30, 17), 20 * H);
  assert.equal(c.missed.length, 1);
  assert.equal(c.missed[0].by, 'current');
  assert.equal(clock(c.missed[0].anchor.start), 'Mon 15:00');
  // 17:00 to 06:00 holds two windows, lined up to 06:00.
  assert.deepEqual(
    c.windows.slice(1, 3).map((w) => clock(w.start)),
    ['Mon 20:00', 'Tue 01:00'],
  );
});

test('a goal a few minutes late still starts, as long as it ends before the next one', () => {
  // The window before ended at 15:08 (the provider rounded): the 15:00 goal starts at 15:08.
  const c = planChain(yours(), at(30, 14), at(30, 15, 8), 10 * H);
  assert.equal(c.missed.length, 0);
  const w = c.windows.find((x) => x.anchor?.goal.id === 'home')!;
  assert.equal(clock(w.start), 'Mon 15:08');
  assert.equal(w.late, true);
  // With nothing running and Clauto back at 06:10, the 06:00 window still starts.
  assert.equal(clock(nextStart(yours(), at(30, 6, 10), null)!.start), 'Mon 06:10');
  // Twenty minutes late it is history: the next start is the window lined up to 15:00.
  assert.equal(clock(nextStart(yours(), at(30, 6, 20), null)!.start), 'Mon 10:00');
  // Two goals end to end both start a few minutes late, as long as the second is no more than 15 minutes late.
  const tight = sched(goal('a', '06:00', 300), goal('b', '11:00', 300));
  assert.deepEqual(shown(tight, at(30, 6, 5), 10).slice(0, 2), ['Mon 06:05–11:05 goal a', 'Mon 11:05–16:05 goal b']);
  // A late start that would make the next goal more than 15 minutes late is not made.
  const tighter = sched(goal('a', '06:00', 300), goal('b', '10:50', 300));
  assert.equal(clock(nextStart(tighter, at(30, 6, 10), null)!.start), 'Mon 10:50');
});

test('a few minutes late, the delay is carried along the windows to the next spare time instead of losing one', () => {
  // 2 h left at 08:00 (05:00), a new window at 15:00 and the window between them, started 5 minutes late.
  const s = sched(goal('work', '08:00', 120), goal('home', '15:00', 300));
  assert.deepEqual(shown(s, at(30, 5, 5), 26).slice(0, 4), [
    'Mon 05:05–10:05 goal work',
    'Mon 10:05–15:05 lineup',
    'Mon 15:05–20:05 goal home',
    'Tue 00:00–05:00 lineup', // 20:05–00:00 is spare: the delay ends there
  ]);
  // Planned from on-time goals (what the editor checks), there is no such slack: a gap too short is risky.
  const exact = sched(goal('a', '06:00', 300), goal('b', '15:50', 300));
  assert.equal(problems(exact, at(30, 0), at(30, 0) + 24 * H)[0]?.kind, 'risky');
});

test('two goals under five hours apart: the earlier holds and the later is blocked', () => {
  const s = sched(goal('a', '06:00', 300), goal('b', '09:00', 300));
  const ps = problems(s, at(30, 0), at(30, 0) + 24 * H);
  assert.equal(ps[0].kind, 'blocked');
  assert.equal(ps[0].anchor.goal.id, 'b');
  assert.equal(ps[0].before?.goal.id, 'a');
  const fixes = suggestFixes(s, ps[0], at(30, 0)).map((f) => goalText(f.goal));
  assert.deepEqual(fixes.sort(), ['New window at 04:00', 'New window at 11:00']);
});

test('your example: the gap at work is flagged, with the two smallest ways to close it', () => {
  const s = yours();
  const ps = problems(s, at(30, 0), at(30, 0) + 7 * 24 * H);
  assert.equal(ps.length, 5); // one each weekday
  assert.deepEqual([ps[0].kind, clock(ps[0].from), clock(ps[0].to)], ['risky', 'Mon 11:00', 'Mon 15:00']);
  const fixes = suggestFixes(s, ps[0], at(30, 0));
  assert.deepEqual(fixes.map((f) => [goalText(f.was), goalText(f.goal), f.left]).sort(), [
    ['3 h left at 08:00', '2 h left at 08:00', 0],
    ['New window at 15:00', 'New window at 16:00', 0],
  ]);
  // With 2 h left at 8:00 the day runs 05–10, 10–15, 15–20: resets at 10, 15 and 20 (at home), nothing risky.
  const fixed = { ...s, goals: s.goals.map((g) => (g.id === 'work' ? fixes.find((f) => f.goal.id === 'work')!.goal : g)) };
  assert.deepEqual(shown(fixed, at(30, 4), 26).slice(0, 4), ['Mon 05:00–10:00 goal work', 'Mon 10:00–15:00 lineup', 'Mon 15:00–20:00 goal home', 'Tue 00:00–05:00 lineup']);
});

test('starting a window in the risky time would push the goal; in free time, or with one running, it would not', () => {
  const s = yours();
  const p = pushesGoal(s, at(30, 12), null);
  assert.equal(clock(p!.anchor.start), 'Mon 15:00');
  assert.equal(clock(p!.until), 'Mon 17:00');
  assert.equal(pushesGoal(s, at(30, 12), at(30, 14)), null);
  assert.equal(pushesGoal(s, at(30, 0, 30), null), null); // 00:30 is before the 01:00 lined-up window: it would only run early
  assert.equal(pushesGoal({ ...s, mode: 'reset' }, at(30, 12), null), null);
});

test('plan my day finds the most windows that touch your hours', () => {
  const p = planMyDay([{ from: '08:00', to: '17:00' }, { from: '18:00', to: '23:00' }], 60);
  assert.equal(p.count, 4);
  assert.equal(p.baseline, 3); // starting at your first message: 08–13, 13–18, 18–23
  assert.deepEqual(p.windows.map((w) => [hhmm(w.start), w.overlap]), [['05:30', 150], ['10:30', 300], ['15:30', 240], ['20:30', 150]]);
  // One run of windows end to end: one goal, the others lined up to it.
  assert.deepEqual(p.goals.map(goalText), ['New window at 20:30']);
  const s = sched(...p.goals.map((g, i) => goal(`p${i}`, g.at, g.leftMin)));
  assert.deepEqual(shown(s, at(30, 2), 22).map((x) => x.slice(4, 15)), ['05:30–10:30', '10:30–15:30', '15:30–20:30', '20:30–01:30']);
});

test('plan my day keeps a window you locked and says a window running into your hours as time left', () => {
  const p = planMyDay([{ from: '09:00', to: '17:00' }], 60, [18 * 60]);
  assert.ok(p.windows.some((w) => w.start === 18 * 60));
  const q = planMyDay([{ from: '09:00', to: '12:00' }], 60);
  assert.equal(q.count, 2);
  assert.ok(q.goals.length >= 1);
  assert.equal(planMyDay([], 60).count, 0);
});

test('moving a goal changes what is left, or its time, and its days with it past midnight', () => {
  assert.deepEqual([shiftGoal(goal('w', '08:00', 180), -60).at, shiftGoal(goal('w', '08:00', 180), -60).leftMin], ['08:00', 120]);
  const late = shiftGoal(goal('h', '23:00', 300, [4]), 120);
  assert.deepEqual([late.at, late.days], ['01:00', [5]]);
  assert.equal(shiftGoal(goal('w', '08:00', 270), 60).at, '09:00'); // 5 h 30 left can't be: the time moves instead
});

test('a reading with no window counting down has no end', () => {
  const now = at(30, 12);
  assert.equal(windowEndsAt({ window: { usedPct: 0, resetsAt: null } }, now), null);
  assert.equal(windowEndsAt({ window: { usedPct: 0, resetsAt: now + WINDOW_MS - 60_000 } }, now), null);
  assert.equal(windowEndsAt({ window: { usedPct: 12, resetsAt: now + H } }, now), now + H);
});

test('days read as a person would say them', () => {
  assert.equal(daysText([0, 1, 2, 3, 4]), 'Mon–Fri');
  assert.equal(daysText([5, 6]), 'Sat, Sun');
  assert.equal(daysText([0, 2, 3, 4]), 'Mon, Wed–Fri');
  assert.equal(daysText([0, 1, 2, 3, 4, 5, 6]), 'Every day');
});
