import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runClaude, parseClaudeRate } from '../src/claude/claude.ts';
import { spawnJsonLines } from '../src/claude/spawn.ts';
import { onLiveChildren, reapOrphans } from '../src/platform.ts';
import { runTests } from '../src/autopilot/task.ts';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

/** A fake CLI that replays a captured stream and records its argv and stdin. */
function replay(fixture: string) {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-cli-'));
  const bin = join(dir, 'cli.mjs');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(dir, 'argv'))}, process.argv.slice(2).join('\\n') + '\\n');
writeFileSync(${JSON.stringify(join(dir, 'stdin'))}, readFileSync(0));
process.stdout.write(readFileSync(${JSON.stringify(join(fixtures, fixture))}));
`,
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

// --- process control: stopping CLIs and test commands together with everything they started ---

const node = (code: string) => `node -e "${code}"`;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (fn: () => boolean, ms = 8000) => {
  const start = Date.now();
  while (!fn() && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 50));
  return fn();
};

/** A CLI that starts a long-lived helper of its own, then does `body`. */
function helperCli(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-proc-'));
  const bin = join(dir, 'cli.mjs');
  writeFileSync(bin, `#!/usr/bin/env node\nimport { spawn } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\n${body}\n`);
  chmodSync(bin, 0o755);
  return { dir, bin };
}

test('stopping a CLI stops the helpers it started, and the running list follows', async () => {
  const { dir, bin } = helperCli(`const g = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
writeFileSync(process.argv[2], String(g.pid));
console.log(JSON.stringify({ type: 'hello' }));
setTimeout(() => {}, 60000);`);
  const lists: number[][] = [];
  onLiveChildren((l) => lists.push(l.map((c) => c.pid)));
  const stop = new AbortController();
  const pidFile = join(dir, 'helper.pid');
  const seen: unknown[] = [];
  const run = spawnJsonLines({ bin, args: [pidFile], cwd: dir, signal: stop.signal, onJson: (o) => seen.push(o) });
  assert.ok(await waitFor(() => existsSync(pidFile) && seen.length > 0), 'CLI started its helper');
  const helper = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(alive(helper));
  assert.equal(lists.at(-1)!.length, 1);
  stop.abort();
  const result = await run;
  assert.equal(result.killed, true);
  assert.ok(await waitFor(() => !alive(helper)), 'helper stopped with the CLI');
  assert.deepEqual(lists.at(-1), []);
  onLiveChildren(() => {});
});

test('a helper left holding the output pipes does not hang a finished CLI', async () => {
  const { dir, bin } = helperCli(`const g = spawn(process.execPath, ['-e', 'setTimeout(()=>{},9000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
g.unref();
console.log(JSON.stringify({ type: 'result' }));`);
  const seen: unknown[] = [];
  const t0 = Date.now();
  const result = await spawnJsonLines({ bin, args: [], cwd: dir, onJson: (o) => seen.push(o) });
  assert.deepEqual(seen, [{ type: 'result' }]);
  assert.equal(result.code, 0);
  assert.ok(Date.now() - t0 < 7500, `took ${Date.now() - t0} ms`);
});

test('the test command settles when it exits, even if a helper keeps its output open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-tests-'));
  const cmd = node("require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},9000)'],{stdio:'inherit'}).unref();console.log('suite ok')");
  const t0 = Date.now();
  const r = await runTests(dir, cmd);
  assert.deepEqual([r.ok, r.skipped, /suite ok/.test(r.output)], [true, false, true]);
  assert.ok(Date.now() - t0 < 7500, `took ${Date.now() - t0} ms`);
  assert.equal((await runTests(dir, node('process.exit(3)'))).ok, false);
  assert.deepEqual(await runTests(dir, '   '), { ok: true, skipped: true, output: '' });
});

test('a test command that never ends is stopped at the timeout and reported as failed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-tests-'));
  const t0 = Date.now();
  const r = await runTests(dir, node('setTimeout(()=>{},60000)'), undefined, 700);
  assert.equal(r.ok, false);
  assert.match(r.output, /ran for more than 1s and was stopped/);
  assert.ok(Date.now() - t0 < 8000);
});

test('tests are not started when the run was already stopped, and stop when it is stopped meanwhile', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-tests-'));
  const done = new AbortController();
  done.abort('pause');
  const r = await runTests(dir, node(`require('node:fs').writeFileSync('ran','x')`), done.signal);
  assert.equal(r.ok, false);
  assert.equal(existsSync(join(dir, 'ran')), false);

  const later = new AbortController();
  setTimeout(() => later.abort('pause'), 400);
  const t0 = Date.now();
  assert.equal((await runTests(dir, node('setTimeout(()=>{},60000)'), later.signal)).ok, false);
  assert.ok(Date.now() - t0 < 8000);
});

test('leftovers of a crashed server are stopped when they still look like what was started', async () => {
  const marker = `clauto-reap-${process.pid}`;
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)', marker], { stdio: 'ignore' });
  const exited = new Promise((r) => child.once('exit', r));
  assert.ok(await waitFor(() => !!child.pid && alive(child.pid)));
  // Too old to still be the same process, or (off Windows, where only the program name is visible) not what was recorded: left alone.
  assert.equal(reapOrphans([{ pid: child.pid!, at: 1, what: marker }]), 0);
  if (process.platform !== 'win32') assert.equal(reapOrphans([{ pid: child.pid!, at: Date.now(), what: 'something-else' }]), 0);
  assert.equal(alive(child.pid!), true);
  assert.equal(reapOrphans([{ pid: child.pid!, at: Date.now(), what: marker }, { pid: 999_999_999, at: Date.now(), what: marker }]), 1);
  await Promise.race([exited, new Promise((r) => setTimeout(r, 8000))]);
  assert.equal(child.exitCode !== null || child.signalCode !== null, true);
});

test('the test command has no stdin to wait on, and gets the project\'s environment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-tests-'));
  const t0 = Date.now();
  const r = await runTests(dir, node("process.stdin.resume();process.stdin.on('end',()=>process.exit(0))"), undefined, 10_000);
  assert.equal(r.ok, true);
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  const env = await runTests(dir, node("process.exit(process.env.PROJ_X === 'on' && process.env.CI === '1' ? 0 : 1)"), undefined, 10_000, { PROJ_X: 'on', CI: '0' });
  assert.equal(env.ok, true);
});

test('the watchdog stops a CLI that goes quiet and reports it as a failed run, not a stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-cli-'));
  const bin = join(dir, 'cli.mjs');
  writeFileSync(bin, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }) + '\\n');\nsetTimeout(() => {}, 60000);\n`);
  chmodSync(bin, 0o755);
  process.env.CLAUTO_CLAUDE_BIN = bin;
  process.env.CLAUTO_RUN_IDLE_MS = '800';
  try {
    const t0 = Date.now();
    const r = await runClaude({ cwd: dir, prompt: 'x', model: 'haiku', effort: 'low' });
    assert.equal(r.ok, false);
    assert.equal(r.killed, false);
    assert.match(r.error ?? '', /produced no output for 1 seconds and was stopped/);
    assert.ok(Date.now() - t0 < 8000);
    process.env.CLAUTO_RUN_IDLE_MS = '60000';
    process.env.CLAUTO_RUN_MAX_MS = '800';
    const long = await runClaude({ cwd: dir, prompt: 'x', model: 'haiku', effort: 'low' });
    assert.equal(long.killed, false);
    assert.match(long.error ?? '', /ran for more than 1 seconds and was stopped/);
  } finally {
    delete process.env.CLAUTO_RUN_IDLE_MS;
    delete process.env.CLAUTO_RUN_MAX_MS;
  }
});
