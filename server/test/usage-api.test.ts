import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchClaudeUsage } from '../src/claude/usage-api.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-usage-api-'));
const config = join(root, 'claude');
mkdirSync(config);
process.env.CLAUDE_CONFIG_DIR = config;
const creds = join(config, '.credentials.json');
const login = (accessToken: string, expiresAt: number) => writeFileSync(creds, JSON.stringify({ claudeAiOauth: { accessToken, expiresAt } }));

// Stands in for `claude auth status`, which renews an expired login: it saves a fresh token and notes each call.
const calls = join(root, 'calls');
const bin = join(root, 'fake-claude.mjs');
writeFileSync(
  bin,
  `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');
writeFileSync(${JSON.stringify(creds)}, JSON.stringify({ claudeAiOauth: { accessToken: 'fresh', expiresAt: Date.now() + 8 * 3600_000 } }));
`,
);
chmodSync(bin, 0o755);
process.env.CLAUTO_CLAUDE_BIN = bin;

const realFetch = globalThis.fetch;
const report = { five_hour: { utilization: 42, resets_at: '2026-10-19T18:00:00Z' }, seven_day: { utilization: 12, resets_at: null } };
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const auth = (init.headers as Record<string, string>).Authorization;
  return auth === 'Bearer fresh' ? new Response(JSON.stringify(report)) : new Response('{"type":"error"}', { status: 401 });
}) as typeof fetch;
test.after(() => {
  globalThis.fetch = realFetch;
});

const callCount = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0);

test('an expired Claude login is renewed with `claude auth status` and the usage read with the new token', async () => {
  login('stale', Date.now() - 60_000);
  const rate = await fetchClaudeUsage();
  assert.equal(rate?.windowPct, 42);
  assert.equal(rate?.weekPct, 12);
  assert.equal(readFileSync(calls, 'utf8').trim(), 'auth status --json');
});

test('the login is renewed at most once every few minutes', async () => {
  login('stale', Date.now() - 60_000);
  const before = callCount();
  assert.equal(await fetchClaudeUsage(), null);
  assert.equal(callCount(), before);
});
