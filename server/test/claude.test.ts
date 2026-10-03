import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runClaude, parseClaudeRate } from '../src/claude/claude.ts';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

/** A fake CLI that replays a captured stream and records its argv and stdin. */
function replay(fixture: string) {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-cli-'));
  const bin = join(dir, 'cli');
  writeFileSync(
    bin,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/argv"\ncat > "${dir}/stdin"\ncat "${join(fixtures, fixture)}"\n`,
  );
  chmodSync(bin, 0o755);
  return { bin, dir };
}

test('parses the real Claude stream: text, session, usage, cost and 5h/7d limits', async () => {
  const { bin, dir } = replay('claude-stream.jsonl');
  process.env.CLAUTO_CLAUDE_BIN = bin;
  const events: string[] = [];
  const prompt = '--weird prompt $(not expanded) "quotes"\n';
  const r = await runClaude({
    cwd: dir,
    prompt,
    model: 'haiku',
    effort: 'low',
    allowedTools: ['Read', 'Bash(npm test:*)'],
    append: 'be brief',
    deny: ['Read(//home/me/Vault/**)'],
    onEvent: (e) => events.push(e.kind),
  });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'ok');
  assert.equal(r.sessionId, '043f828e-6a24-4723-b5d4-ac303d2bd26a');
  assert.ok(r.costUnits > 0.019 && r.costUnits < 0.02);
  assert.deepEqual(Object.keys(r.models), ['claude-haiku-4-5-20251001']);
  assert.equal(r.tokens.cacheWrite, 9117);
  assert.deepEqual(r.rate && { w: r.rate.windowPct, k: r.rate.weekPct }, { w: 6, k: 5 });
  assert.equal(r.rate!.windowResetsAt, 1790557800 * 1000);
  assert.ok(events.includes('rate') && events.includes('text') && events.includes('session'));
  // The prompt reaches the CLI byte for byte via stdin, not argv.
  assert.equal(readFileSync(join(dir, 'stdin'), 'utf8'), prompt);
  const argv = readFileSync(join(dir, 'argv'), 'utf8').split('\n');
  assert.ok(!argv.includes(prompt.trim()));
  assert.deepEqual(argv.slice(argv.indexOf('--allowedTools') + 1, argv.indexOf('--allowedTools') + 3), ['Read', 'Bash(npm test:*)']);
  assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(argv[argv.indexOf('--append-system-prompt') + 1], 'be brief');
  const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]);
  assert.deepEqual(settings.permissions, { deny: ['Read(//home/me/Vault/**)'] });
  assert.equal(settings.includeCoAuthoredBy, false);
});

test('auto permission mode reaches the CLI', async () => {
  const { bin, dir } = replay('claude-stream.jsonl');
  process.env.CLAUTO_CLAUDE_BIN = bin;
  await runClaude({ cwd: dir, prompt: 'x', model: 'haiku', effort: 'low', permissionMode: 'auto' });
  const argv = readFileSync(join(dir, 'argv'), 'utf8').split('\n');
  assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'auto');
});

test('rate info conversion', () => {
  const r = parseClaudeRate({ status: 'rejected', unifiedWindows: { five_hour: { utilization: 1, resetsAt: 10 } } });
  assert.deepEqual([r.status, r.windowPct, r.windowResetsAt, r.weekPct], ['rejected', 100, 10000, null]);
});

test('an overloaded or unreachable Claude is an outage, not a failed task', async () => {
  process.env.CLAUTO_CLAUDE_BIN = replay('claude-outage.jsonl').bin;
  const down = await runClaude({ cwd: tmpdir(), prompt: 'x', model: 'haiku', effort: 'low' });
  assert.deepEqual([down.ok, down.unavailable, down.rateLimited], [false, true, false]);
  assert.equal(down.sessionId, '5b1c0f3e-0000-4000-8000-000000000529');

  process.env.CLAUTO_CLAUDE_BIN = join(tmpdir(), 'no-such-claude-binary');
  const missing = await runClaude({ cwd: tmpdir(), prompt: 'x', model: 'haiku', effort: 'low' });
  assert.deepEqual([missing.ok, missing.unavailable], [false, true]);

  // An ordinary failure stays a failure.
  process.env.CLAUTO_CLAUDE_BIN = fileURLToPath(new URL('./fake-cli/fake-claude.mjs', import.meta.url));
  const failed = await runClaude({ cwd: mkdtempSync(join(tmpdir(), 'clauto-cli-')), prompt: '[error] x', model: 'haiku', effort: 'low' });
  assert.deepEqual([failed.ok, failed.unavailable, failed.rateLimited], [false, false, false]);
});
