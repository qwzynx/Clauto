// Usage alerts (server/src/usageAlerts.ts): resets, reminders before a reset, and usage levels, each told once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Settings, WindowState } from '../../shared/types.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-usagealerts-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });

const { Db, DEFAULT_SETTINGS } = await import('../src/db.ts');
const { UsageAlerts, duration } = await import('../src/usageAlerts.ts');

const MIN = 60_000;
const H = 60 * MIN;
const T0 = Date.UTC(2026, 10, 14, 10, 0);
const utc = (now: number) => ({
  now,
  time: (ts: number) => new Date(ts).toISOString().slice(11, 16),
  day: (ts: number) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ts).getUTCDay()],
});

let n = 0;
function rig(alerts: Partial<Settings['usageAlerts']> = {}, on = true) {
  const db = new Db(join(root, `a${++n}.db`));
  const s: Settings = structuredClone(DEFAULT_SETTINGS);
  s.notifications.usage = on;
  Object.assign(s.usageAlerts, alerts);
  const r = { now: T0, window: { usedPct: 10, resetsAt: T0 + 2 * H } as WindowState, week: { usedPct: 40, resetsAt: T0 + 3 * 24 * H } as WindowState, limitedUntil: null as number | null };
  const sent: { title: string; body: string; event: string; priority: number }[] = [];
  const make = () =>
    new UsageAlerts({
      db,
      settings: () => s,
      read: () => [{ provider: 'claude', window: r.window, week: r.week, limitedUntil: r.limitedUntil }],
      send: (title, body, more) => sent.push({ title, body, event: more.event, priority: more.priority }),
      now: () => r.now,
      clock: utc,
    });
  return { db, s, r, sent, alerts: make(), make };
}

test('duration reads like a person would say it', () => {
  assert.equal(duration(30_000), '1 min');
  assert.equal(duration(14 * MIN), '14 min');
  assert.equal(duration(80 * MIN), '1 h 20 min');
  assert.equal(duration(6 * H), '6 h');
  assert.equal(duration(30 * H + 10 * MIN), '30 h');
});

test('first sight is not news; a level passed later is told once', () => {
  const { r, sent, alerts } = rig({ windowAt: [50, 90] });
  r.window = { usedPct: 60, resetsAt: T0 + 2 * H };
  alerts.check();
  assert.equal(sent.length, 0, 'already past 50% when first seen');
  r.window = { usedPct: 93, resetsAt: T0 + 2 * H };
  alerts.check();
  alerts.check();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].event, 'level');
  assert.equal(sent[0].title, "Claude is at 93% of its 5-hour window");
  assert.equal(sent[0].body, 'It resets 12:00, in 2 h.');
  assert.equal(sent[0].priority, 4);
});

test('passing two levels at once tells only the higher one', () => {
  const { r, sent, alerts } = rig({ windowAt: [50, 80] });
  alerts.check();
  r.window = { usedPct: 85, resetsAt: T0 + 2 * H };
  alerts.check();
  assert.deepEqual(sent.map((s) => s.title), ['Claude is at 85% of its 5-hour window']);
});

test('the reminder before a reset comes once, despite a reset time that wobbles', () => {
  const { r, sent, alerts } = rig({ windowSoonMin: 15 });
  alerts.check();
  r.now = T0 + 2 * H - 14 * MIN;
  r.window = { usedPct: 30, resetsAt: T0 + 2 * H + 40_000 };
  alerts.check();
  r.now += MIN;
  r.window = { usedPct: 31, resetsAt: T0 + 2 * H - 20_000 };
  alerts.check();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].event, 'soon');
  assert.equal(sent[0].title, "Claude's 5-hour window resets in 15 min");
  assert.equal(sent[0].body, '30% used, 70% left to use before 12:00.');
});

test('the reminder can be only for a window with room left', () => {
  const { r, sent, alerts } = rig({ windowSoonMin: 30, windowMaxPct: 50, windowAt: [] });
  alerts.check();
  r.now = T0 + 2 * H - 20 * MIN;
  r.window = { usedPct: 70, resetsAt: T0 + 2 * H };
  alerts.check();
  assert.equal(sent.length, 0);
});

test('a reset is told when the clock passes it, though the reading has forgotten it', () => {
  const { r, sent, alerts } = rig();
  r.window = { usedPct: 72, resetsAt: T0 + 2 * H };
  alerts.check();
  r.now = T0 + 2 * H + 20_000;
  // What a usage reading says after a 5-hour window ends: nothing used, no reset time until the next message.
  r.window = { usedPct: 0, resetsAt: null };
  alerts.check();
  alerts.check();
  assert.deepEqual(sent.map((s) => [s.event, s.title, s.body]), [['reset', "Claude's 5-hour window reset", 'A fresh window starts with the next message. It ended at 72%.']]);
});

test('a reset time read a little later than remembered is the same window, not a second reset', () => {
  const { r, sent, alerts } = rig({ windowAt: [], windowSoonMin: 0 });
  r.window = { usedPct: 50, resetsAt: T0 + 2 * H };
  alerts.check();
  r.now = T0 + 2 * H + 10_000;
  r.window = { usedPct: 50, resetsAt: T0 + 2 * H + 30_000 };
  alerts.check();
  assert.equal(sent.length, 0);
  r.now = T0 + 2 * H + 40_000;
  r.window = { usedPct: 0, resetsAt: null };
  alerts.check();
  alerts.check();
  assert.deepEqual(sent.map((s) => s.event), ['reset']);
});

test('a reset at the limit says the limit is lifted; the week reset is its own alert', () => {
  const { r, sent, alerts } = rig({ windowAt: [] });
  r.window = { usedPct: 100, resetsAt: T0 + H };
  r.limitedUntil = T0 + H;
  alerts.check();
  r.now = T0 + H + MIN;
  r.window = { usedPct: 0, resetsAt: null };
  r.limitedUntil = null;
  alerts.check();
  assert.equal(sent.at(-1)!.title, 'Claude is back: its 5-hour window reset');
  assert.equal(sent.at(-1)!.body, 'The limit is lifted. It ended at 100%.');
  r.now = T0 + 3 * 24 * H + MIN;
  r.week = { usedPct: 0, resetsAt: T0 + 10 * 24 * H };
  alerts.check();
  assert.equal(sent.at(-1)!.title, "Claude's week reset");
  assert.equal(sent.length, 2);
});

test('a restart neither repeats an alert nor tells a reset from long ago', () => {
  const { r, sent, alerts, make } = rig({ windowAt: [80] });
  alerts.check();
  r.window = { usedPct: 85, resetsAt: T0 + 2 * H };
  alerts.check();
  assert.equal(sent.length, 1);
  make().check();
  assert.equal(sent.length, 1, 'the level is remembered across a restart');
  // Clauto was off over the reset and comes back an hour after it.
  r.now = T0 + 3 * H;
  r.window = { usedPct: 0, resetsAt: null };
  make().check();
  assert.equal(sent.length, 1);
});

test('turned off, nothing is sent, and turning on later brings no old alerts', () => {
  const { r, s, sent, alerts } = rig({ windowAt: [80] }, false);
  alerts.check();
  r.window = { usedPct: 85, resetsAt: T0 + 2 * H };
  alerts.check();
  s.notifications.usage = true;
  alerts.check();
  assert.equal(sent.length, 0);
});

test('a reading that still shows the old percentage after its reset does not tell the level again', () => {
  const { r, sent, alerts } = rig({ windowAt: [80], windowSoonMin: 0 });
  alerts.check();
  r.window = { usedPct: 85, resetsAt: T0 + 2 * H };
  alerts.check();
  r.now = T0 + 2 * H + MIN;
  alerts.check();
  assert.deepEqual(sent.map((s) => s.event), ['level', 'reset']);
});

test('levels are told again in the next window', () => {
  const { r, sent, alerts } = rig({ windowAt: [80], windowReset: false });
  alerts.check();
  r.window = { usedPct: 85, resetsAt: T0 + 2 * H };
  alerts.check();
  r.now = T0 + 2 * H + MIN;
  r.window = { usedPct: 0, resetsAt: null };
  alerts.check();
  r.now = T0 + 3 * H;
  r.window = { usedPct: 81, resetsAt: T0 + 8 * H };
  alerts.check();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((s) => s.event === 'level'));
});

test('a minimum keeps quiet windows quiet: no reset or reminder below it', () => {
  const { r, sent, alerts } = rig({ windowMinPct: 20, windowSoonMin: 15, windowAt: [] });
  r.window = { usedPct: 5, resetsAt: T0 + 2 * H };
  alerts.check();
  r.now = T0 + 2 * H - 10 * MIN;
  alerts.check();
  r.now = T0 + 2 * H + MIN;
  r.window = { usedPct: 0, resetsAt: null };
  alerts.check();
  assert.equal(sent.length, 0);
});

test('the 5-hour window and the week each have their own range', () => {
  const { r, sent, alerts } = rig({ windowAt: [50, 90], windowMinPct: 60, windowMaxPct: 100, weekAt: [50, 90], weekMinPct: 0, weekMaxPct: 60, windowSoonMin: 0 });
  alerts.check();
  r.window = { usedPct: 55, resetsAt: T0 + 2 * H };
  r.week = { usedPct: 55, resetsAt: T0 + 3 * 24 * H };
  alerts.check();
  assert.deepEqual(sent.map((s) => s.title), ["Claude is at 55% of its week"], 'the window passed 50, below its minimum');
  r.window = { usedPct: 92, resetsAt: T0 + 2 * H };
  r.week = { usedPct: 92, resetsAt: T0 + 3 * 24 * H };
  alerts.check();
  assert.deepEqual(sent.slice(1).map((s) => s.title), ['Claude is at 92% of its 5-hour window'], 'the week passed 90, above its maximum');
  // Back within the range, the levels passed above it don't arrive late.
  r.week = { usedPct: 58, resetsAt: T0 + 3 * 24 * H };
  alerts.check();
  assert.equal(sent.length, 2);
});

test('a jump past the maximum tells nothing, though it passed a level inside the range', () => {
  const { r, sent, alerts } = rig({ weekAt: [50, 80], weekMaxPct: 60, windowAt: [] });
  alerts.check();
  r.week = { usedPct: 85, resetsAt: T0 + 3 * 24 * H };
  alerts.check();
  assert.equal(sent.length, 0);
});

test('above the maximum a reset stays quiet, but a lifted limit is still told', () => {
  const { r, sent, alerts } = rig({ windowAt: [], windowMaxPct: 70, windowSoonMin: 0 });
  r.window = { usedPct: 85, resetsAt: T0 + H };
  alerts.check();
  r.now = T0 + H + MIN;
  r.window = { usedPct: 0, resetsAt: null };
  alerts.check();
  assert.equal(sent.length, 0);
  r.window = { usedPct: 100, resetsAt: T0 + 6 * H };
  r.limitedUntil = T0 + 6 * H;
  alerts.check();
  r.now = T0 + 6 * H + MIN;
  r.window = { usedPct: 0, resetsAt: null };
  r.limitedUntil = null;
  alerts.check();
  assert.deepEqual(sent.map((s) => s.title), ['Claude is back: its 5-hour window reset']);
});

test("a reminder's old \"at most\" setting becomes the range's maximum", () => {
  const db = new Db(join(root, `m${++n}.db`));
  db.setMeta('settings', { usageAlerts: { windowSoonMin: 20, windowSoonUnderPct: 70, weekSoonUnderPct: 100 } });
  const a = db.getSettings().usageAlerts;
  assert.equal(a.windowSoonMin, 20);
  assert.deepEqual([a.windowMinPct, a.windowMaxPct, a.weekMinPct, a.weekMaxPct], [0, 70, 0, 100]);
  assert.equal('windowSoonUnderPct' in a, false);
});
