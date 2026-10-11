import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCodex, codexArgs, codexEnv, codexInstalled, strictSchema } from '../src/codex/codex.ts';
import { Runner } from '../src/runner.ts';
import type { Hub } from '../src/hub.ts';
import { apiKey, setApiKey } from '../src/billing.ts';
import { fetchCodexUsage, parseCodexRate } from '../src/codex/usage.ts';
import { fetchCodexModels } from '../src/codex/models.ts';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { codexUnits, UsageTracker } from '../src/usage/limits.ts';
import { Estimator, features } from '../src/usage/estimator.ts';
import { RESULT_SCHEMA } from '../src/autopilot/task.ts';
import { providerChoice } from '../src/providers.ts';

const saved = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), 'clauto-codex-test-'));
process.env.CLAUTO_CODEX_BIN = fileURLToPath(new URL('./fake-cli/fake-codex.mjs', import.meta.url));
process.env.FAKE_CODEX_LOG = join(dir, 'calls.jsonl');
after(() => { process.env = saved; });
const options = { cwd: dir, prompt: 'Implement the card', model: 'default', effort: 'high' };

test('Codex streams results, tokens and its session; resumes without API keys', async () => {
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.CODEX_API_KEY = 'test-key';
  process.env.CODEX_ACCESS_TOKEN = 'test-key';
  const events: string[] = [];
  const r = await runCodex({ ...options, jsonSchema: RESULT_SCHEMA, onEvent: (e) => events.push(e.kind) });
  assert.equal(r.ok, true);
  assert.equal(r.structured?.status, 'done');
  assert.deepEqual(r.tokens, { input: 75, cacheRead: 25, output: 50, cacheWrite: 0, thinking: 0 });
  assert.ok(events.includes('session') && events.includes('tool') && events.includes('text'));
  const resumed = await runCodex({ ...options, resumeId: r.sessionId });
  assert.equal(resumed.sessionId, r.sessionId);
  assert.equal(resumed.ok, true);
  const calls = readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.at(-1).hasApiKey, false);
  assert.equal(calls.at(-1).resume, r.sessionId);
});

test('Codex on API billing runs on the chosen key alone, with the API login forced', async () => {
  process.env.OPENAI_API_KEY = 'sk-inherited';
  process.env.CODEX_ACCESS_TOKEN = 'inherited-token';
  const r = await runCodex({ ...options, apiKey: 'sk-proj-chosen' });
  assert.equal(r.ok, true);
  const call = readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  assert.equal(call.codexApiKey, 'sk-proj-chosen');
  assert.equal(call.otherKeys, false);
  assert.ok(call.args.includes('forced_login_method="api"'));
  // Without a key it is the ChatGPT login, whatever the environment holds.
  assert.ok(codexArgs(options).includes('forced_login_method="chatgpt"'));
  assert.equal(codexEnv().CODEX_API_KEY, undefined);
  assert.equal(await codexInstalled(), true);
  const bin = process.env.CLAUTO_CODEX_BIN;
  process.env.CLAUTO_CODEX_BIN = join(dir, 'missing-codex');
  assert.equal(await codexInstalled(), false);
  process.env.CLAUTO_CODEX_BIN = bin;
});

test('Codex on API billing counts its spend against the budgets and never reads the ChatGPT quota', async () => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.CODEX_API_KEY;
  const db = new Db(join(dir, 'codex-api.db'));
  db.saveSettings({ ...DEFAULT_SETTINGS, providers: ['claude', 'codex'], codexBilling: 'api', codexApiWindowUsd: 2, codexApiWeekUsd: 10 });
  const hub = { send() {} } as unknown as Hub;
  const claude = new UsageTracker(db);
  const runner = new Runner(db, hub, claude, new Estimator(db, claude));
  const choice = { provider: 'codex' as const, model: 'default', effort: 'high' as const, appendNote: '', complexity: 0.5, preset: 'balanced' as const };
  const params = { kind: 'prompt' as const, projectId: null, taskId: null, choice, prompt: 'Implement the card', append: '', cwd: dir, estimate: null, features: null };

  // No key: the run says so, and a check does too.
  const none = await runner.run(params);
  assert.match(none.result.error ?? '', /no OpenAI API key/);
  assert.equal(await runner.syncCodexUsage(), false);
  assert.match(runner.providerErrors.codex ?? '', /no OpenAI API key/);

  setApiKey(db, 'sk-proj-chosen', 'codex');
  assert.equal(apiKey(db, 'codex'), 'sk-proj-chosen');
  assert.equal(apiKey(db, 'claude'), process.env.ANTHROPIC_API_KEY ?? null);
  assert.equal(await runner.syncCodexUsage(), true);
  assert.equal(runner.providerErrors.codex, null);
  const done = await runner.run(params);
  assert.equal(done.result.ok, true);
  const spent = codexUnits(done.result.tokens);
  const u = runner.usageFor('codex').state();
  assert.equal(u.source, 'api');
  assert.ok(Math.abs(u.spentUsd!.window - spent) < 1e-12);
  assert.equal(u.window.usedPct, Math.round((spent / 2) * 1000) / 10);
  assert.ok(Math.abs(done.actual.window! - (spent / 2) * 100) < 1e-9);
  // Claude's account is untouched.
  assert.equal(claude.state().source, 'none');
  db.sql.close();
});

test('permissions survive resume, protect vaults and never bypass the sandbox', () => {
  const args = codexArgs({ ...options, deniedPaths: ['C:\\Notes'], resumeId: 'session', readOnly: true });
  assert.ok(args.includes('--ignore-user-config') && args.includes('--strict-config'));
  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox') && !args.includes('--sandbox'));
  assert.ok(args.some((a) => a.includes('C:\\\\Notes') && a.includes('deny')));
  assert.ok(args.some((a) => a.includes('network = { enabled = false }')));
  assert.ok(args.includes('approval_policy="never"'));
  assert.ok(!args.includes('--model'));
  assert.ok(codexArgs({ ...options, effort: 'max' }).includes('model_reasoning_effort="xhigh"'));
  const schema = strictSchema(RESULT_SCHEMA);
  assert.equal(schema.additionalProperties, false);
  assert.ok(schema.required.includes('question'));
  assert.equal(schema.properties.commits.anyOf[0].items.additionalProperties, false);
});

test('Windows sandbox selection supports vault denials on fresh and resumed runs', () => {
  for (const resumeId of [undefined, 'session']) {
    for (const readOnly of [false, true]) {
      const opts = { ...options, deniedPaths: ['C:\\Notes'], resumeId, readOnly };
      const args = codexArgs(opts, undefined, 'win32');
      assert.ok(args.includes('features.prefer_mxc=true'));
      assert.ok(args.includes('windows.sandbox="elevated"'));
      assert.ok(args.some((a) => a.includes('C:\\\\Notes') && a.includes('deny')));
      for (const platform of ['linux', 'darwin'] as const) {
        assert.ok(!codexArgs(opts, undefined, platform).some((a) => /windows\.sandbox|prefer_mxc/.test(a)));
      }
    }
  }
});

test('Codex sandbox startup failures make the provider unavailable without consuming tokens', async () => {
  const failed = await runCodex({ ...options, prompt: '[sandbox-error-codex]' });
  assert.equal(failed.ok, false);
  assert.equal(failed.unavailable, true);
  assert.equal(failed.rateLimited, false);
  assert.equal(failed.sessionId, null);
  assert.equal(failed.tokens.input, 0);
  assert.match(failed.error ?? '', /cannot enforce deny-read restrictions/);
});

test('Codex distinguishes limits, task errors, missing binary and cancellation', async () => {
  assert.equal((await runCodex({ ...options, prompt: '[rate-codex]' })).rateLimited, true);
  const failed = await runCodex({ ...options, prompt: '[error-codex]' });
  assert.equal(failed.ok, false);
  assert.equal(failed.unavailable, false);
  const c = new AbortController();
  const run = runCodex({ ...options, prompt: '[slow-codex]', signal: c.signal });
  setTimeout(() => c.abort(), 200);
  assert.equal((await run).killed, true);
  const bin = process.env.CLAUTO_CODEX_BIN;
  process.env.CLAUTO_CODEX_BIN = join(dir, 'missing-codex');
  assert.equal((await runCodex(options)).unavailable, true);
  process.env.CLAUTO_CODEX_BIN = bin;
});

test('usage RPC initializes then reads quotas without inference', async () => {
  const r = await fetchCodexUsage();
  assert.equal(r.error, null);
  assert.equal(r.rate?.windowPct, 12);
  assert.equal(r.rate?.weekPct, 8);
  assert.equal(parseCodexRate({ rateLimits: {} }), null);
  const rate = parseCodexRate({ rateLimits: { primary: { usedPercent: 1 } }, rateLimitsByLimitId: { codex: { primary: { usedPercent: 100, resetsAt: 100, windowDurationMins: 300 }, secondary: null } } });
  assert.equal(rate?.windowPct, 100);
  assert.equal(rate?.weekPct, null);
  assert.equal(rate?.status, 'rejected');
  assert.equal(rate?.windowResetsAt, 100000);
});

test("Codex's models come from its own list: default first, named after the model it runs, hidden ones left out", async () => {
  const r = await fetchCodexModels();
  assert.equal(r.error, null);
  assert.deepEqual(r.models.map((m) => [m.id, m.label]), [['default', 'Default (GPT-Fake-Large)'], ['gpt-fake-large', 'GPT-Fake-Large'], ['gpt-fake-mini', 'GPT-Fake-Mini']]);
  assert.equal(r.models[1].description, 'For hard work.');
  assert.equal(r.models[2].description, undefined);
  const bin = process.env.CLAUTO_CODEX_BIN;
  process.env.CLAUTO_CODEX_BIN = join(dir, 'missing-codex');
  const missing = await fetchCodexModels();
  process.env.CLAUTO_CODEX_BIN = bin;
  assert.deepEqual(missing.models.map((m) => m.id), ['default']);
  assert.match(missing.error ?? '', /not installed/);
});

test('provider data stays separate across SQLite reopen and default Claude behavior stays intact', () => {
  const file = join(dir, 'usage.db');
  let db = new Db(file);
  const claude = new UsageTracker(db);
  const codex = new UsageTracker(db, Date.now, () => null, null, 'codex');
  claude.recordRun(1, null);
  codex.applyRate({ status: 'allowed', windowPct: 12, weekPct: 8, windowResetsAt: null, weekResetsAt: null });
  codex.setWeeklyCapHit(true);
  assert.equal(claude.state().weeklyCapHit, false);
  assert.equal(claude.state().window.usedPct, 2.5);
  assert.equal(db.getSettings().defaultProvider, 'claude');
  db.sql.close();
  db = new Db(file);
  assert.equal(new UsageTracker(db, Date.now, () => null, null, 'codex').state().window.usedPct, 12);
  const counts = db.sql.prepare('SELECT provider, COUNT(*) AS n FROM usage_snapshots GROUP BY provider').all();
  assert.equal(counts.length, 2);
  db.sql.close();
  assert.equal(providerChoice(DEFAULT_SETTINGS, 'codex', 0.5, 'Fix bug').model, 'default');
  assert.notEqual(providerChoice(DEFAULT_SETTINGS, 'claude', 0.5, 'Fix bug').model, 'default');
});

const rate = (windowPct: number, weekPct: number) => ({ status: 'allowed', windowPct, windowResetsAt: 5_000_000, weekPct, weekResetsAt: 90_000_000 });

test('Codex runs teach their own conversion to quota, and estimates in % appear once it is learned', () => {
  const db = new Db(join(dir, 'estimates.db'));
  const claude = new UsageTracker(db, () => 1000);
  const codex = new UsageTracker(db, () => 1000, () => null, null, 'codex');
  const estimator = new Estimator(db, claude);
  estimator.attach('codex', codex);
  const choice = { provider: 'codex' as const, model: 'default', effort: 'high' as const, appendNote: '', complexity: 0.5, preset: 'balanced' as const };
  const f = features('Implement the card', choice, 'task', 1);

  // Its own starting guess (1.5% of the window per unit), and nothing to show until it has learned one.
  assert.deepEqual(codex.ratio('window'), { value: 1.5, learned: false });
  assert.equal(codex.ratio('week').value, 0.15);
  assert.equal(claude.ratio('window').value, 2.5);
  const before = estimator.estimate(f, 'default', 'codex');
  assert.equal(before.window, null);
  assert.equal(before.calibrated, false);
  assert.ok(before.units.mid > 0);

  // A run's tokens are units, set against the quota reading taken after it: 2 units moved the window 6 points.
  const units = codexUnits({ input: 200_000, cacheRead: 500_000, output: 20_000 });
  assert.ok(Math.abs(units - 0.5125) < 1e-9);
  codex.recordRun(1, rate(10, 4));
  codex.recordRun(1, rate(13, 4));
  assert.equal(codex.ratio('window').learned, false, '1 unit at 1.5%/unit is not 3 points yet');
  const run = codex.recordRun(1, rate(16, 5));
  assert.equal(codex.ratio('window').learned, true);
  assert.equal(codex.ratio('window').value, 3);
  assert.equal(run.window, 3);
  // Claude's ratio is its own.
  assert.equal(claude.ratio('window').learned, false);

  // Past runs of Codex shape the estimate in token units, and the ratio turns it into a range of the window.
  for (let i = 0; i < 4; i++) {
    db.sql
      .prepare("INSERT INTO runs (kind, project_id, provider, model, effort, preset, prompt, features, status, started_at, tokens) VALUES ('task', 1, 'codex', 'default', 'high', 'balanced', 'x', ?, 'done', ?, ?)")
      .run(JSON.stringify(f), 1 + i, JSON.stringify({ input: 200_000, cacheRead: 500_000, output: 20_000, cacheWrite: 0, thinking: 0 }));
  }
  estimator.invalidate();
  const after = estimator.estimate(f, 'default', 'codex');
  assert.equal(after.basis, 'model');
  assert.equal(after.calibrated, true);
  assert.ok(after.window && after.week);
  assert.ok(Math.abs(after.window.mid - after.units.mid * 3) < 1e-9);
  assert.ok(after.window.lo < after.window.mid && after.window.mid < after.window.hi);
  assert.ok(after.units.mid > units * 0.5 && after.units.mid < units * 2, `${after.units.mid} learned from runs of ${units}`);
  // Claude's estimates are untouched by Codex's runs.
  assert.equal(estimator.estimate(f, 'sonnet').basis, 'prior');
  db.sql.close();
});
