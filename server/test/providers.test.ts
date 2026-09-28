import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claude, parseClaudeRate } from '../src/providers/claude.ts';
import { antigravity, agyCostUnits } from '../src/providers/antigravity.ts';
import { agyRulesFor, syncAgyRules } from '../src/providers/agy-rules.ts';
import { Db, DEFAULT_PROJECT } from '../src/db.ts';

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
  const r = await claude.run({
    cwd: dir,
    prompt,
    model: 'haiku',
    effort: 'low',
    allowedTools: ['Read', 'Bash(npm test:*)'],
    append: 'be brief',
    onEvent: (e) => events.push(e.kind),
  });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'ok');
  assert.equal(r.sessionId, '043f828e-6a24-4723-b5d4-ac303d2bd26a');
  assert.ok(r.costUnits > 0.019 && r.costUnits < 0.02);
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
});

test('parses the real agy stream and its permission denials', async () => {
  let { bin, dir } = replay('agy-stream.jsonl');
  process.env.CLAUTO_AGY_BIN = bin;
  let r = await antigravity.run({ cwd: dir, prompt: 'hi', model: 'gemini-3.8-flash-low', effort: 'low' });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'ok');
  assert.equal(r.sessionId, '08056c9f-67a8-4a32-a9d6-e178592b79b7');
  assert.equal(r.tokens.input, 12393);
  assert.ok(r.costUnits > 0);
  assert.equal(r.rate, null);

  ({ bin, dir } = replay('agy-denied.jsonl'));
  process.env.CLAUTO_AGY_BIN = bin;
  r = await antigravity.run({ cwd: dir, prompt: 'run', model: 'gemini-3.8-flash-low', effort: 'low', append: 'extra' });
  assert.deepEqual(r.denials, ['RunCommand']);
  // agy has no system-prompt flag: extras are appended after the untouched prompt.
  assert.ok(readFileSync(join(dir, 'argv'), 'utf8').endsWith('-p\nrun\n\n---\nextra\n'));
});

test('rate info conversion and cost units', () => {
  const r = parseClaudeRate({ status: 'rejected', unifiedWindows: { five_hour: { utilization: 1, resetsAt: 10 } } });
  assert.deepEqual([r.status, r.windowPct, r.windowResetsAt, r.weekPct], ['rejected', 100, 10000, null]);
  assert.ok(agyCostUnits('gemini-3.1-pro-high', { input: 1e6, output: 0, thinking: 0, cacheRead: 0 }) === 2);
});

test('agy rule sync only removes rules it added itself', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-agy-'));
  const file = join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify({ model: 'x', permissions: { allow: ['command(gh pr list)', 'command(git status)'] } }));
  process.env.CLAUTO_AGY_SETTINGS = file;
  const db = new Db(join(dir, 'c.db'));
  const p = { ...DEFAULT_PROJECT, id: 1, priority: 0, provider: 'antigravity' as const, testCommand: 'npm test', allowedTools: ['Bash(npm run lint:*)'] };
  assert.ok(agyRulesFor(p).includes('command(npm run lint)'));
  let res = syncAgyRules(db, [p]);
  assert.ok(res.added.includes('command(npm test)'));
  assert.ok(!res.added.includes('command(git status)'), 'pre-existing rule is not claimed');
  res = syncAgyRules(db, []);
  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(after.permissions.allow.sort(), ['command(gh pr list)', 'command(git status)']);
  assert.equal(after.model, 'x');
});
