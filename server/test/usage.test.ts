import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { UsageTracker, WINDOW_MS, WEEK_MS } from '../src/usage/limits.ts';
import { Estimator, features, ridge, priorUnits, weight, mainModel } from '../src/usage/estimator.ts';
import { autoFloor, autoRung, cardComplexity, choose, complexity, isAuto, parseTag, pickRung, presetOf, tagOverride, PRESET_DIAL } from '../src/usage/presets.ts';
import { inActiveHours, nextActiveStart, nextMidnight } from '../src/autopilot/hours.ts';
import { Autopilot } from '../src/autopilot/loop.ts';
import type { Ctx } from '../src/autopilot/task.ts';
import { lean, relCost } from '../src/usage/lean.ts';
import { LocalSpend, messageUnits } from '../src/usage/spend.ts';
import { Calibrator } from '../src/usage/calibrate.ts';
import { AUTOPILOT_EFFORTS, type AutopilotEffort, type CardView, type Effort, type Project, type Rung, type Settings } from '../../shared/types.ts';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { apportion, evenWeek, planDays, setDayShare, weekCapToday } from '../../shared/limits.ts';
import { parseUsage } from '../src/claude/usage-api.ts';
import type { RateInfo } from '../src/claude/types.ts';

const tmpDb = () => new Db(join(mkdtempSync(join(tmpdir(), 'clauto-db-')), 'c.db'));

/** What an Autopilot needs to size and plan cards, without the boards, CLIs and git it needs to run them. */
const autopilotCtx = (db: Db, settings: () => Settings = () => DEFAULT_SETTINGS) => {
  const usage = new UsageTracker(db);
  return { db, settings, usage, estimator: new Estimator(db, usage), calibrator: new Calibrator(db, settings), runner: { usageFor: () => usage } } as unknown as Ctx;
};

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
  u.recordRun(0.2, rate(12, 4));
  let s = u.state();
  assert.equal(s.source, 'server');
  assert.equal(s.window.usedPct, 12);
  assert.equal(s.week.usedPct, 4);
  now = 1_000_001;
  s = u.state();
  assert.equal(s.window.usedPct, 0);
  assert.equal(s.week.usedPct, 4);
});

test('the weekly reset is remembered past its time: it rolls on to the same slot next week', () => {
  let now = 500_000;
  const u = new UsageTracker(tmpDb(), () => now);
  u.recordRun(0.2, rate(12, 90)); // week resets at 10_000_000
  now = 10_000_000 + 2 * WEEK_MS + 5;
  const s = u.state();
  assert.equal(s.week.usedPct, 0);
  assert.equal(s.week.resetsAt, 10_000_000 + 3 * WEEK_MS);
  assert.equal(s.window.resetsAt, null); // the next 5-hour window hasn't started yet
});

test('a limit hit without a reset time waits for the remembered reset of the full window', () => {
  const u = new UsageTracker(tmpDb(), () => 10);
  u.applyRate({ ...rate(40, 100, 5000), status: 'allowed' });
  u.markRateLimited(null);
  assert.equal(u.state().rateLimitedUntil, 50_000); // the week, not the 5-hour window
  const v = new UsageTracker(tmpDb(), () => 10);
  v.applyRate({ ...rate(100, 30, 5000), status: 'allowed' });
  v.markRateLimited(null);
  assert.equal(v.state().rateLimitedUntil, 5000);
});

test('with API billing, usage is spend against the budgets and ignores plan limits', () => {
  let now = 1000;
  let api = true;
  const u = new UsageTracker(tmpDb(), () => now, () => (api ? { windowUsd: 5, weekUsd: 40 } : null));
  const r = u.recordRun(1, rate(70, 50));
  assert.deepEqual(r, { window: 20, week: 2.5 });
  let s = u.state();
  assert.equal(s.source, 'api');
  assert.equal(s.window.usedPct, 20);
  assert.equal(s.week.usedPct, 2.5);
  assert.equal(s.window.resetsAt, 1000 + WINDOW_MS);
  assert.deepEqual(s.spentUsd, { window: 1, week: 1 });
  assert.deepEqual(u.ratio('window'), { value: 20, learned: true });

  now += WINDOW_MS;
  s = u.state();
  assert.equal(s.window.usedPct, 0);
  assert.equal(s.week.usedPct, 2.5);

  // A 429 on the API is a per-minute limit.
  u.markRateLimited(null);
  assert.equal(u.state().rateLimitedUntil, now + 60_000);

  // Back on the plan, API spend and plan limits stay apart.
  api = false;
  u.recordRun(0.5, rate(12, 4, now + WINDOW_MS));
  s = u.state();
  assert.equal(s.source, 'server');
  assert.equal(s.window.usedPct, 12);
  assert.equal(s.spentUsd, null);
});

test('learns the unit→% ratio from utilization moves', () => {
  const u = new UsageTracker(tmpDb(), () => 1);
  assert.equal(u.ratio('window').learned, false);
  u.recordRun(0.1, rate(10, 1)); // starts the stretch
  u.recordRun(0.5, rate(12, 1)); // 0.5 units × prior 2.5 is under 3 points: keep going
  u.recordRun(1, rate(16, 2)); // 1.5 units moved the window 6 points
  const r = u.ratio('window');
  assert.equal(r.learned, true);
  assert.equal(r.value, 4);
  assert.ok(u.state().calibrated);
});

test('usage from outside Clauto does not inflate the ratio', () => {
  const u = new UsageTracker(tmpDb(), () => 1);
  u.recordRun(0.01, rate(1, 1));
  // Tiny runs while the user works in the CLI: the window jumps, but Clauto spent little.
  for (let p = 6; p <= 26; p += 5) u.recordRun(0.01, rate(p, 1));
  assert.equal(u.ratio('window').learned, false);
  // Stretches at 3 %/unit, some inflated by outside use.
  let pct = 26;
  for (let i = 0; i < 12; i++) {
    pct += 3 + (i % 3 === 0 ? 5 : 0);
    u.recordRun(1, rate(pct, 1));
  }
  const r = u.ratio('window').value;
  assert.ok(r >= 2.5 && r <= 3.5, `ratio=${r}`);
  assert.ok(u.ratio('week').value <= r);
});

test('a transcript message is priced the way Claude Code prices a run', () => {
  // The usage of the recorded Haiku run in fixtures/claude-stream.jsonl, which reported total_cost_usd 0.0196896.
  const usage = { input_tokens: 10, output_tokens: 43, cache_read_input_tokens: 12306, cache_creation_input_tokens: 9117, cache_creation: { ephemeral_1h_input_tokens: 9117, ephemeral_5m_input_tokens: 0 } };
  assert.ok(Math.abs(messageUnits('claude-haiku-4-5-20251001', usage) - 0.0196896) < 1e-9);
  // Opus 5.5 reads its cache at 0.05× its input price ($0.20 on $4), and fast mode costs twice as much.
  assert.ok(Math.abs(messageUnits('claude-opus-5-5', { cache_read_input_tokens: 1e6 }) - 0.2) < 1e-9);
  assert.ok(Math.abs(messageUnits('claude-opus-5-5', { output_tokens: 1e6, speed: 'fast' }) - 40) < 1e-9);
});

test('local spend reads only what transcripts appended, counting each message once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-spend-'));
  mkdirSync(join(dir, 'proj', 'sess', 'subagents'), { recursive: true });
  const now = Date.parse('2026-10-02T12:00:00Z');
  const line = (id: string, at: string, output: number, model = 'claude-sonnet-5-5') =>
    JSON.stringify({ type: 'assistant', timestamp: at, requestId: `req-${id}`, message: { id, model, usage: { output_tokens: output } } }) + '\n';
  const main = join(dir, 'proj', 's.jsonl');
  // One message written per content block, the last carrying the full usage; a synthetic one costs nothing.
  writeFileSync(main, line('a', '2026-10-02T10:00:00Z', 50_000) + line('a', '2026-10-02T10:00:00Z', 100_000) + line('x', '2026-10-02T10:00:00Z', 1e6, '<synthetic>'));
  writeFileSync(join(dir, 'proj', 'sess', 'subagents', 'agent-1.jsonl'), line('b', '2026-10-02T11:00:00Z', 100_000, 'claude-haiku-4-5'));
  // A week old: outside what is kept.
  writeFileSync(join(dir, 'proj', 'old.jsonl'), line('c', '2026-09-20T11:00:00Z', 100_000));
  const s = new LocalSpend(dir, () => now);
  await s.refresh();
  const sonnet = (2 * 5 * 100_000) / 1e6;
  const haiku = (1 * 5 * 100_000) / 1e6;
  assert.ok(Math.abs(s.between(0, now) - (sonnet + haiku)) < 1e-9);
  assert.ok(Math.abs(s.between(Date.parse('2026-10-02T10:30:00Z'), now) - haiku) < 1e-9);
  // A half-written line waits for the rest; the same message seen again in a resumed session counts once.
  appendFileSync(main, line('a', '2026-10-02T10:00:00Z', 100_000) + line('d', '2026-10-02T11:30:00Z', 100_000).slice(0, 40));
  await s.refresh();
  assert.ok(Math.abs(s.between(0, now) - (sonnet + haiku)) < 1e-9);
  appendFileSync(main, line('d', '2026-10-02T11:30:00Z', 100_000).slice(40));
  await s.refresh();
  assert.ok(Math.abs(s.between(0, now) - (2 * sonnet + haiku)) < 1e-9);
});

test('with the machine spend readable, every usage poll teaches the ratio, the user\'s own sessions included', () => {
  let now = 1000;
  const spent: { t: number; units: number }[] = [];
  const meter = { available: true, refresh: async () => {}, between: (a: number, b: number) => spent.filter((e) => e.t > a && e.t <= b).reduce((s, e) => s + e.units, 0) };
  const u = new UsageTracker(tmpDb(), () => now, () => null, meter);
  // Claude reports the same reset a few milliseconds apart from one reading to the next.
  const poll = (w: number, jitter: number) => u.applyRate({ ...rate(w, 1, 5_000_000 + jitter) });
  poll(10, 0);
  // Clauto's run costs 0.2, the user's own session 1.8: the window moves 4 points for 2 units.
  for (let i = 1; i <= 4; i++) {
    now += 300_000;
    spent.push({ t: now - 1, units: 0.5 });
    poll(10 + i, i * 7);
  }
  const r = u.ratio('window');
  assert.equal(r.learned, true);
  assert.equal(r.value, 2);
  // A run's own reading doesn't teach anything while polls do: it can't be lined up with the spend before it.
  u.recordRun(0.1, rate(40, 1, 5_000_000));
  assert.equal(u.ratio('window').value, 2);
});

test('each kind of run learns its own cost, so idea runs do not inflate what a prompt is expected to cost', () => {
  const db = tmpDb();
  const est = new Estimator(db, new UsageTracker(db));
  const choice = choose(DEFAULT_SETTINGS, 0.5, 'Add a button');
  const prompt = features('Add a button', choice, 'prompt');
  const ideas = features('Add a button', choice, 'ideas');
  assert.ok(priorUnits(ideas).mid > priorUnits(prompt).mid);
  const before = est.estimate(prompt).units.mid;
  const insert = db.sql.prepare(
    `INSERT INTO runs (kind, model, effort, preset, prompt, features, status, started_at, cost_units) VALUES (?, ?, ?, 'balanced', 'x', ?, 'done', 0, ?)`,
  );
  for (let i = 0; i < 20; i++) insert.run('ideas', choice.model, choice.effort, JSON.stringify(ideas), priorUnits(ideas).mid * 4);
  est.invalidate();
  const ideasMoved = est.estimate(ideas).units.mid / priorUnits(ideas).mid;
  const promptMoved = est.estimate(prompt).units.mid / before;
  assert.ok(ideasMoved > 3, `ideas ×${ideasMoved}`);
  // Some of it is shared (the machine or the plan may simply cost more), most of it stays with the kind.
  assert.ok(promptMoved > 1 && Math.log(promptMoved) < Math.log(ideasMoved) / 2, `prompt ×${promptMoved}`);
});

test('ratios learned the old way are dropped', () => {
  const db = tmpDb();
  db.setMeta('usage', { source: 'server', ratio: { window: 2009, week: 282 }, learned: { window: 2, week: 2 } });
  const u = new UsageTracker(db, () => 1);
  assert.deepEqual(u.ratio('window'), { value: 2.5, learned: false });
  assert.equal(u.state().source, 'server');
});

test('local accounting before the CLI reports limits, calibrated by the user', () => {
  let now = 0;
  const u = new UsageTracker(tmpDb(), () => now);
  u.recordRun(0.5, null);
  let s = u.state();
  assert.equal(s.source, 'local');
  assert.equal(s.calibrated, false);
  assert.equal(s.window.resetsAt, WINDOW_MS);
  u.calibrate(25, null); // user reads 25% on Claude's own usage screen
  assert.equal(u.state().window.usedPct, 25);
  assert.ok(u.state().calibrated);
  now = WINDOW_MS + 1;
  assert.equal(u.state().window.usedPct, 0);
});

test('hitting the limit locally teaches the cap and sets a reset time', () => {
  const u = new UsageTracker(tmpDb(), () => 1000);
  u.recordRun(2, null);
  u.markRateLimited(null);
  assert.equal(u.ratio('window').value, 50);
  assert.equal(u.state().rateLimitedUntil, 1000 + WINDOW_MS);
});

test('rejected rate events set rateLimitedUntil to the reset', () => {
  const u = new UsageTracker(tmpDb(), () => 10);
  u.applyRate({ ...rate(100, 50, 5000), status: 'rejected' });
  assert.equal(u.state().rateLimitedUntil, 5000);
  // A full week waits for the weekly reset, not the nearer 5-hour one.
  u.applyRate({ ...rate(40, 100, 5000), status: 'rejected' });
  assert.equal(u.state().rateLimitedUntil, 50_000);
  // A usage report under the limits lifts the wait.
  u.applyRate(rate(0, 20, 5000));
  assert.equal(u.state().rateLimitedUntil, null);
});

test("Claude's usage report is read as percentages with reset times", () => {
  const win = (utilization: number, resets_at: string | null) => ({ utilization, resets_at, limit_dollars: null });
  const r = parseUsage({
    five_hour: win(9, '2026-09-30T09:59:59.565648+00:00'),
    seven_day: win(27.04, '2026-10-02T07:59:59+00:00'),
    seven_day_opus: null,
    extra_usage: { is_enabled: false },
  });
  assert.deepEqual(r, {
    status: 'allowed',
    windowPct: 9,
    windowResetsAt: Date.parse('2026-09-30T09:59:59.565Z'),
    weekPct: 27,
    weekResetsAt: Date.parse('2026-10-02T07:59:59Z'),
  });
  // A used-up per-model limit blocks runs too, unless extra usage carries on past it.
  const full = { five_hour: win(10, null), seven_day: win(50, null), seven_day_opus: win(100, '2026-10-02T07:59:59Z') };
  assert.equal(parseUsage(full)?.status, 'rejected');
  assert.equal(parseUsage({ ...full, extra_usage: { is_enabled: true, spend_limit_reached: false } })?.status, 'allowed');
  assert.equal(parseUsage({ error: 'nope' }), null);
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
  const ladder = DEFAULT_SETTINGS.ladder;
  assert.deepEqual(parseTag('Fix the login bug #opus max', ladder), { tag: { model: 'opus', effort: 'max' }, text: 'Fix the login bug' });
  assert.deepEqual(parseTag('#Sonnet refactor auth', ladder), { tag: { model: 'sonnet' }, text: 'refactor auth' });
  assert.deepEqual(parseTag('Title\n\nSee #123, then #haiku.', ladder).tag, { model: 'haiku' });
  assert.equal(parseTag('Close #123 and email#opus', ladder).tag, null);
  assert.equal(parseTag('Try #opus maximum', ladder).tag?.effort, undefined);
  assert.equal(parseTag('Speed up #claude-sonnet-4.5', [{ model: 'claude-sonnet-4.5', effort: 'high' }]).tag?.model, 'claude-sonnet-4.5');
  // Any Claude model counts, on the ladder or not, and so do the other ways of writing the effort.
  assert.deepEqual(parseTag('Port it #fable high', ladder).tag, { model: 'fable', effort: 'high' });
  assert.deepEqual(parseTag('Port it #claude-opus-5-5 xhigh', ladder).tag, { model: 'claude-opus-5-5', effort: 'xhigh' });
  assert.deepEqual(parseTag('Port it #opus[1m]', ladder).tag, { model: 'opus[1m]' });
  for (const t of ['#opus/max', '#opus:max', '#opus-max', '#opus_max', '#{opus max}', '#{{opus max}}', '#{{ Opus max }}']) {
    assert.deepEqual(parseTag(`Fix the login bug ${t}`, ladder), { tag: { model: 'opus', effort: 'max' }, text: 'Fix the login bug' }, t);
  }
  assert.equal(parseTag('Fix #bug and #{{opus max}', ladder).tag, null);
  assert.deepEqual(parseTag('wheels that you scroll through #opus_medium', ladder), { tag: { model: 'opus', effort: 'medium' }, text: 'wheels that you scroll through' });
});

test('a tag without effort picks among that model\'s rungs', () => {
  const ladder = DEFAULT_SETTINGS.ladder;
  assert.deepEqual(tagOverride(ladder, { model: 'opus', effort: 'low' }, 0.9, 1), { model: 'opus', effort: 'low' });
  assert.equal(tagOverride(ladder, { model: 'opus' }, 0, 0).effort, 'medium');
  assert.equal(tagOverride(ladder, { model: 'opus' }, 1, 1).effort, 'max');
  const c = choose(DEFAULT_SETTINGS, 0.1, 'hi', tagOverride(ladder, { model: 'opus', effort: 'max' }, 0.1, 0));
  assert.equal(`${c.model}/${c.effort}`, 'opus/max');
  // A model that is not on the ladder still runs, with an effort from its family or the whole ladder.
  assert.deepEqual(tagOverride(ladder, { model: 'claude-opus-5-5' }, 1, 1), { model: 'claude-opus-5-5', effort: 'max' });
  assert.equal(tagOverride(ladder, { model: 'fable' }, 0.5, 0.5, true).model, 'fable');
});

test('dial picks cheaper rungs at Low and stronger at Max; manual overrides win', () => {
  const ladder = DEFAULT_SETTINGS.ladder;
  const low = pickRung(ladder, PRESET_DIAL.low, 0.5);
  const max = pickRung(ladder, PRESET_DIAL.max, 0.5);
  assert.equal(low.model, 'haiku');
  assert.equal(max.model, 'opus');
  // Complexity moves within the band but never escapes it.
  assert.equal(pickRung(ladder, PRESET_DIAL.low, 1).model !== 'opus', true);
  assert.equal(presetOf(0.1), 'low');
  assert.equal(presetOf(0.5), 'balanced');
  const c = choose(DEFAULT_SETTINGS, 0.1, 'hi', { model: 'sonnet', effort: 'high' });
  assert.equal(c.model, 'sonnet');
  assert.equal(c.effort, 'high');
  assert.ok(c.appendNote.length > 0, 'Low adds the economy note');
  assert.equal(choose(DEFAULT_SETTINGS, 0.9, 'hi').appendNote, '');
});

test('Auto picks what does the card best: from the first rung above Haiku up to the strongest', () => {
  const ladder = DEFAULT_SETTINGS.ladder;
  assert.ok(isAuto(PRESET_DIAL.balanced) && !isAuto(PRESET_DIAL.low) && !isAuto(PRESET_DIAL.max));
  assert.deepEqual(autoRung(ladder, 0.5, 0), ladder[autoFloor(ladder)]);
  assert.equal(ladder[autoFloor(ladder)].model, 'sonnet');
  assert.deepEqual(autoRung(ladder, 0.5, 1), ladder[ladder.length - 1]);
  // A short prompt that says little runs cheap: a card is sized as work instead (see sizeCard).
  assert.deepEqual(choose(DEFAULT_SETTINGS, 0.5, 'Fix the login bug', {}, true).model, 'sonnet');
  // Beyond the ±25% band the plain dial would allow.
  assert.equal(pickRung(ladder, 0.5, 1).effort !== 'max', true);
  const small = choose(DEFAULT_SETTINGS, 0.5, 'Fix a typo in the README', {}, true);
  const big = choose(
    DEFAULT_SETTINGS,
    0.5,
    'Refactor the whole auth flow across server/src/auth.ts, server/src/app.ts and web/src/lib/api.ts, migrate sessions to the new store, and debug the race condition in token refresh.',
    {},
    true,
  );
  assert.equal(`${small.model}/${small.effort}`, 'sonnet/low');
  assert.equal(big.model, 'opus');
  assert.equal(tagOverride(ladder, { model: 'opus' }, 0.5, 1, true).effort, 'max');
});

test('a card is sized as work, so a one-line feature is not mistaken for a trivial prompt', () => {
  const ladder = DEFAULT_SETTINGS.ladder;
  const auto = (card: string) => {
    const r = autoRung(ladder, PRESET_DIAL.balanced, cardComplexity(card));
    return `${r.model}/${r.effort}`;
  };
  // Typo-sized wording runs on the bottom of the ladder above Haiku.
  for (const card of ['Fix a typo in README.md', 'Rename the export button', 'Bump the version']) assert.equal(auto(card), 'sonnet/low', card);
  // A one-line feature reads as a short prompt (it used to land on opus/medium), but it's a whole change to make.
  const feature = 'Filter rework: add a new filter that chooses the main ranking system. It should be either by time or by number of plays';
  assert.ok(complexity(feature) < 0.3 && cardComplexity(feature) > 0.5);
  assert.equal(auto(feature), 'opus/high');
  assert.equal(auto('Adding local database that saves the data but resets fully when new data is put in'), 'opus/medium');
  // A change that reaches everywhere climbs to opus/high, and so does a card with steps and files: only the biggest cards go past it.
  assert.equal(auto('Add numbers to the left of the lists everywhere (top tracks, artists, albums, podcasts). Should consider every list'), 'opus/high');
  const detailed = 'Add CSV export\n\n- pick columns\n- choose delimiter\n- remember the last choice\n- export the filtered rows only\n\nFrom the toolbar and every table\'s menu, see src/export.ts and src/table.ts.';
  assert.ok(cardComplexity(detailed) > cardComplexity(feature));
  assert.equal(auto(detailed), 'opus/high');
});

test('ridge recovers a linear relation', () => {
  const X: number[][] = [];
  const y: number[] = [];
  for (let i = 0; i < 50; i++) {
    const a = i / 10;
    X.push([1, a]);
    y.push(2 + 3 * a);
  }
  const { w } = ridge(X, y, 1e-6);
  assert.ok(Math.abs(w[0] - 2) < 1e-3 && Math.abs(w[1] - 3) < 1e-3, w.join(','));
});

const insertRun = (db: Db, f: object, cost: number, model = 'sonnet', effort = 'medium', models: Record<string, number> | null = null) =>
  db.sql
    .prepare(
      `INSERT INTO runs (kind, model, effort, preset, prompt, features, status, started_at, cost_units, models) VALUES ('prompt',?,?,'balanced','x',?, 'done', 0, ?, ?)`,
    )
    .run(model, effort, JSON.stringify(f), cost, models ? JSON.stringify(models) : null);

test('estimator uses priors first and learns from the very first run', () => {
  const db = tmpDb();
  const est = new Estimator(db, new UsageTracker(db));
  const choice = choose(DEFAULT_SETTINGS, 0.5, 'Add a button');
  const f = features('Add a button', choice, 'prompt');
  const e0 = est.estimate(f);
  assert.equal(e0.basis, 'prior');
  assert.deepEqual(e0.units, priorUnits(f));
  assert.ok(e0.window!.lo < e0.window!.hi);

  const actual = e0.units.mid * 5;
  insertRun(db, f, actual, choice.model, choice.effort);
  est.invalidate();
  const e1 = est.estimate(f);
  assert.equal(e1.basis, 'model');
  assert.equal(e1.samples, 1);
  assert.ok(e1.units.mid > e0.units.mid * 1.5 && e1.units.mid < actual, `mid=${e1.units.mid}`);

  for (let i = 0; i < 9; i++) insertRun(db, f, actual, choice.model, choice.effort);
  est.invalidate();
  const e10 = est.estimate(f);
  assert.ok(e10.units.mid > actual * 0.8 && e10.units.mid < actual * 1.05, `mid=${e10.units.mid}`);
  // Consistent runs narrow the range.
  assert.ok(e10.units.hi / e10.units.lo < e0.units.hi / e0.units.lo);
});

test('estimator learns each model separately and its range covers most runs', () => {
  const db = tmpDb();
  const est = new Estimator(db, new UsageTracker(db));
  const at = (model: string, effort: 'low' | 'medium', prompt: string) =>
    features(prompt, { model, effort, appendNote: '', complexity: complexity(prompt), preset: 'balanced' }, 'prompt');
  // Deterministic noise of about ±40%.
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.8;
  const truth = (m: string) => (m === 'haiku' ? 0.05 : 0.4);
  for (let i = 0; i < 60; i++) {
    const m = i % 2 ? 'haiku' : 'sonnet';
    const prompt = 'x'.repeat(40 + i * 20);
    insertRun(db, at(m, 'low', prompt), truth(m) * Math.exp(noise()), m, 'low');
  }
  est.invalidate();
  const h = est.estimate(at('haiku', 'low', 'x'.repeat(400)));
  const s = est.estimate(at('sonnet', 'low', 'x'.repeat(400)));
  assert.ok(Math.abs(Math.log(h.units.mid / 0.05)) < 0.25, `haiku mid=${h.units.mid}`);
  assert.ok(Math.abs(Math.log(s.units.mid / 0.4)) < 0.25, `sonnet mid=${s.units.mid}`);
  let inside = 0;
  for (let i = 0; i < 100; i++) {
    const c = 0.4 * Math.exp(noise());
    if (c >= s.units.lo && c <= s.units.hi) inside++;
  }
  assert.ok(inside >= 75, `inside=${inside}`);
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

test("the days of the plan add up to the weekly cap: setting one moves the others in proportion", () => {
  const week = [10, 10, 10, 10, 10, 15, 15]; // % of the week, adding up to an 80% cap
  const sum = (d: number[]) => d.reduce((a, b) => a + b, 0);
  // Monday to 24%: the 70 the others had becomes 56, each keeping its part of it.
  const up = setDayShare(week, 0, 24, 80);
  assert.deepEqual(up, [24, 8, 8, 8, 8, 12, 12]);
  assert.equal(sum(up), 80);
  // A day with nothing keeps nothing.
  assert.deepEqual(setDayShare([0, 0, 0, 0, 0, 40, 40], 5, 60, 80), [0, 0, 0, 0, 0, 60, 20]);
  // All of it on one day, then back: with nothing left between them, the others split it evenly.
  assert.deepEqual(setDayShare(week, 2, 80, 80), [0, 0, 80, 0, 0, 0, 0]);
  assert.deepEqual(setDayShare([0, 0, 80, 0, 0, 0, 0], 2, 38, 80), [7, 7, 38, 7, 7, 7, 7]);
  // Whole percentages, from none to the whole cap.
  assert.deepEqual(setDayShare(week, 6, 95, 80), [0, 0, 0, 0, 0, 0, 80]);
  assert.equal(sum(setDayShare(week, 3, -5, 80)), 80);
  assert.equal(setDayShare(week, 3, 22.6, 80)[3], 23);
  // A plan fitted to its cap keeps its proportions: days given as shares of the cap (adding up to 100) included.
  assert.deepEqual(evenWeek(80), [11, 11, 11, 11, 12, 12, 12]);
  assert.deepEqual(planDays([10, 10, 15, 15, 15, 20, 15], 80), [8, 8, 12, 12, 12, 16, 12]);
  assert.deepEqual(planDays(week, 80), week);
  assert.deepEqual(planDays([1, 2], 50), evenWeek(50));
  // Whole numbers that add up exactly, with ties going to the later days.
  assert.deepEqual(apportion([1, 1, 1, 1, 1, 1, 1], 100), [14, 14, 14, 14, 14, 15, 15]);
  assert.deepEqual(apportion([0, 0, 0], 10), [3, 3, 4]);
  assert.deepEqual(apportion([5, 0, 5], 0), [0, 0, 0]);
});

test("planned by day, the weekly cap allows each day's share plus what earlier days left", () => {
  const day = (d: number) => new Date(2026, 8, 27 + d, 15); // 28 Sep 2026 is a Monday
  const s = { weeklyCapPct: 80, weeklyRamp: true, weeklyDays: [10, 10, 15, 15, 15, 20, 15] };
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((d) => weekCapToday(s, day(d))), [8, 16, 28, 40, 52, 68, 80]);
  assert.equal(weekCapToday({ ...s, weeklyRamp: false }, day(1)), 80);
  // Days as % of the week, adding up to the cap, are the limit as they are.
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((d) => weekCapToday({ ...s, weeklyDays: [10, 10, 10, 10, 10, 15, 15] }, day(d))), [10, 20, 30, 40, 50, 65, 80]);
  // A day with no share adds nothing; days that don't add up to the cap count as their proportions of it.
  assert.equal(weekCapToday({ ...s, weeklyDays: [0, 0, 0, 0, 0, 50, 50] }, day(3)), 0);
  assert.equal(weekCapToday({ ...s, weeklyDays: [60, 60, 0, 0, 0, 0, 0] }, day(2)), 80);
  const mid = new Date(nextMidnight(day(1)));
  assert.deepEqual([mid.getDate(), mid.getHours(), mid.getMinutes()], [29, 0, 0]);
});

const pick = (model: string, effort: 'low' | 'medium' | 'high' = 'high', prompt = 'Fix the failing login test') =>
  features(prompt, { model, effort, appendNote: '', complexity: complexity(prompt), preset: 'balanced' }, 'prompt');

test('each model is priced by what it costs: Haiku < Sonnet < Opus < Fable', () => {
  const mid = (m: string) => priorUnits(pick(m)).mid;
  assert.ok(mid('haiku') < mid('sonnet') && mid('sonnet') < mid('opus') && mid('opus') < mid('fable'));
  assert.equal(weight('fable') / weight('opus'), 2.5); // $10 vs $4 per MTok
  assert.equal(weight('claude-opus-5'), weight('claude-opus-5-5') * 1.25); // $5 vs $4
  assert.equal(weight('claude-sonnet-4-6'), weight('claude-sonnet-5') * 1.5); // $3 vs $2
  // Haiku has no effort setting.
  assert.equal(priorUnits(pick('haiku', 'low')).mid, priorUnits(pick('haiku', 'high')).mid);
});

test('a run on one model moves the estimate for every model, in proportion to price', () => {
  const db = tmpDb();
  const est = new Estimator(db, new UsageTracker(db));
  const before = { sonnet: est.estimate(pick('sonnet'), 'sonnet').units.mid, fable: est.estimate(pick('fable'), 'fable').units.mid };
  for (let i = 0; i < 5; i++) insertRun(db, pick('sonnet'), before.sonnet * 3, 'sonnet', 'high');
  est.invalidate();
  const fable = est.estimate(pick('fable'), 'fable').units.mid;
  assert.ok(fable > before.fable * 1.5, `fable ${before.fable} → ${fable}`);
});

test('subagents on other models count toward the run but not toward which model it ran as', () => {
  assert.equal(mainModel('opus', { 'claude-opus-5-5': 1.2, 'claude-haiku-4-5': 0.3 }), 'claude-opus-5-5');
  assert.equal(mainModel('opus', null), 'opus');
  // An alias is priced as whatever it last ran as.
  const db = tmpDb();
  const est = new Estimator(db, new UsageTracker(db));
  assert.equal(est.resolve('opus'), 'opus');
  insertRun(db, pick('opus'), 0.5, 'opus', 'high', { 'claude-opus-5': 0.45, 'claude-haiku-4-5': 0.05 });
  assert.equal(est.resolve('opus'), 'claude-opus-5');
});

const rung = (model: string, effort: Effort) => ({ model, effort });

test('autopilot effort leans on what Auto picks for the card: a card that needs Opus stays on Opus', () => {
  const ladder = DEFAULT_SETTINGS.ladder;
  // What Auto picks across card sizes on the default ladder, and what each setting makes of it.
  const table: [Rung, Record<Exclude<AutopilotEffort, 'auto'>, Rung>][] = [
    [rung('sonnet', 'high'), { fastest: rung('sonnet', 'low'), fast: rung('sonnet', 'low'), thorough: rung('sonnet', 'xhigh'), max: rung('opus', 'medium') }],
    [rung('opus', 'medium'), { fastest: rung('sonnet', 'low'), fast: rung('sonnet', 'high'), thorough: rung('opus', 'high'), max: rung('opus', 'xhigh') }],
    [rung('opus', 'high'), { fastest: rung('sonnet', 'medium'), fast: rung('opus', 'low'), thorough: rung('opus', 'xhigh'), max: rung('opus', 'max') }],
    [rung('opus', 'max'), { fastest: rung('opus', 'low'), fast: rung('opus', 'medium'), thorough: rung('opus', 'max'), max: rung('opus', 'max') }],
  ];
  for (const [base, want] of table) {
    assert.deepEqual(lean(ladder, base, 'auto', false), base);
    for (const [effort, r] of Object.entries(want)) {
      assert.deepEqual({ ...lean(ladder, base, effort as AutopilotEffort, false) }, r, `${effort} on ${base.model} ${base.effort}`);
    }
  }
  // Every step spends at least as much as the one below it, for every card.
  for (const base of ladder) {
    const costs = AUTOPILOT_EFFORTS.map((e) => relCost(lean(ladder, base, e, false)));
    assert.deepEqual(costs, [...costs].sort((a, b) => a - b), `${base.model} ${base.effort}: ${costs}`);
  }
  // A pinned or tagged model stays at any setting; Haiku has no effort to turn.
  assert.deepEqual({ ...lean(ladder, rung('fable', 'high'), 'fastest', true) }, rung('fable', 'low'));
  assert.deepEqual(lean(ladder, rung('haiku', 'low'), 'fast', false), rung('haiku', 'low'));
});

test('autopilot effort: Auto follows the project, the other settings lean each card from there', () => {
  const db = tmpDb();
  const ctx = () => autopilotCtx(db);
  const ap = new Autopilot(ctx());
  const project = (extra: Partial<Project> = {}) => ({ id: 1, dial: PRESET_DIAL.balanced, model: undefined, effort: undefined, ...extra }) as Project;
  const card = (title: string): CardView => ({ id: null, title, body: '', checked: false });
  const choiceFor = (p: Project, title: string) => ap.plan(p, '', card(title), 'claude').choice;
  const small = 'Fix a typo in README.md';
  const big = 'Refactor the whole sync engine end-to-end: redesign the storage layer, migrate the schema, and optimize performance across every module.';

  assert.equal(ap.status.effort, 'auto');
  const auto = choiceFor(project(), small);
  assert.deepEqual(auto, { ...choose(DEFAULT_SETTINGS, PRESET_DIAL.balanced, small, { model: undefined, effort: undefined }, true, cardComplexity(small)), provider: 'claude' });
  // Auto keeps a project's own pin.
  assert.deepEqual(choiceFor(project({ model: 'opus', effort: 'high' }), small), { ...auto, model: 'opus', effort: 'high' });
  const autoBig = choiceFor(project(), big);
  assert.equal(autoBig.model, 'opus');

  ap.setEffort('fast');
  const fast = choiceFor(project(), small);
  assert.equal(fast.preset, 'low');
  assert.equal(fast.appendNote, DEFAULT_SETTINGS.economyNote);
  assert.ok(relCost(fast) <= relCost(auto), 'a typo already runs on the cheapest rung');
  assert.ok(relCost(choiceFor(project(), 'Add comment support to the editor')) < relCost({ model: 'opus', effort: 'medium' }));
  assert.equal(choiceFor(project(), big).model, 'opus', 'a big card keeps its model');
  // So does a one-line feature card.
  assert.equal(choiceFor(project(), 'Filters rework: the time of day filter should be 2 points on one slider instead of 2 separate sliders.').model, 'opus');
  // A project pinned to Opus max: Fast turns the effort down and keeps Opus.
  assert.deepEqual(choiceFor(project({ model: 'opus', effort: 'max' }), small), { ...fast, model: 'opus', effort: 'medium' });
  ap.setEffort('fastest');
  assert.deepEqual(choiceFor(project({ model: 'opus', effort: 'max' }), small), { ...fast, model: 'opus', effort: 'low' });

  ap.setEffort('thorough');
  const thorough = choiceFor(project(), small);
  assert.equal(thorough.preset, 'max');
  assert.equal(thorough.appendNote, '');
  assert.ok(relCost(thorough) > relCost(auto));

  // A tag naming its effort runs as written, and the setting survives a restart.
  ap.setEffort('max');
  assert.deepEqual(choiceFor(project(), `${small} #haiku low`), { ...auto, model: 'haiku', effort: 'low' });
  assert.equal(new Autopilot(ctx()).status.effort, 'max');
});

test('on a window schedule, autopilot waits rather than start a window that would run past a goal', () => {
  const now = Date.now();
  const time = (ms: number) => {
    const d = new Date(now + ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const every = [0, 1, 2, 3, 4, 5, 6];
  const on = (at: string, hold = true): Settings => ({
    ...DEFAULT_SETTINGS,
    windowStartHold: hold,
    windowStart: { mode: 'schedule', goals: [{ id: 'home', at, leftMin: 300, days: every, label: 'Home' }], days: [] },
  });
  // A new window in 2 hours: a window started now would run 3 hours past it.
  const risky = autopilotCtx(tmpDb(), () => on(time(2 * 3_600_000)));
  const gate = new Autopilot(risky).gate(0, 'claude');
  assert.equal(gate?.kind, 'plan');
  assert.match(gate!.reason, /keeping your .* window \(New window at .*, Home\)/);
  assert.ok(gate!.until <= now + 5 * 60_000 + 1000);
  // In 7 hours: a whole window fits before it, so starting one now only runs it early.
  assert.equal(new Autopilot(autopilotCtx(tmpDb(), () => on(time(7 * 3_600_000)))).gate(0, 'claude'), null);
  // Switched off, or with a window already running (work inside it never moves the clock): no wait.
  assert.equal(new Autopilot(autopilotCtx(tmpDb(), () => on(time(2 * 3_600_000), false))).gate(0, 'claude'), null);
  const running = autopilotCtx(tmpDb(), () => on(time(2 * 3_600_000)));
  (running.runner.usageFor('claude') as UsageTracker).applyRate(rate(20, 10, Math.floor((now + 3_600_000) / 1000) * 1000));
  assert.equal(new Autopilot(running).gate(0, 'claude'), null);
});
