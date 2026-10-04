import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCodex, codexArgs, strictSchema } from '../src/codex/codex.ts';
import { fetchCodexUsage, parseCodexRate } from '../src/codex/usage.ts';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { UsageTracker } from '../src/usage/limits.ts';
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
