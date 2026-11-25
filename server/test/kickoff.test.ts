import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { UsageTracker, WINDOW_MS } from '../src/usage/limits.ts';
import { WindowKicker, cheapest } from '../src/usage/kickoff.ts';
import type { ExecuteParams } from '../src/runner.ts';
import type { RateInfo } from '../src/claude/types.ts';
import type { Settings, WindowGoal } from '../../shared/types.ts';

process.env.CLAUTO_DATA_DIR ??= mkdtempSync(join(tmpdir(), 'clauto-kick-'));

const rate = (w: number, resets: number | null, week = 10): RateInfo => ({ status: 'allowed', windowPct: w, windowResetsAt: resets, weekPct: week, weekResetsAt: 10 * WINDOW_MS });

function setup(over: Partial<Settings> = {}, ok = true, lateBy = 0) {
  const db = new Db(join(mkdtempSync(join(tmpdir(), 'clauto-db-')), 'c.db'));
  let now = 1_000_000;
  const usage = new UsageTracker(db, () => now);
  const sent: ExecuteParams[] = [];
  const runner = {
    usageFor: () => usage,
    run: async (p: ExecuteParams) => {
      sent.push(p);
      // A real message starts the window: Claude reports its new reset with the reply.
      if (ok) usage.recordRun(0.001, rate(1, now + WINDOW_MS + lateBy));
      return { runId: sent.length, result: { ok, error: ok ? null : 'offline' }, actual: { window: null, week: null } } as any;
    },
  };
  const settings = () => ({ ...DEFAULT_SETTINGS, ...over });
  const models = async () => ({
    models: [{ id: 'default', label: 'Default' }, { id: 'gemini-4-argon', label: 'Argon' }, { id: 'gemini-3.8-flash', label: 'Flash' }, { id: 'claude-sonnet-5-5', label: 'Sonnet' }],
    error: null,
  });
  const told: { title: string; body: string; event: string }[] = [];
  const k = new WindowKicker(db, runner, settings, () => now, models, (title, body, more) => told.push({ title, body, event: more.event }));
  /** A run of the user's own (a prompt, a card) that started at `at`. */
  const ran = (provider: string, at: number, status = 'done') =>
    db.sql.prepare("INSERT INTO runs (kind, model, effort, preset, prompt, appended, status, started_at, provider) VALUES ('prompt', 'sonnet', 'low', 'low', 'hi', '', ?, ?, ?)").run(status, at, provider);
  return { k, db, usage, sent, ran, told, setNow: (t: number) => (now = t), now: () => now };
}

test('a window that has reset gets the cheapest message, once', async () => {
  const t = setup();
  t.usage.applyRate(rate(40, t.now() + 60_000));
  assert.equal(await t.k.check('claude'), false); // still running
  t.setNow(t.now() + 61_000);
  assert.equal(await t.k.check('claude'), true);
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].kind, 'probe');
  assert.equal(t.sent[0].choice.model, 'haiku');
  assert.equal(t.sent[0].choice.effort, 'low');
  // The reply started a new window: nothing more to send.
  assert.equal(await t.k.check('claude'), false);
  assert.equal(t.sent.length, 1);
});

test('a window that never started (no reset reported) is started', async () => {
  const t = setup();
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), true);
});

test('a reset reported for an unused window counts once the known window has ended', async () => {
  const t = setup({ providers: ['codex'], defaultProvider: 'codex' });
  t.usage.applyRate(rate(30, t.now() + 60_000));
  assert.equal(await t.k.check('codex'), false);
  t.setNow(t.now() + 61_000);
  // The provider already shows the next window's reset, with nothing used in it.
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS));
  assert.equal(await t.k.check('codex'), true);
  assert.equal(t.sent[0].choice.provider, 'codex');
  assert.equal(t.sent[0].choice.effort, 'low');
});

test('a window shown as 0% with 4:59 left has not started, even with nothing seen before', async () => {
  const t = setup({ providers: ['codex'], defaultProvider: 'codex' });
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS - 60_000));
  assert.equal(await t.k.check('codex'), true);
});

test('a window that is really counting down is left alone, even at 0%', async () => {
  const t = setup();
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS - 10 * 60_000)); // 4:50 left
  assert.equal(await t.k.check('claude'), false);
  assert.equal(t.sent.length, 0);
});

test('a window that still shows 4:59 after the message is tried again after the wait, not every minute', async () => {
  const t = setup({ providers: ['codex'], defaultProvider: 'codex' });
  // A provider that keeps showing a full, unused window: its reset slides along with the clock.
  const slide = () => t.usage.applyRate(rate(0, t.now() + WINDOW_MS));
  slide();
  assert.equal(await t.k.check('codex'), true);
  for (let m = 1; m < 15; m++) {
    t.setNow(t.now() + 60_000);
    slide();
    assert.equal(await t.k.check('codex'), false);
  }
  t.setNow(t.now() + 60_000);
  slide();
  assert.equal(await t.k.check('codex'), true);
  assert.equal(t.sent.length, 2);
});

test('a window the message started, read at 0% for a while, is not sent another', async () => {
  const t = setup();
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), true);
  const reset = t.now() + WINDOW_MS;
  for (let m = 1; m <= 30; m++) {
    t.setNow(t.now() + 60_000);
    t.usage.applyRate(rate(0, reset));
    assert.equal(await t.k.check('claude'), false);
  }
  assert.equal(t.sent.length, 1);
});

test('a window something else just started, still reading 4:59, gets no message', async () => {
  const t = setup();
  t.ran('claude', t.now() - 2 * 60_000); // your own prompt, two minutes ago
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS - 60_000));
  assert.equal(await t.k.check('claude'), false);
  // A run that failed may never have reached the provider, and one on another provider says nothing about this one.
  const u = setup();
  u.ran('claude', u.now() - 60_000, 'error');
  u.ran('codex', u.now() - 60_000);
  u.usage.applyRate(rate(0, u.now() + WINDOW_MS - 60_000));
  assert.equal(await u.k.check('claude'), true);
});

test('off, on API billing, with the week used up or no data: nothing is sent', async () => {
  for (const [over, r] of [
    [{ windowStart: { mode: 'off', goals: [], days: [] } }, rate(0, null)],
    [{ billing: 'api' }, rate(0, null)],
    [{}, rate(0, null, 100)],
    [{}, null],
  ] as const) {
    const t = setup(over as Partial<Settings>);
    if (r) t.usage.applyRate(r);
    assert.equal(await t.k.check('claude'), false);
    assert.equal(t.sent.length, 0);
  }
});

test('a ping that fails waits before trying again', async () => {
  const t = setup({}, false);
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), true);
  assert.equal(await t.k.check('claude'), false);
  t.setNow(t.now() + 16 * 60_000);
  assert.equal(await t.k.check('claude'), true);
  assert.equal(t.sent.length, 2);
});

test('Antigravity is sent its Flash model, which has the 5-hour window, not the default', async () => {
  const t = setup({ providers: ['antigravity'], defaultProvider: 'antigravity' });
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS));
  assert.equal(await t.k.check('antigravity'), true);
  assert.deepEqual([t.sent[0].choice.model, t.sent[0].choice.effort], ['gemini-3.8-flash', 'low']);
  const list = [{ id: 'default', label: 'Default' }, { id: 'gemini-4-argon', label: 'Argon' }];
  assert.equal(cheapest(DEFAULT_SETTINGS, 'antigravity', list).model, 'default'); // no Flash listed: the ladder's bottom rung
});

test('cheapest picks the bottom rung of the other ladders', () => {
  const s = { ...DEFAULT_SETTINGS, codexLadder: [{ model: 'gpt-mini', effort: 'medium' as const }] };
  assert.deepEqual([cheapest(s, 'codex').model, cheapest(s, 'codex').effort], ['gpt-mini', 'low']);
});

// ── on a schedule ─────────────────────────────────────────────────────────────────────────────────────────────────

const H = 3_600_000;
/** A Monday in November 2026, at h:m local time (the zone is set below for these tests). */
const mon = (h: number, m = 0, s = 0) => new Date(2026, 10, 30, h, m, s).getTime();
const every = [0, 1, 2, 3, 4, 5, 6];
const goal = (id: string, at: string, leftMin: number, label = ''): WindowGoal => ({ id, at, leftMin, days: every, label });
const onSchedule = (goals: WindowGoal[], more: Partial<Settings> = {}): Partial<Settings> => ({
  windowStart: { mode: 'schedule', goals, days: [] },
  notifications: { ...DEFAULT_SETTINGS.notifications, usage: true },
  usageAlerts: { ...DEFAULT_SETTINGS.usageAlerts, windowStarted: true, scheduleSlipped: true },
  ...more,
});

test('on a schedule, a reset waits for the next planned start instead of starting a window at once', async () => {
  process.env.TZ = 'America/New_York';
  // 3 h left at 8:00 and a new window at 15:00: after the 11:00 reset nothing fits before 15:00.
  const t = setup(onSchedule([goal('work', '08:00', 180, 'Work'), goal('home', '15:00', 300)]));
  t.setNow(mon(11, 30));
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), false);
  t.setNow(mon(14, 58));
  assert.equal(await t.k.check('claude'), false);
  // A little before 15:00 (a window that starts early ends early), the message goes.
  t.setNow(mon(14, 58, 45));
  assert.equal(await t.k.check('claude'), true);
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].choice.model, 'haiku');
  t.setNow(mon(15, 1));
  assert.equal(await t.k.check('claude'), false);
  assert.equal(t.sent.length, 1);
  assert.equal(t.told.length, 1);
  assert.equal(t.told[0].event, 'start');
  assert.match(t.told[0].body, /New window at 15:00/);
});

test('on a schedule, the windows between goals are started lined up to end on the next one', async () => {
  process.env.TZ = 'America/New_York';
  const t = setup(onSchedule([goal('home', '18:00', 300, 'Home')]));
  t.setNow(mon(12));
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), false); // 12:00–13:00 is spare: the window that ends at 18:00 starts at 13:00
  t.setNow(mon(12, 59));
  assert.equal(await t.k.check('claude'), true);
  assert.match(t.told[0].body, /Lined up so the window for New window at 18:00 \(Home\) starts on time/);
});

test('on a schedule, a goal Clauto was down for is still started a few minutes late, but not once it would run into the next', async () => {
  process.env.TZ = 'America/New_York';
  const late = setup(onSchedule([goal('home', '15:00', 300)]));
  late.setNow(mon(15, 10));
  late.usage.applyRate(rate(0, null));
  assert.equal(await late.k.check('claude'), true);
  const later = setup(onSchedule([goal('home', '15:00', 300)]));
  later.setNow(mon(15, 20));
  later.usage.applyRate(rate(0, null));
  assert.equal(await later.k.check('claude'), false);
});

test('on a schedule, how late a provider’s resets run is learned, and its messages go that much earlier', async () => {
  process.env.TZ = 'America/New_York';
  const t = setup(onSchedule([goal('home', '15:00', 300)]), true, 4 * 60_000);
  t.setNow(mon(14, 59));
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), true);
  assert.equal(t.k.lead('claude'), 4 * 60_000);
  // The next day, the message goes up to 4 minutes (and the usual minute and a half) early.
  const u = setup(onSchedule([goal('home', '15:00', 300)]));
  u.db.setMeta('windowLead', [4 * 60_000, 4 * 60_000, 4 * 60_000]);
  u.setNow(mon(14, 55));
  u.usage.applyRate(rate(0, null));
  assert.equal(await u.k.check('claude'), true);
});

test('a window that runs past a goal is told once; one a few minutes over is not', async () => {
  process.env.TZ = 'America/New_York';
  const t = setup(onSchedule([goal('home', '18:00', 300, 'Home')]));
  t.ran('claude', mon(16)); // your prompt at 16:00 started a window until 21:00
  t.setNow(mon(16, 30));
  t.usage.applyRate(rate(20, mon(21)));
  assert.equal(await t.k.check('claude'), false);
  assert.equal(await t.k.check('claude'), false);
  assert.equal(t.told.length, 1);
  assert.equal(t.told[0].event, 'slip');
  assert.match(t.told[0].body, /with your prompt/);
  assert.match(t.told[0].body, /past your \S+( [AP]M)? window \(New window at 18:00, Home\)/);
  const r = setup(onSchedule([goal('home', '18:00', 300)]));
  r.setNow(mon(16));
  r.usage.applyRate(rate(20, mon(18, 5)));
  await r.k.check('claude');
  assert.equal(r.told.length, 0);
});

test('alerts switched off are not sent, and "right after a reset" keeps working as before', async () => {
  process.env.TZ = 'America/New_York';
  const t = setup(onSchedule([goal('home', '15:00', 300)], { usageAlerts: { ...DEFAULT_SETTINGS.usageAlerts } }));
  t.setNow(mon(14, 59));
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), true);
  assert.equal(t.told.length, 0);
  const r = setup({ windowStart: { mode: 'reset', goals: [goal('home', '15:00', 300)], days: [] } });
  r.setNow(mon(12));
  r.usage.applyRate(rate(0, null));
  assert.equal(await r.k.check('claude'), true); // the goals only count on a schedule
});

test('a window read as unused but with something run on it just now is running', () => {
  process.env.TZ = 'America/New_York';
  const t = setup();
  t.setNow(mon(13, 1));
  t.usage.applyRate(rate(0, mon(18)));
  assert.equal(t.k.endsAt('claude'), null);
  t.ran('claude', mon(13));
  assert.equal(t.k.endsAt('claude'), mon(18));
});
