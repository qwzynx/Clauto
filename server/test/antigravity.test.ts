import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  antigravityArgs,
  antigravityEnv,
  antigravityInstalled,
  baseAntigravityModel,
  flatEvent,
  runAntigravity,
} from '../src/antigravity/antigravity.ts';
import { fetchAntigravityUsage, parseAntigravityRate } from '../src/antigravity/usage.ts';
import {
  fetchAntigravityModels,
  formatAntigravityModelLabel,
  parseAntigravityModels,
} from '../src/antigravity/models.ts';
import { Runner } from '../src/runner.ts';
import type { Hub } from '../src/hub.ts';
import { apiKey, setApiKey } from '../src/billing.ts';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { antigravityUnits, UsageTracker } from '../src/usage/limits.ts';
import { Estimator, features } from '../src/usage/estimator.ts';
import { RESULT_SCHEMA } from '../src/autopilot/task.ts';
import { providerChoice, providerSettings, tagProvider } from '../src/providers.ts';
import { parseTag, tagOverride } from '../src/usage/presets.ts';
import { createApp } from '../src/app.ts';

const saved = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), 'clauto-agy-test-'));
process.env.CLAUTO_ANTIGRAVITY_BIN = fileURLToPath(new URL('./fake-cli/fake-antigravity.mjs', import.meta.url));
process.env.FAKE_AGY_LOG = join(dir, 'calls.jsonl');
after(() => {
  process.env = saved;
});
const options = { cwd: dir, prompt: 'Implement the card', model: 'default', effort: 'high' };

test('Antigravity streams results, tokens and its conversation session; resumes without ambient API keys', async () => {
  process.env.GEMINI_API_KEY = 'ambient-gemini-key';
  process.env.GOOGLE_API_KEY = 'ambient-google-key';
  const events: string[] = [];
  const r = await runAntigravity({ ...options, jsonSchema: RESULT_SCHEMA, onEvent: (e) => events.push(e.kind) });
  assert.equal(r.ok, true);
  assert.equal(r.structured?.status, 'done');
  assert.deepEqual(r.tokens, { input: 80, output: 40, cacheRead: 20, cacheWrite: 0, thinking: 10 });
  assert.ok(events.includes('session') && events.includes('tool') && events.includes('text'));

  const resumed = await runAntigravity({ ...options, resumeId: r.sessionId });
  assert.equal(resumed.sessionId, r.sessionId);
  assert.equal(resumed.ok, true);
  const calls = readFileSync(process.env.FAKE_AGY_LOG!, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(calls.at(-1).hasApiKey, false);
  assert.equal(calls.at(-1).hasGoogleKey, false);
  assert.equal(calls.at(-1).resume, r.sessionId);
});

test('Antigravity 1.5 output, each event wrapped under its name, is read the same way', async () => {
  process.env.FAKE_AGY_WRAPPED = '1';
  try {
    const events: string[] = [];
    const r = await runAntigravity({ ...options, jsonSchema: RESULT_SCHEMA, onEvent: (e) => events.push(e.kind) });
    assert.equal(r.ok, true, r.error ?? '');
    assert.equal(r.structured?.status, 'done');
    assert.deepEqual(r.tokens, { input: 80, output: 40, cacheRead: 20, cacheWrite: 0, thinking: 10 });
    assert.ok(events.includes('session') && events.includes('tool') && events.includes('text'));
    const failed = await runAntigravity({ ...options, prompt: 'do it [error]' });
    assert.equal(failed.ok, false);
    assert.match(failed.error ?? '', /simulated antigravity failure/);
  } finally {
    delete process.env.FAKE_AGY_WRAPPED;
  }
});

test('flatEvent reads the lines agy 1.5.2 really writes', () => {
  const lines = [
    { event: 'init', conversation_id: 'c1', init: { cwd: '/x', permission_mode: 'request-review' } },
    { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'ok' } },
    { event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'ok\n', usage: { input_tokens: 6960, output_tokens: 5 } } },
  ].map(flatEvent);
  assert.deepEqual([lines[0].type, lines[0].conversation_id], ['init', 'c1']);
  assert.deepEqual([lines[1].type, lines[1].step_type, lines[1].text_delta], ['step_update', 'agent_response', 'ok']);
  assert.deepEqual([lines[2].type, lines[2].status, lines[2].response, lines[2].usage.input_tokens], ['result', 'SUCCESS', 'ok\n', 6960]);
  // The flat lines older versions write pass through untouched.
  assert.deepEqual(flatEvent({ type: 'result', status: 'success' }), { type: 'result', status: 'success' });
});

test('Antigravity on API billing runs on the chosen Gemini key alone and counts spend against budgets', async () => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  assert.equal(antigravityEnv().GEMINI_API_KEY, undefined);
  assert.equal(antigravityEnv().GOOGLE_API_KEY, undefined);
  assert.equal(antigravityEnv('AIzaSyChosenGeminiApiKey1234567890').GEMINI_API_KEY, 'AIzaSyChosenGeminiApiKey1234567890');
  assert.equal(antigravityEnv('AIzaSyChosenGeminiApiKey1234567890').GOOGLE_API_KEY, undefined);
  assert.equal(antigravityEnv().AGY_CLI_DISABLE_AUTO_UPDATE, 'true');

  const db = new Db(join(dir, 'billing.db'));
  db.saveSettings({
    ...DEFAULT_SETTINGS,
    providers: ['claude', 'antigravity'],
    antigravityBilling: 'api',
    antigravityApiWindowUsd: 2,
    antigravityApiWeekUsd: 10,
  });
  const hub = { send() {} } as unknown as Hub;
  const claude = new UsageTracker(db);
  const runner = new Runner(db, hub, claude, new Estimator(db, claude));
  const choice = {
    provider: 'antigravity' as const,
    model: 'default',
    effort: 'high' as const,
    appendNote: '',
    complexity: 0.5,
    preset: 'balanced' as const,
  };
  const params = {
    kind: 'prompt' as const,
    projectId: null,
    taskId: null,
    choice,
    prompt: 'Implement the card [no-change]',
    append: '',
    cwd: dir,
    estimate: null,
    features: null,
  };

  // No key: the run says so, and a check does too.
  const none = await runner.run(params);
  assert.match(none.result.error ?? '', /no Google Gemini API key/);
  assert.equal(await runner.syncAntigravityUsage(), false);
  assert.match(runner.providerErrors.antigravity ?? '', /no Gemini API key/);

  setApiKey(db, 'AIzaSyChosenGeminiApiKey1234567890', 'antigravity');
  assert.equal(apiKey(db, 'antigravity'), 'AIzaSyChosenGeminiApiKey1234567890');
  assert.equal(apiKey(db, 'claude'), process.env.ANTHROPIC_API_KEY ?? null);
  assert.equal(await runner.syncAntigravityUsage(), true);
  assert.equal(runner.providerErrors.antigravity, null);

  const done = await runner.run(params);
  assert.equal(done.result.ok, true);
  const calls = readFileSync(process.env.FAKE_AGY_LOG!, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(calls.at(-1).apiKey, 'AIzaSyChosenGeminiApiKey1234567890');

  const spent = antigravityUnits(done.result.tokens);
  const u = runner.usageFor('antigravity').state();
  assert.equal(u.source, 'api');
  assert.ok(Math.abs(u.spentUsd!.window - spent) < 1e-12);
  assert.equal(u.window.usedPct, Math.round((spent / 2) * 1000) / 10);
  assert.ok(Math.abs(done.actual.window! - (spent / 2) * 100) < 1e-9);
  assert.equal(claude.state().source, 'none');
  db.sql.close();
});

test('Antigravity arguments configure stream-json, plan/auto mode, base model, effort, schema, and vault denials', async () => {
  const args = antigravityArgs({
    ...options,
    model: 'gemini-4-argon-medium',
    effort: 'max',
    readOnly: true,
    deniedPaths: ['/vault/board.md'],
    jsonSchema: RESULT_SCHEMA,
    resumeId: 'conv-123',
  });
  assert.ok(args.includes('--input-format') && args[args.indexOf('--input-format') + 1] === 'stream-json');
  assert.ok(args.includes('--output-format') && args[args.indexOf('--output-format') + 1] === 'stream-json');
  assert.ok(args.includes('--disable-slash-commands'));
  assert.equal(args[args.indexOf('--mode') + 1], 'plan');
  assert.equal(args[args.indexOf('--effort') + 1], 'max');
  assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-argon');
  assert.equal(args[args.indexOf('--conversation') + 1], 'conv-123');
  assert.ok(args.includes('--json-schema'));
  assert.equal(baseAntigravityModel('claude-opus-5-5-high'), 'claude-opus-5-5');
  assert.equal(baseAntigravityModel('gemini-3.8-flash'), 'gemini-3.8-flash');

  await runAntigravity({ ...options, deniedPaths: ['/vault/secret.md'] });
  const calls = readFileSync(process.env.FAKE_AGY_LOG!, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.match(calls.at(-1).prompt, /Do not read, list, search, or modify any path under: \/vault\/secret\.md/);
  assert.match(calls.at(-1).prompt, /Never run `git push`/);
});

test('Antigravity usage reads 5h and weekly quota buckets without inference and reports errors clearly', async () => {
  const u = await fetchAntigravityUsage();
  assert.equal(u.error, null);
  assert.equal(u.rate?.status, 'allowed');
  assert.equal(u.rate?.windowPct, 25);
  assert.equal(u.rate?.weekPct, 13);
  assert.ok((u.rate?.windowResetsAt ?? 0) > Date.now());
  assert.ok((u.rate?.weekResetsAt ?? 0) > Date.now());

  const full = parseAntigravityRate({
    command: {
      data: {
        groups: [
          {
            id: 'gemini',
            buckets: [
              { window: '5h', remaining_fraction: 0, reset_time: '2026-10-22T20:00:00Z' },
              { window: 'weekly', remaining_fraction: 0.4, reset_time: '2026-10-28T00:00:00Z' },
            ],
          },
        ],
      },
    },
  });
  assert.equal(full?.status, 'rejected');
  assert.equal(full?.windowPct, 100);
  assert.equal(full?.weekPct, 60);

  // Real multi-group output from `agy --output-format json -p /usage` (Gemini Models + Claude/GPT + Gemini 4 Argon).
  const multiGroup = parseAntigravityRate({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.966, reset_time: '2026-10-29T18:40:57Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.88, reset_time: '2026-10-22T23:40:57Z' },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '2026-10-29T19:59:33Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-10-23T00:59:33Z' },
            ],
          },
          {
            name: 'Gemini 4 Argon',
            buckets: [
              { id: 'gemini-argon-wtu-weekly', window: 'weekly', remaining_fraction: 0.359, reset_time: '2026-10-29T18:38:54Z' },
            ],
          },
        ],
      },
    },
  });
  assert.equal(multiGroup?.status, 'allowed');
  assert.equal(multiGroup?.windowPct, 12);
  assert.equal(multiGroup?.weekPct, 64.1);

  process.env.FAKE_AGY_USAGE = 'closed';
  const closed = await fetchAntigravityUsage();
  assert.equal(closed.rate, null);
  assert.match(closed.error ?? '', /Not logged in/);

  process.env.FAKE_AGY_USAGE = 'error';
  const err = await fetchAntigravityUsage();
  assert.equal(err.rate, null);
  assert.match(err.error ?? '', /Quota service unavailable/);
  delete process.env.FAKE_AGY_USAGE;
});

test('Antigravity model list deduplicates effort variants into base models and formats labels', async () => {
  assert.equal(formatAntigravityModelLabel('gemini-4-argon'), 'Gemini 4 Argon');
  assert.equal(formatAntigravityModelLabel('gemini-3.8-flash'), 'Gemini 3.8 Flash');
  assert.equal(formatAntigravityModelLabel('claude-sonnet-5-5'), 'Claude Sonnet 5.5');
  assert.equal(formatAntigravityModelLabel('claude-opus-5-5'), 'Claude Opus 5.5');
  assert.equal(formatAntigravityModelLabel('gpt-oss-120b'), 'GPT-OSS 120B');

  const res = await fetchAntigravityModels();
  assert.equal(res.error, null);
  assert.deepEqual(
    res.models.map((m) => m.id),
    ['default', 'claude-opus-5-5', 'claude-sonnet-5-5', 'gemini-3.8-flash', 'gemini-4-argon', 'gpt-oss-120b'],
  );
  assert.equal(res.models[0].label, 'Default (Gemini 4 Argon)');

  const parsed = parseAntigravityModels('Available models:\n  gemini-4-argon-low\n  gemini-4-argon-high\n');
  assert.deepEqual(
    parsed.map((m) => m.id),
    ['default', 'gemini-4-argon'],
  );
  assert.equal(parsed[0].label, 'Default');

  process.env.FAKE_AGY_MODELS = 'empty';
  const empty = await fetchAntigravityModels();
  assert.deepEqual(empty.models, [{ id: 'default', label: 'Default' }]);
  assert.match(empty.error ?? '', /no models/);

  process.env.FAKE_AGY_MODELS = 'closed';
  const closed = await fetchAntigravityModels();
  assert.match(closed.error ?? '', /agy login/);
  delete process.env.FAKE_AGY_MODELS;
});

test('antigravityInstalled checks agy --version', async () => {
  assert.equal(await antigravityInstalled(), true);
  process.env.FAKE_AGY_VERSION_FAIL = '1';
  assert.equal(await antigravityInstalled(), false);
  delete process.env.FAKE_AGY_VERSION_FAIL;
});

test('Antigravity climbs its ladder by dial, clamps to its range, and honours card tags', () => {
  const s = { ...DEFAULT_SETTINGS, providers: ['claude', 'antigravity'] as ('claude' | 'antigravity')[] };
  const baseChoice = providerChoice(s, 'antigravity', 0.5, 'Fix bug');
  assert.equal(baseChoice.provider, 'antigravity');
  assert.equal(baseChoice.model, 'default');
  assert.equal(baseChoice.effort, 'medium');

  const custom = {
    ...s,
    antigravityLadder: [
      { model: 'gemini-3.8-flash', effort: 'low' as const },
      { model: 'gemini-4-argon', effort: 'medium' as const },
      { model: 'gemini-4-argon', effort: 'high' as const },
      { model: 'claude-opus-5-5', effort: 'max' as const },
    ],
  };
  assert.equal(providerChoice(custom, 'antigravity', 0.05, 'Update copy').model, 'gemini-3.8-flash');
  assert.equal(providerChoice(custom, 'antigravity', 0.95, 'Refactor core architecture across 12 files').model, 'claude-opus-5-5');

  const clamped = {
    ...custom,
    antigravityRange: {
      min: { model: 'gemini-4-argon', effort: 'medium' as const },
      max: { model: 'gemini-4-argon', effort: 'high' as const },
    },
  };
  assert.deepEqual(providerSettings(clamped, 'antigravity').range, clamped.antigravityRange);

  const text = 'Fix bug #gemini-3.8-flash low';
  assert.equal(tagProvider(custom, text), 'antigravity');
  const parsed = parseTag(text, custom.antigravityLadder);
  assert.deepEqual(parsed.tag, { model: 'gemini-3.8-flash', effort: 'low' });
  const tagged = providerChoice(
    custom,
    'antigravity',
    0.5,
    parsed.text,
    tagOverride(custom.antigravityLadder, parsed.tag!, 0.5, 0.2),
  );
  assert.deepEqual([tagged.model, tagged.effort], ['gemini-3.8-flash', 'low']);
});

const rate = (windowPct: number, weekPct: number) => ({
  status: 'allowed' as const,
  windowPct,
  windowResetsAt: 5_000_000,
  weekPct,
  weekResetsAt: 90_000_000,
});

test('Antigravity runs teach their own conversion to quota, and estimates in % appear once learned', () => {
  const db = new Db(join(dir, 'est.db'));
  const claude = new UsageTracker(db, () => 1000);
  const agy = new UsageTracker(db, () => 1000, () => null, null, 'antigravity');
  const estimator = new Estimator(db, claude);
  estimator.attach('antigravity', agy);
  const choice = {
    provider: 'antigravity' as const,
    model: 'default',
    effort: 'high' as const,
    appendNote: '',
    complexity: 0.5,
    preset: 'balanced' as const,
  };
  const f = features('Implement the card', choice, 'task', 1);

  assert.deepEqual(agy.ratio('window'), { value: 1.5, learned: false });
  assert.equal(agy.ratio('week').value, 0.15);
  assert.equal(claude.ratio('window').value, 2.5);
  const before = estimator.estimate(f, 'default', 'antigravity');
  assert.equal(before.window, null);
  assert.equal(before.calibrated, false);
  assert.ok(before.units.mid > 0);

  const units = antigravityUnits({ input: 200_000, cacheRead: 500_000, output: 20_000, thinking: 10_000 });
  assert.ok(units > 0);
  agy.recordRun(1, rate(10, 4));
  agy.recordRun(1, rate(13, 4));
  assert.equal(agy.ratio('window').learned, false);
  const run = agy.recordRun(1, rate(16, 5));
  assert.equal(agy.ratio('window').learned, true);
  assert.equal(agy.ratio('window').value, 3);
  assert.equal(run.window, 3);
  assert.equal(claude.ratio('window').learned, false);

  for (let i = 0; i < 4; i++) {
    db.sql
      .prepare(
        "INSERT INTO runs (kind, project_id, provider, model, effort, preset, prompt, features, status, started_at, tokens) VALUES ('task', 1, 'antigravity', 'default', 'high', 'balanced', 'x', ?, 'done', ?, ?)",
      )
      .run(
        JSON.stringify(f),
        1 + i,
        JSON.stringify({ input: 200_000, cacheRead: 500_000, output: 20_000, cacheWrite: 0, thinking: 10_000 }),
      );
  }
  estimator.invalidate();
  const after = estimator.estimate(f, 'default', 'antigravity');
  assert.equal(after.basis, 'model');
  assert.equal(after.calibrated, true);
  assert.ok(after.window && after.week);
  assert.ok(Math.abs(after.window.mid - after.units.mid * 3) < 1e-9);
  assert.equal(estimator.estimate(f, 'sonnet').basis, 'prior');
  db.sql.close();
});

test('app state, model options, usage refresh, and prompt API work end-to-end with Antigravity', async () => {
  const db = new Db(join(dir, 'app.db'));
  db.saveSettings({ ...DEFAULT_SETTINGS, providers: ['claude', 'antigravity'], defaultProvider: 'antigravity' });
  const inst = createApp({ db, port: 4798 });
  const local = { incoming: { socket: { remoteAddress: '127.0.0.1' } } };
  const req = (path: string, json?: unknown) =>
    inst.app.request(
      path,
      json !== undefined
        ? { method: 'POST', body: JSON.stringify(json), headers: { 'content-type': 'application/json' } }
        : {},
      local,
    );
  try {
    const modelsRes = await req('/api/models/options?provider=antigravity');
    assert.equal(modelsRes.status, 200);
    const models = (await modelsRes.json()) as { models: { id: string }[]; error: string | null };
    assert.equal(models.error, null);
    assert.ok(models.models.some((m) => m.id === 'gemini-4-argon'));

    const refreshRes = await req('/api/usage/refresh', { provider: 'antigravity' });
    assert.equal(refreshRes.status, 200);

    const stateRes = await req('/api/state');
    const state = (await stateRes.json()) as any;
    assert.equal(state.providerUsage.antigravity.window.usedPct, 25);
    assert.equal(state.providerUsage.antigravity.week.usedPct, 13);
    assert.equal(state.providerErrors.antigravity, null);
    assert.equal(state.forecast.antigravity.provider, 'antigravity');

    const estRes = await req('/api/estimate', { prompt: 'Add caching', dial: 0.5, provider: 'antigravity' });
    assert.equal(estRes.status, 200);
    const est = (await estRes.json()) as any;
    assert.equal(est.choice.provider, 'antigravity');
  } finally {
    inst.close();
    db.sql.close();
  }
});

