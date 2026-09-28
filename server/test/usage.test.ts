import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { UsageTracker, WINDOW_MS, WEEK_MS } from '../src/usage/limits.ts';
import { Estimator, features, ridge, priorUnits } from '../src/usage/estimator.ts';
import { choose, complexity, parseTag, pickRung, presetOf, tagOverride, PRESET_DIAL } from '../src/usage/presets.ts';
import { inActiveHours, nextActiveStart } from '../src/autopilot/hours.ts';
import type { RateInfo } from '../src/providers/types.ts';

const tmpDb = () => new Db(join(mkdtempSync(join(tmpdir(), 'clauto-db-')), 'c.db'));

const rate = (w: number, k: number, resets = 1_000_000): RateInfo => ({
  status: 'allowed',
  windowPct: w,
  windowResetsAt: resets,
  weekPct: k,
  weekResetsAt: resets * 10,
});

test('server-reported usage is shown as-is and rolls over after reset', () => {
  let now = 500_000;
  const u = new UsageTracker(tmpDb(), () => now);
  u.recordRun('claude', 0.2, rate(12, 4));
  let s = u.state('claude');
  assert.equal(s.source, 'server');
  assert.equal(s.window.usedPct, 12);
  assert.equal(s.week.usedPct, 4);
  now = 1_000_001;
  s = u.state('claude');
  assert.equal(s.window.usedPct, 0);
  assert.equal(s.week.usedPct, 4);
});

test('the weekly reset is remembered past its time: it rolls on to the same slot next week', () => {
  let now = 500_000;
  const u = new UsageTracker(tmpDb(), () => now);
  u.recordRun('claude', 0.2, rate(12, 90)); // week resets at 10_000_000
  now = 10_000_000 + 2 * WEEK_MS + 5;
  const s = u.state('claude');
  assert.equal(s.week.usedPct, 0);
  assert.equal(s.week.resetsAt, 10_000_000 + 3 * WEEK_MS);
  assert.equal(s.window.resetsAt, null); // the next 5-hour window hasn't started yet
});

test('a limit hit without a reset time waits for the remembered reset of the full window', () => {
  const u = new UsageTracker(tmpDb(), () => 10);
  u.applyRate('claude', { ...rate(40, 100, 5000), status: 'allowed' });
  u.markRateLimited('claude', null);
  assert.equal(u.state('claude').rateLimitedUntil, 50_000); // the week, not the 5-hour window
  const v = new UsageTracker(tmpDb(), () => 10);
  v.applyRate('claude', { ...rate(100, 30, 5000), status: 'allowed' });
  v.markRateLimited('claude', null);
  assert.equal(v.state('claude').rateLimitedUntil, 5000);
});

test('learns the unit→% ratio from utilization moves', () => {
  const u = new UsageTracker(tmpDb(), () => 1);
  assert.equal(u.ratio('claude', 'window').learned, false);
  u.recordRun('claude', 1, rate(10, 1)); // starts the accumulator
  u.recordRun('claude', 1, rate(11, 1)); // +1 < minDelta 2: keep accumulating
  u.recordRun('claude', 1, rate(14, 2)); // +4 over 2 units
  const r = u.ratio('claude', 'window');
  assert.equal(r.learned, true);
  assert.equal(r.value, 2);
  assert.ok(u.state('claude').calibrated);
});

test('local accounting for providers without server data, calibrated by the user', () => {
  let now = 0;
  const u = new UsageTracker(tmpDb(), () => now);
  u.recordRun('antigravity', 0.5, null);
  let s = u.state('antigravity');
  assert.equal(s.source, 'local');
  assert.equal(s.calibrated, false);
  assert.equal(s.window.resetsAt, WINDOW_MS);
  u.calibrate('antigravity', 25, null); // user reads 25% on Antigravity's own screen
  assert.equal(u.state('antigravity').window.usedPct, 25);
  assert.ok(u.state('antigravity').calibrated);
  now = WINDOW_MS + 1;
  assert.equal(u.state('antigravity').window.usedPct, 0);
});

test('hitting the limit locally teaches the cap and sets a reset time', () => {
  const u = new UsageTracker(tmpDb(), () => 1000);
  u.recordRun('antigravity', 2, null);
  u.markRateLimited('antigravity', null);
  assert.equal(u.ratio('antigravity', 'window').value, 50);
  assert.equal(u.state('antigravity').rateLimitedUntil, 1000 + WINDOW_MS);
});

test('rejected rate events set rateLimitedUntil to the reset', () => {
  const u = new UsageTracker(tmpDb(), () => 10);
  u.applyRate('claude', { ...rate(100, 50, 5000), status: 'rejected' });
  assert.equal(u.state('claude').rateLimitedUntil, 5000);
});

test('complexity separates trivial and large prompts', () => {
  const small = complexity('fix typo in README');
  const big = complexity(
    'Refactor the authentication module across src/auth.ts, src/session.ts and src/api.ts to support OAuth, migrate the database schema, and implement integration tests.\n- step one\n- step two\n- step three',
  );
  assert.ok(small < 0.3, `small=${small}`);
  assert.ok(big > 0.6, `big=${big}`);
});

test('a "#model [effort]" tag is found and stripped; unknown tags are left alone', () => {
  const ladder = DEFAULT_SETTINGS.ladders.claude;
  assert.deepEqual(parseTag('Fix the login bug #opus max', ladder), { tag: { model: 'opus', effort: 'max' }, text: 'Fix the login bug' });
  assert.deepEqual(parseTag('#Sonnet refactor auth', ladder), { tag: { model: 'sonnet' }, text: 'refactor auth' });
  assert.deepEqual(parseTag('Title\n\nSee #123, then #haiku.', ladder).tag, { model: 'haiku' });
  assert.equal(parseTag('Close #123 and email#opus', ladder).tag, null);
  assert.equal(parseTag('Try #opus maximum', ladder).tag?.effort, undefined);
  assert.equal(parseTag('Speed up #gemini-3.1-pro-high', DEFAULT_SETTINGS.ladders.antigravity).tag?.model, 'gemini-3.1-pro-high');
});

test('a tag without effort picks among that model\'s rungs', () => {
  const ladder = DEFAULT_SETTINGS.ladders.claude;
  assert.deepEqual(tagOverride(ladder, { model: 'opus', effort: 'low' }, 0.9, 1), { model: 'opus', effort: 'low' });
  assert.equal(tagOverride(ladder, { model: 'opus' }, 0, 0).effort, 'medium');
  assert.equal(tagOverride(ladder, { model: 'opus' }, 1, 1).effort, 'max');
  const c = choose(DEFAULT_SETTINGS, 'claude', 0.1, 'hi', tagOverride(ladder, { model: 'opus', effort: 'max' }, 0.1, 0));
  assert.equal(`${c.model}/${c.effort}`, 'opus/max');
});

test('dial picks cheaper rungs at Low and stronger at Max; manual overrides win', () => {
  const ladder = DEFAULT_SETTINGS.ladders.claude;
  const low = pickRung(ladder, PRESET_DIAL.low, 0.5);
  const max = pickRung(ladder, PRESET_DIAL.max, 0.5);
  assert.equal(low.model, 'haiku');
  assert.equal(max.model, 'opus');
  // Complexity moves within the band but never escapes it.
  assert.equal(pickRung(ladder, PRESET_DIAL.low, 1).model !== 'opus', true);
  assert.equal(presetOf(0.1), 'low');
  assert.equal(presetOf(0.5), 'balanced');
  const c = choose(DEFAULT_SETTINGS, 'claude', 0.1, 'hi', { model: 'sonnet', effort: 'high' });
  assert.equal(c.model, 'sonnet');
  assert.equal(c.effort, 'high');
  assert.ok(c.appendNote.length > 0, 'Low adds the economy note');
  assert.equal(choose(DEFAULT_SETTINGS, 'claude', 0.9, 'hi').appendNote, '');
});

test('ridge recovers a linear relation', () => {
  const X: number[][] = [];
  const y: number[] = [];
  for (let i = 0; i < 50; i++) {
    const a = i / 10;
    X.push([1, a]);
    y.push(2 + 3 * a);
  }
  const w = ridge(X, y, 1e-6);
  assert.ok(Math.abs(w[0] - 2) < 1e-3 && Math.abs(w[1] - 3) < 1e-3, w.join(','));
});

test('estimator uses priors first, then fits real runs', () => {
  const db = tmpDb();
  const u = new UsageTracker(db);
  const est = new Estimator(db, u);
  const choice = choose(DEFAULT_SETTINGS, 'claude', 0.5, 'Add a button');
  const f = features('Add a button', choice, 'prompt');
  const e0 = est.estimate('claude', f);
  assert.equal(e0.basis, 'prior');
  assert.deepEqual(e0.units, priorUnits('claude', f));
  assert.ok(e0.window!.lo < e0.window!.hi);

  const ins = db.sql.prepare(
    `INSERT INTO runs (kind, provider, model, effort, preset, prompt, features, status, started_at, cost_units) VALUES ('prompt','claude','sonnet','medium','balanced','x',?, 'done', 0, ?)`,
  );
  for (let i = 0; i < 20; i++) ins.run(JSON.stringify({ ...f, tokens: 10 + i * 50 }), 0.1 * (1 + (i % 3) * 0.1));
  est.invalidate();
  const e1 = est.estimate('claude', f);
  assert.equal(e1.basis, 'model');
  assert.equal(e1.samples, 20);
  assert.ok(e1.units.mid > 0.07 && e1.units.mid < 0.15, `mid=${e1.units.mid}`);
  assert.ok(e1.units.lo < e1.units.mid && e1.units.mid < e1.units.hi);
});

test('active hours wrap past midnight', () => {
  const ah = { enabled: true, start: '23:00', end: '07:00' };
  const at = (h: number, m = 0) => new Date(2026, 8, 27, h, m);
  assert.equal(inActiveHours(ah, at(23, 30)), true);
  assert.equal(inActiveHours(ah, at(3)), true);
  assert.equal(inActiveHours(ah, at(12)), false);
  assert.equal(inActiveHours({ ...ah, enabled: false }, at(12)), true);
  assert.equal(new Date(nextActiveStart(ah, at(12))).getHours(), 23);
});
