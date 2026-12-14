import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, unlinkSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newBoardText, parseBoard, findLane, cards, cardTitle, cardBody, serializeBoard, insertCardTop } from '../src/kanban/parser.ts';
import { vaultDenyRules } from '../src/kanban/links.ts';
import type { Effort, Project } from '../../shared/types.ts';

const FAKE = fileURLToPath(new URL('./fake-cli/fake-claude.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'clauto-e2e-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_CLAUDE_BIN = FAKE;
process.env.CLAUTO_CODEX_BIN = fileURLToPath(new URL('./fake-cli/fake-codex.mjs', import.meta.url));
process.env.CLAUTO_NO_DESKTOP = '1';
// No Claude login here, so usage checks go through the fake CLI instead of Claude's real usage report.
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.FAKE_SLOW_MS = '2500';

const { createApp } = await import('../src/app.ts');
const { Db, DEFAULT_SETTINGS } = await import('../src/db.ts');
const { relCost } = await import('../src/usage/lean.ts');
const { autoRung } = await import('../src/usage/presets.ts');
const { sizeCard } = await import('../src/usage/sizing.ts');
const { git, gitOperation } = await import('../src/autopilot/git.ts');
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

let n = 0;
const live: { inst: { autopilot: { pause(): void }; close(): void } }[] = [];
afterEach(() => {
  delete process.env.FAKE_NO_RESOLVE;
  // Always stop timers and watchers, even when a test failed half way.
  // A pause that throws (a test that stubbed the task store) must not keep the board watcher open,
  // or the test process never exits.
  for (const f of live.splice(0)) {
    try {
      f.inst.autopilot.pause();
    } catch (e) {
      console.error('[afterEach] pause failed', e);
    }
    f.inst.close();
  }
});

/** `boardInRepo`: the board lives in the repo, in the given subfolder if a string. `projectSub`: the project folder is that subfolder of the repo. */
function fixture(cardsInThisWeek: string[], opts: { boardInRepo?: boolean | string; projectSub?: string; remote?: boolean } = {}) {
  const base = join(root, `case${++n}`);
  const repo = join(base, 'repo');
  const vault = join(base, 'vault');
  mkdirSync(repo, { recursive: true });
  mkdirSync(vault, { recursive: true });
  sh(repo, 'init', '-q', '-b', 'main');
  sh(repo, 'config', 'user.email', 't@t');
  sh(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'README.md'), '# test\n');
  if (opts.projectSub) {
    mkdirSync(join(repo, opts.projectSub), { recursive: true });
    writeFileSync(join(repo, opts.projectSub, 'code.txt'), 'code\n');
  }
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-qm', 'init');
  const boardDir = typeof opts.boardInRepo === 'string' ? join(repo, opts.boardInRepo) : repo;
  mkdirSync(boardDir, { recursive: true });
  const boardFile = opts.boardInRepo ? join(boardDir, 'Board.md') : join(vault, 'Board.md');
  const b = parseBoard(newBoardText());
  const lane = findLane(b, 'This week')!;
  for (const title of [...cardsInThisWeek].reverse()) insertCardTop(lane, { kind: 'card', lines: [`- [ ] ${title}`] });
  writeFileSync(boardFile, serializeBoard(b));
  if (opts.boardInRepo) {
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-qm', 'board');
  }
  const remote = join(base, 'remote.git');
  if (opts.remote) {
    sh(base, 'init', '-q', '--bare', '-b', 'main', remote);
    sh(repo, 'remote', 'add', 'origin', remote);
    sh(repo, 'push', '-q', '-u', 'origin', 'main');
  }
  const log = join(base, 'fake.log');
  process.env.FAKE_LOG = log;
  const db = new Db(join(base, 'c.db'));
  // Most tests count the CLI's calls one by one; the self-check has tests of its own that turn it back on.
  db.saveSettings({ ...db.getSettings(), selfCheck: false });
  const inst = createApp({ db });
  const f = { base, repo, vault, boardFile, remote, log, db, inst };
  live.push(f);
  return f;
}

/** Adds Codex as a provider, as Settings → Providers & billing does: nothing reads or runs it before. */
function addCodex(f: ReturnType<typeof fixture>) {
  f.db.saveSettings({ ...f.db.getSettings(), providers: ['claude', 'codex'] });
}

function addProject(f: ReturnType<typeof fixture>, extra: Partial<Project> = {}): Project {
  if (extra.provider && extra.provider !== 'claude') addCodex(f);
  return f.db.createProject({
    provider: 'claude',
    leadProvider: 'claude',
    name: 'Test',
    dir: f.repo,
    kanbanPath: f.boardFile,
    testCommand: `node -e "process.exit(require('node:fs').existsSync('FAIL') ? 1 : 0)"`,
    runCommands: [],
    runMode: 'auto',
    runUrl: '',
    dial: 0.5,
    allowedTools: [],
    autoPermissions: true,
    extraInstructions: '',
    baseBranch: 'main',
    pushBranch: '',
    allowPush: false,
    autoDone: false,
    enabled: true,
    // Most tests count the CLI's calls one by one: a card continues another's chat only where a test turns that on.
    chat: 'never',
    chatMaxCards: 5,
    selfCheck: 'inherit',
    testTimeoutMin: 20,
    testAttempts: 3,
    ideas: true,
    env: {},
    dailyCardLimit: 0,
    iconFile: '',
    ...extra,
  });
}

function lanes(file: string): Record<string, string[]> {
  const b = parseBoard(readFileSync(file, 'utf8'));
  return Object.fromEntries(b.lanes.map((l) => [l.name, cards(l).map(cardTitle)]));
}

async function until(fn: () => boolean, ms = 15000, what = 'condition') {
  // Git and CLI process startup is slower on Windows.
  if (process.platform === 'win32') ms *= 3;
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function start(f: ReturnType<typeof fixture>) {
  addProjectIfNone(f);
  f.inst.boot();
  f.inst.autopilot.start();
}

function addProjectIfNone(f: ReturnType<typeof fixture>) {
  if (!f.db.listProjects().length) addProject(f);
}

function stop(f: ReturnType<typeof fixture>) {
  f.inst.autopilot.pause();
  f.inst.close();
}

const PROBE = 'Reply with just: ok';
const allCalls = (log: string) =>
  existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const isIdeas = (c: { args: string[] }) => c.args.some((a) => a.includes('"ideas"'));
const isJoin = (c: { args: string[] }) => c.args.some((a) => a.includes('"related"'));
/** The runs that brainstormed Icebox ideas. */
const ideaCalls = (log: string) => allCalls(log).filter(isIdeas);
/** The runs that decided whether a card continues the chat of the card before it. */
const joinCalls = (log: string) => allCalls(log).filter(isJoin);
/** The runs for cards and usage checks, without the Icebox ideas or branch picks. */
const workCalls = (log: string) => allCalls(log).filter((c) => !isIdeas(c) && !isJoin(c));
/** The runs for cards, without the usage checks sent before work starts or the Icebox ideas. */
const fakeCalls = (log: string) => workCalls(log).filter((c) => c.prompt !== PROBE);

before(() => mkdirSync(process.env.CLAUTO_DATA_DIR!, { recursive: true }));

for (const lead of ['claude', 'codex'] as const) {
  test(`paired autopilot: ${lead} implements and the other provider reviews before committing`, async () => {
    const f = fixture(['Build the paired feature']);
    addProject(f, { provider: 'both', leadProvider: lead });
    start(f);
    await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'paired card in Testing');
    stop(f);
    const task = f.db.sql.prepare('SELECT * FROM tasks').get() as any;
    assert.equal(task.reviewed, 1);
    assert.ok(task.review_session_id && task.review_session_id !== task.session_id);
    const runs = f.db.sql.prepare("SELECT provider, prompt, actual_window, cost_units FROM runs WHERE kind = 'task' ORDER BY id").all() as any[];
    assert.deepEqual(runs.map((r) => r.provider), [lead, lead === 'claude' ? 'codex' : 'claude']);
    assert.match(runs[1].prompt, /Review the implementation/);
    const codex = runs.find((r) => r.provider === 'codex');
    assert.equal(codex.cost_units, null);
    // A Codex run has no dollar cost, but its tokens are set against its own quota: its share of the window is recorded.
    assert.ok(codex.actual_window > 0);
    assert.equal(runs.find((r) => r.provider === 'claude').actual_window > 0, true);
    assert.match(readFileSync(f.boardFile, 'utf8'), /reviewed by/);
    assert.match(readFileSync(f.boardFile, 'utf8'), /Codex 150 tokens/);
    assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.match(sh(f.repo, 'show', `${task.branch}:${lead === 'codex' ? 'codex-work.txt' : 'review.txt'}`), /Codex implementation|Reviewed and fixed/);
  });
}

test('Codex-only autopilot ignores a capped Claude account and uses Codex for ideas too', async () => {
  const f = fixture(['Build with Codex']);
  addProject(f, { provider: 'codex' });
  f.inst.usage.setWeeklyCapHit(true);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Codex card in Testing');
  stop(f);
  const runs = f.db.sql.prepare('SELECT kind, provider FROM runs').all() as any[];
  assert.ok(runs.length >= 2);
  assert.ok(runs.every((r) => r.provider === 'codex'));
  assert.equal(lanes(f.boardFile).Icebox.length, 5);
  assert.equal(f.inst.usage.state().weeklyCapHit, true);
});

test('paired review resumes its own session after a usage limit without repeating implementation', async () => {
  const f = fixture(['[rate-codex] Build with review']);
  const p = addProject(f, { provider: 'both', leadProvider: 'claude' });
  start(f);
  await until(() => f.inst.autopilot.tasks.pending()?.state === 'reviewing' && !f.inst.autopilot.working, 15000, 'review waiting');
  f.inst.autopilot.pause();
  const task = f.inst.autopilot.tasks.pending()!;
  assert.ok(task.review_session_id);
  // Even if settings change, an interrupted task keeps its saved workflow and provider.
  f.db.updateProject(p.id, { ...p, provider: 'codex' });
  assert.equal(await f.inst.autopilot.syncUsage('codex'), true);
  assert.equal(f.inst.runner.usageFor('codex').state().rateLimitedUntil, null);
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'resumed review in Testing');
  stop(f);
  const runs = f.db.sql.prepare("SELECT provider, session_id FROM runs WHERE kind = 'task' ORDER BY id").all() as any[];
  assert.deepEqual(runs.map((r) => r.provider), ['claude', 'codex', 'codex']);
  assert.equal(runs[1].session_id, runs[2].session_id);
  assert.notEqual(runs[0].session_id, runs[1].session_id);
});

test('paired autopilot waits for both accounts and blocks a failed review', async () => {
  const f = fixture(['[error-codex] Review must pass']);
  addProject(f, { provider: 'both', leadProvider: 'claude' });
  f.inst.runner.usageFor('codex').setWeeklyCapHit(true);
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting', 5000, 'paired budget wait');
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) AS n FROM runs WHERE kind = 'task'").get()!.n, 0);
  assert.equal(lanes(f.boardFile)['This week'].length, 1);
  f.inst.runner.usageFor('codex').setWeeklyCapHit(false);
  f.inst.autopilot.wake();
  await until(() => lanes(f.boardFile).Blocked.length === 1, 15000, 'failed review blocked');
  stop(f);
  assert.equal(lanes(f.boardFile).Testing.length, 0);
  assert.match(readFileSync(f.boardFile, 'utf8'), /Review by codex: Task failed/);
});

test('Codex prompt API preserves follow-up sessions and filters provider histories', async () => {
  const f = fixture([]);
  const p = addProject(f);
  addCodex(f);
  const request = { prompt: 'Hello', dial: 0.5, provider: 'codex', projectId: p.id };
  assert.equal((await apiPost(f, '/prompt', { ...request, provider: 'unknown' })).status, 400);
  const sent = await apiPost(f, '/prompt', request);
  assert.equal(sent.status, 200);
  const first = await sent.json() as any;
  await until(() => f.db.sql.prepare('SELECT status FROM runs WHERE id = ?').get(first.runId)?.status === 'done', 5000, 'Codex prompt completion');
  const detail = await apiGet(f, `/runs/${first.runId}`);
  assert.equal(detail.provider, 'codex');
  assert.ok(detail.actualWindow > 0);
  assert.equal(detail.tokens.output, 50);
  assert.equal((await apiPost(f, '/prompt', { ...request, provider: 'claude', resumeRunId: first.runId })).status, 400);
  assert.equal((await apiPost(f, '/prompt', { ...request, projectId: null, resumeRunId: first.runId })).status, 400);
  const continued = await apiPost(f, '/prompt', { prompt: 'Continue', dial: 0.5, projectId: p.id, resumeRunId: first.runId });
  assert.equal(continued.status, 200);
  const next = await continued.json() as any;
  await until(() => f.db.sql.prepare('SELECT status FROM runs WHERE id = ?').get(next.runId)?.status === 'done', 5000, 'follow-up completion');
  const sessions = f.db.sql.prepare('SELECT session_id FROM runs WHERE id IN (?, ?) ORDER BY id').all(first.runId, next.runId) as { session_id: string }[];
  assert.ok(sessions[0].session_id);
  assert.equal(sessions[0].session_id, sessions[1].session_id);
  assert.equal((await apiGet(f, '/runs?provider=codex')).length, 2);
  assert.equal((await apiGet(f, '/runs?provider=claude')).length, 0);
  assert.equal((await apiGet(f, '/state')).providerUsage.codex.window.usedPct, 12);
});

test('happy path: This week → Doing → Testing with a note, a task branch and no push', async () => {
  const f = fixture(['Add feature A', 'Add feature B']);
  addProject(f, { model: 'sonnet', effort: 'medium' });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 2, 20000, 'both cards in Testing');
  stop(f);
  const text = readFileSync(f.boardFile, 'utf8');
  assert.match(text, /- \[ \] Add feature A %%clauto:[0-9a-f]{6}%%\n\t%% ↳ .* · picked up · sonnet\/\w+ · est [\d.]+–[\d.]+% · pinned sonnet\/medium · size \.\d+ \(feature\) %%\n\t%% ↳ .* · made the change · [\d.]+% \(est [\d.]+–[\d.]+%\) · clauto\/add-feature@[0-9a-f]+ · tests pass %%/);
  assert.deepEqual(lanes(f.boardFile)['This week'], []);
  // Work is on task branches; main is untouched and checked out again.
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'log', '--oneline', 'main').split('\n').length, 1);
  // Each card gets its own branch, with a short name from its title.
  const branches = sh(f.repo, 'branch', '--format=%(refname:short)').split('\n').filter((b) => b.startsWith('clauto/'));
  assert.deepEqual(branches, ['clauto/add-feature', 'clauto/add-feature-b']);
  assert.match(sh(f.repo, 'show', `${branches[0]}:work.txt`), /Add feature/);
  assert.equal(joinCalls(f.log).length, 0);
  // Card notes and history.
  const events = f.db.sql.prepare("SELECT to_lane FROM board_events WHERE actor = 'ai' ORDER BY id").all() as { to_lane: string }[];
  // The Icebox is filled once, before the first card; the second card finds it full.
  assert.deepEqual(events.map((e) => e.to_lane), [...Array(5).fill('Icebox'), 'Doing', 'Testing', 'Doing', 'Testing']);
  // A finished move records the model and effort, and each model's share of what the task spent.
  const done = f.db.sql.prepare("SELECT model, effort, split FROM board_events WHERE to_lane = 'Testing' ORDER BY id LIMIT 1").get() as { model: string; effort: string; split: string };
  assert.equal(done.model, 'sonnet');
  assert.ok(done.effort);
  assert.deepEqual(JSON.parse(done.split), [
    { model: 'claude-sonnet-5', pct: 80 },
    { model: 'claude-haiku-4-5', pct: 20 },
  ]);
  // The prompt the CLI got is exactly the card, with the rules only in the appended system prompt.
  const first = fakeCalls(f.log)[0];
  assert.equal(first.prompt, 'Add feature A');
  assert.ok(first.args.includes('--append-system-prompt'));
  // The rules ask for the whole card, checked, not just a first pass at it.
  const rules = first.args[first.args.indexOf('--append-system-prompt') + 1];
  assert.match(rules, /Do everything the card asks for/);
  assert.match(rules, /study how the app's existing UI is built/);
  assert.match(rules, /build or type-check the project and run its tests/);
  const allowed = first.args.slice(first.args.indexOf('--allowedTools') + 1, first.args.indexOf('--disallowedTools'));
  assert.ok(!allowed.some((a: string) => a.includes('push')));
  assert.ok(first.args.includes('Bash(git push:*)'));
  // Usage is tracked from the reported limits.
  assert.equal(f.inst.usage.state().source, 'server');
});

test('unresolved needs input gets bounded recovery before Blocked with the question', async () => {
  const f = fixture(['[needs-input] Pick a database']);
  start(f);
  await until(() => lanes(f.boardFile).Blocked.length === 1, 15000, 'Blocked');
  stop(f);
  assert.match(readFileSync(f.boardFile, 'utf8'), /⛔ Needs input: Which database should I use\?/);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 3);
  assert.ok(calls.slice(1).every((c) => c.resume === calls[0].session));
  assert.match(calls[1].prompt, /never bypass the permission/);
});

for (const marker of ['needs-once', 'incomplete-once', 'remaining-once', 'malformed-once', 'unverified-once']) {
  test(`${marker}: autopilot continues unfinished work in the same session`, async () => {
    const f = fixture([`[${marker}] Finish the entire feature`]);
    start(f);
    await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'recovered card');
    stop(f);
    const calls = fakeCalls(f.log);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].resume, calls[0].session);
    assert.match(calls[1].prompt, /Clauto could not accept/);
    assert.match(calls[1].prompt, /Finish the entire feature/);
    const t = f.db.sql.prepare('SELECT * FROM tasks').get() as any;
    assert.equal(t.completion_retries, 1);
    assert.equal(t.pending_prompt, null);
    assert.equal(t.outcome, 'f', 'recovered work must not teach the router that this was a clean first pass');
  });
}

test('repeated malformed completion reports never reach Testing', async () => {
  const f = fixture(['[malformed] Finish the feature']);
  start(f);
  await until(() => lanes(f.boardFile).Blocked.length === 1, 15000, 'malformed card blocked');
  stop(f);
  assert.equal(fakeCalls(f.log).length, 3);
  assert.equal(lanes(f.boardFile).Testing.length, 0);
  assert.match(readFileSync(f.boardFile, 'utf8'), /valid completion report/);
});

for (const marker of ['needs-once', 'error-once', 'fail-tests']) {
test(`${marker}: recovery waits at the budget and retains its exact instruction after a restart`, async () => {
  const f = fixture([`[${marker}] Resolve the existing convention`]);
  const run = f.inst.runner.run.bind(f.inst.runner);
  f.inst.runner.run = async (params) => {
    const result = await run(params);
    if (params.kind === 'task') f.inst.usage.applyRate({ status: 'allowed', windowPct: 90, windowResetsAt: Date.now() + 3600_000, weekPct: 10, weekResetsAt: Date.now() + 86400_000 });
    return result;
  };
  start(f);
  await until(() => !!f.inst.autopilot.tasks.pending()?.attempts && !f.inst.autopilot.working, 15000, 'recovery waiting at budget');
  f.inst.autopilot.pause();
  const task = f.inst.autopilot.tasks.pending()!;
  assert.equal(task.attempts, 1);
  assert.match(task.pending_prompt!, marker === 'needs-once' ? /Which database should I use/ : marker === 'error-once' ? /previous attempt ended with an error/ : /Fix the problem/);
  assert.equal(fakeCalls(f.log).length, 1, 'no extra AI run after the budget is reached');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  f.inst.close();

  const inst = createApp({ db: f.db });
  live.push({ inst });
  inst.usage.applyRate({ status: 'allowed', windowPct: 10, windowResetsAt: Date.now() + 3600_000, weekPct: 10, weekResetsAt: Date.now() + 86400_000 });
  inst.boot();
  inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'recovery finished after restart');
  inst.autopilot.pause();
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session);
  assert.equal(calls[1].prompt, task.pending_prompt);
});
}

test('two repair runs can finish tests that the first repair did not fix', async () => {
  const f = fixture(['[second-fix] Repair both failures']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'second repair passed');
  stop(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 3);
  assert.ok(calls.slice(1).every((c) => c.resume === calls[0].session));
  assert.match(calls[2].prompt, /attempt 3 of 3/);
  assert.equal((f.db.sql.prepare('SELECT test_fails FROM tasks').get() as any).test_fails, 2);
});

test('failing tests get one fix attempt in the same session, then pass', async () => {
  const f = fixture(['[fail-tests] Flaky thing']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session);
  assert.match(calls[1].prompt, /`node -e [^`]*FAIL[^`]*` failed\. This is attempt 2 of 3/);
  assert.match(calls[1].prompt, /Card: \[fail-tests\] Flaky thing/);
  assert.match(calls[1].prompt, /never weaken, skip or delete tests/);
});

const selfChecking = (f: ReturnType<typeof fixture>) => f.db.saveSettings({ ...f.db.getSettings(), selfCheck: true });

test('a finished card gets one check of its own work in the same session before Clauto takes it', async () => {
  assert.equal(DEFAULT_SETTINGS.selfCheck, true, 'on by default');
  const f = fixture(['Add a thing everywhere']);
  selfChecking(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session, 'the check continues the card\'s own session');
  assert.match(calls[1].prompt, /^Before Clauto takes your work/);
  assert.match(calls[1].prompt, /git diff/);
  assert.match(calls[1].prompt, /Card:\nAdd a thing everywhere\n/);
  assert.match(rulesOf(calls[1]), /running unattended for Clauto/, 'with the same rules as the work itself');
  const t = f.db.sql.prepare('SELECT * FROM tasks').get() as any;
  assert.equal(t.reviewed, 1);
  assert.equal(t.state, 'testing');
  // Its changes are committed with the card's.
  assert.equal(sh(f.repo, 'show', `${t.branch}:work.txt`).split('\n').length, 2);
});

test('the self-check comes before the tests and reviews a test repair again', async () => {
  const f = fixture(['[fail-tests] Flaky thing']);
  selfChecking(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  const calls = fakeCalls(f.log);
  assert.deepEqual(calls.map((c) => /^Before Clauto takes your work/.test(c.prompt) ? 'check' : /failed\. This is attempt/.test(c.prompt) ? 'fix' : 'work'), ['work', 'check', 'fix', 'check']);
});

test('Fast still checks completeness; only disabling self-check skips it', async () => {
  const fast = fixture(['Add a thing']);
  selfChecking(fast);
  addProject(fast);
  fast.inst.autopilot.setEffort('fast');
  start(fast);
  await until(() => lanes(fast.boardFile).Testing.length === 1, 15000, 'Testing on Fast');
  stop(fast);
  assert.equal(fakeCalls(fast.log).length, 2);

  const off = fixture(['Add a thing']);
  start(off);
  await until(() => lanes(off.boardFile).Testing.length === 1, 15000, 'Testing with the check off');
  stop(off);
  assert.equal(fakeCalls(off.log).length, 1);
});

test('a self-check with a lost session starts a fresh review instead of accepting unchecked work', async () => {
  const f = fixture(['[lose-session] Add a thing']);
  selfChecking(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  assert.equal(fakeCalls(f.log).length, 3);
  assert.equal(fakeCalls(f.log)[2].resume, null);
  assert.match(fakeCalls(f.log)[2].prompt, /^Before Clauto takes your work/);
  const t = f.db.sql.prepare('SELECT * FROM tasks').get() as any;
  assert.equal(t.summary, 'made the change');
  assert.ok(sh(f.repo, 'show', `${t.branch}:work.txt`));
});

for (const persistent of [false, true]) {
  test(`a ${persistent ? 'persistent' : 'transient'} self-check failure ${persistent ? 'blocks unchecked work' : 'recovers'}`, async () => {
    const f = fixture([`[${persistent ? 'check-error' : 'check-error-once'}] Check the implementation`]);
    selfChecking(f);
    start(f);
    await until(() => lanes(f.boardFile)[persistent ? 'Blocked' : 'Testing'].length === 1, 15000, 'check settled');
    stop(f);
    const task = f.db.sql.prepare('SELECT * FROM tasks').get() as any;
    assert.equal(task.reviewed, persistent ? 0 : 1);
    assert.equal(task.review_retries, persistent ? 3 : 1);
    assert.equal(fakeCalls(f.log).length, persistent ? 4 : 3);
    if (persistent) assert.match(task.blocked_reason, /Self-check: simulated check failure/);
  });
}

test('a transient paired review failure resumes the reviewer without rerunning implementation', async () => {
  const f = fixture(['[error-once-codex] Review the full feature']);
  addProject(f, { provider: 'both', leadProvider: 'claude' });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'paired review recovered');
  stop(f);
  const runs = f.db.sql.prepare("SELECT provider, session_id FROM runs WHERE kind = 'task' ORDER BY id").all() as any[];
  assert.deepEqual(runs.map((r) => r.provider), ['claude', 'codex', 'codex']);
  assert.equal(runs[1].session_id, runs[2].session_id);
  assert.equal((f.db.sql.prepare('SELECT review_retries FROM tasks').get() as any).review_retries, 1);
});

test('tests failing after two repairs → Blocked, WIP committed on the branch, tree clean', async () => {
  const f = fixture(['[fail-twice] Broken thing', 'Next card']);
  start(f);
  await until(() => lanes(f.boardFile).Blocked.length === 1 && lanes(f.boardFile).Testing.length === 1, 20000, 'Blocked + next card done');
  stop(f);
  assert.match(readFileSync(f.boardFile, 'utf8'), /⛔ Tests failed after 3 attempts/);
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('dirty working tree puts the project on hold without touching any card', async () => {
  const f = fixture(['Some card', 'Another card']);
  writeFileSync(join(f.repo, 'uncommitted.txt'), 'x');
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting', 10000, 'waiting');
  assert.match(f.inst.autopilot.status.reason, /uncommitted changes in the repo \(uncommitted\.txt\)/);
  assert.deepEqual(lanes(f.boardFile)['This week'], ['Some card', 'Another card']);
  assert.equal(fakeCalls(f.log).length, 0);
  // Once the user commits, work continues.
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'user work');
  f.inst.autopilot.wake();
  await until(() => lanes(f.boardFile).Testing.length === 2, 15000, 'both cards done');
  stop(f);
});

test('a board inside the repo is never committed as the AI’s work, and autoDone moves to Done', async () => {
  const f = fixture(['Inside card'], { boardInRepo: true });
  addProject(f, { autoDone: true });
  start(f);
  await until(() => lanes(f.boardFile).Done.length === 1, 15000, 'Done');
  stop(f);
  const branch = sh(f.repo, 'branch', '--format=%(refname:short)').split('\n').find((b) => b.startsWith('clauto/'))!;
  const files = sh(f.repo, 'diff', '--name-only', `main...${branch}`);
  assert.equal(files, 'work.txt');
  assert.match(readFileSync(f.boardFile, 'utf8'), /\*\*Complete\*\*\n- \[x\] Inside card/);
});

test('pause after task lets the current task finish, then stops', async () => {
  const f = fixture(['[slow] First', 'Second']);
  start(f);
  await until(() => f.inst.autopilot.status.current?.title === '[slow] First', 5000, 'working on the card');
  f.inst.autopilot.pauseAfterTask();
  assert.equal(f.inst.autopilot.status.mode, 'pausing');
  await until(() => f.inst.autopilot.status.mode === 'off', 15000, 'off');
  f.inst.close();
  assert.deepEqual(lanes(f.boardFile).Testing, ['[slow] First']);
  assert.deepEqual(lanes(f.boardFile)['This week'], ['Second']);
});

/** Start the slow card and pause once its run has a session to come back to. */
async function pauseMidTask(f: ReturnType<typeof fixture>) {
  start(f);
  await until(() => fakeCalls(f.log).length === 1 && !!f.inst.autopilot.tasks.pending()?.session_id, 5000, 'AI working on the card');
  f.inst.autopilot.pause();
  assert.equal(f.inst.autopilot.status.mode, 'paused');
  await until(() => !f.inst.autopilot.working, 5000, 'run killed');
}

test('pause kills the run at once without blocking the card; start continues the same session', async () => {
  const f = fixture(['[slow] First', 'Second']);
  await pauseMidTask(f);
  const a = f.inst.autopilot.status;
  assert.equal(a.mode, 'paused');
  assert.equal(a.enabled, false);
  assert.equal(a.current?.title, '[slow] First');
  assert.deepEqual(lanes(f.boardFile).Doing, ['[slow] First']);
  assert.deepEqual(lanes(f.boardFile).Blocked, []);
  assert.equal(f.inst.autopilot.tasks.pending()?.state, 'running');

  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 2, 20000, 'both cards in Testing');
  stop(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.filter((c) => !c.resume && c.prompt === '[slow] First').length, 1);
  assert.equal(calls[1].resume, calls[0].session);
});

test('stop while paused blocks the paused card', async () => {
  const f = fixture(['[slow] Stop me']);
  await pauseMidTask(f);
  await f.inst.autopilot.stopNow();
  assert.equal(f.inst.autopilot.status.mode, 'off');
  assert.equal(f.inst.autopilot.status.current, null);
  assert.equal(f.inst.autopilot.tasks.pending(), undefined);
  stop(f);
  assert.deepEqual(lanes(f.boardFile).Blocked, ['[slow] Stop me']);
});

test('a restart while paused stays paused and keeps the task for later', async () => {
  const f = fixture(['[slow] Remember me']);
  await pauseMidTask(f);
  f.inst.close();

  const inst = createApp({ db: f.db });
  live.push({ inst });
  inst.boot();
  assert.equal(inst.autopilot.status.mode, 'paused');
  assert.equal(inst.autopilot.status.current?.title, '[slow] Remember me');
  inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card finished after resume');
  const calls = fakeCalls(f.log);
  assert.equal(calls[1].resume, calls[0].session);
});

test('weekly cap stops all prompting until the limits change', async () => {
  const f = fixture(['Capped card']);
  addProject(f);
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 10, windowResetsAt: Date.now() + 3600_000, weekPct: 85, weekResetsAt: Date.now() + 86400_000 });
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting', 5000, 'waiting');
  assert.match(f.inst.autopilot.status.reason, /weekly cap of 80% reached/);
  assert.equal(f.inst.usage.state().weeklyCapHit, true);
  assert.equal(fakeCalls(f.log).length, 0);
  // Raising the cap is "changing the restrictions".
  const res = await f.inst.app.request('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ weeklyCapPct: 95 }),
    headers: { 'content-type': 'application/json' },
  }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
  assert.equal(res.status, 200);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card runs after raising the cap');
  stop(f);
});

test("planned by day, autopilot waits for the next plan day once today's share is used, without tripping the weekly cap", async () => {
  // With the weekly reset three days away it is the fifth plan day, whatever the weekday (a Sunday has no special share any more).
  const f = fixture(['Planned card']);
  addProject(f);
  f.db.saveSettings({ ...f.db.getSettings(), weeklyRamp: true });
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 10, windowResetsAt: Date.now() + 3600_000, weekPct: 79, weekResetsAt: Date.now() + 3 * 86400_000 });
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting', 5000, 'waiting');
  assert.match(f.inst.autopilot.status.reason, /today's share of the weekly cap used/);
  assert.equal(f.inst.usage.state().weeklyCapHit, false);
  stop(f);
  assert.equal(fakeCalls(f.log).length, 0);
});

test("a used-up day share waits for the next plan day, counted from the weekly reset's time, not for midnight", async () => {
  const f = fixture(['Planned card']);
  addProject(f);
  f.db.saveSettings({ ...f.db.getSettings(), weeklyRamp: true });
  const reset = Date.now() + 3 * 86400_000 + 5 * 3600_000 + 17 * 60_000;
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 10, windowResetsAt: Date.now() + 3600_000, weekPct: 79, weekResetsAt: reset });
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting', 5000, 'waiting');
  const gate = f.inst.autopilot.gate(0);
  stop(f);
  assert.equal(gate?.kind, 'day');
  assert.match(gate!.reason, /today's share of the weekly cap used \(79% of the \d+% planned through \w+day\) — continues /);
  // The wait ends 24 hours on from a multiple of the reset time: its time of day, within the next 24 hours.
  assert.equal(Math.abs((gate!.until - reset) % 86_400_000), 0);
  assert.ok(gate!.until > Date.now() && gate!.until - Date.now() <= 86_400_000);
  assert.equal(new Date(gate!.until).getMinutes(), new Date(reset).getMinutes());
  assert.equal(fakeCalls(f.log).length, 0);
});

test('weekly cap with auto-resume sleeps until the remembered weekly reset', async () => {
  const f = fixture(['Capped card']);
  addProject(f);
  f.db.saveSettings({ ...f.db.getSettings(), resumeOnWeeklyReset: true });
  const weekResetsAt = Date.now() + 3 * 86400_000;
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 10, windowResetsAt: Date.now() + 3600_000, weekPct: 85, weekResetsAt });
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting', 5000, 'waiting');
  assert.match(f.inst.autopilot.status.reason, /resumes after the weekly reset/);
  assert.equal(f.inst.usage.state().week.resetsAt, weekResetsAt);
  stop(f);
  assert.equal(fakeCalls(f.log).length, 0);
});

test('5-hour budget used → waits for the window reset', async () => {
  const f = fixture(['Budget card']);
  addProject(f);
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 70, windowResetsAt: Date.now() + 3600_000, weekPct: 10, weekResetsAt: Date.now() + 86400_000 });
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting', 5000, 'waiting');
  assert.match(f.inst.autopilot.status.reason, /5-hour budget used/);
  stop(f);
  assert.equal(fakeCalls(f.log).length, 0);
});

test('API auth: LAN needs the PIN, localhost and tailnet do not', async () => {
  const f = fixture([]);
  const req = (path: string, addr: string, init: RequestInit = {}) => f.inst.app.request(path, init, { incoming: { socket: { remoteAddress: addr } } });
  const json = { 'content-type': 'application/json' };
  assert.equal((await req('/api/state', '127.0.0.1')).status, 200);
  assert.equal((await req('/api/state', '100.100.1.2')).status, 200);
  assert.equal((await req('/api/state', '192.168.1.50')).status, 401);
  const setPin = await req('/api/pin', '192.168.1.50', { method: 'POST', headers: json, body: JSON.stringify({ pin: '123456' }) });
  assert.equal(setPin.status, 401);
  assert.equal((await req('/api/pin', '127.0.0.1', { method: 'POST', headers: json, body: JSON.stringify({ pin: '123456' }) })).status, 200);
  const login = await req('/api/auth/pin', '192.168.1.50', { method: 'POST', headers: json, body: JSON.stringify({ pin: '123456' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await req('/api/state', '192.168.1.50', { headers: { cookie } })).status, 200);
  f.inst.close();
});

test('crash mid-task (kill -9) → restart resumes the same session; nothing runs twice', async () => {
  const f = fixture(['[slow] Survive a crash', 'After crash']);
  addProject(f);
  f.inst.close();
  f.db.sql.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const dataDir = join(f.base, 'data');
  mkdirSync(dataDir);
  // Point the server at the same DB the fixture created.
  copyFileSync(join(f.base, 'c.db'), join(dataDir, 'clauto.db'));
  const port = 47000 + Math.floor(Math.random() * 1000);
  const env = { ...process.env, CLAUTO_DATA_DIR: dataDir, FAKE_LOG: f.log, FAKE_SLOW_MS: '4000' };
  const serve = (): ChildProcess => spawn(process.execPath, [CLI, 'serve', '--port', String(port), '--host', '127.0.0.1'], { env, stdio: 'ignore' });
  const api = (path: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${port}${path}`, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}).then((r) => r.json());
  const waitUp = async () => {
    for (let i = 0; i < 100; i++) {
      try {
        await api('/api/state');
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    throw new Error('server did not start');
  };

  let server = serve();
  await waitUp();
  await api('/api/autopilot', { action: 'start' });
  await until(() => fakeCalls(f.log).length === 1, 10000, 'first run started');
  await new Promise((r) => setTimeout(r, 300));
  server.kill('SIGKILL');
  await new Promise((r) => server.once('exit', r));
  assert.deepEqual(lanes(f.boardFile).Doing, ['[slow] Survive a crash']);

  server = serve();
  await waitUp();
  await until(() => lanes(f.boardFile).Testing.length === 2, 30000, 'both cards finished after restart');
  server.kill('SIGTERM');
  await new Promise((r) => server.once('exit', r));

  const calls = fakeCalls(f.log);
  const fresh = calls.filter((c) => !c.resume);
  // The crashed card ran fresh exactly once; after restart it was resumed, not restarted.
  assert.equal(fresh.filter((c) => c.prompt === '[slow] Survive a crash').length, 1);
  assert.ok(calls.some((c) => c.resume === fresh[0].session && c.prompt === fresh[0].prompt), 'the interrupted run keeps its exact saved instruction');
  assert.equal(fresh.filter((c) => c.prompt === 'After crash').length, 1);
});

test('usage limit mid-task: remembers the reset, waits, then resumes the same session', async () => {
  const f = fixture(['[ratelimit] Big job']);
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting', 10000, 'waiting on the limit');
  const st = f.inst.usage.state();
  assert.ok(st.rateLimitedUntil && st.rateLimitedUntil > Date.now() + 50 * 60_000, 'reset time remembered');
  assert.match(f.inst.autopilot.status.reason, /usage limit hit, resets/);
  assert.deepEqual(lanes(f.boardFile).Doing, ['[ratelimit] Big job']);
  // The window resets.
  f.inst.usage.clearRateLimited();
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 1, windowResetsAt: Date.now() + 5 * 3600_000, weekPct: 10, weekResetsAt: Date.now() + 86400_000 });
  f.inst.autopilot.wake();
  await until(() => lanes(f.boardFile).Testing.length === 1, 10000, 'Testing after reset');
  stop(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session);
});

test('Codex sandbox startup failure leaves cards queued without blocking or starting task work', async () => {
  const f = fixture(['[sandbox-error-codex] First job', 'Second job']);
  addProject(f, { provider: 'codex' });
  start(f);
  await until(() => /unavailable/.test(f.inst.autopilot.status.reason), 10000, 'waiting on sandbox setup');
  assert.equal(f.inst.autopilot.status.mode, 'waiting');
  const l = lanes(f.boardFile);
  assert.deepEqual(l.Blocked, []);
  assert.deepEqual(l['This week'], ['[sandbox-error-codex] First job', 'Second job']);
  assert.deepEqual(l.Doing, []);
  assert.equal(f.db.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()!.n, 0);
  const runs = f.db.sql.prepare("SELECT * FROM runs WHERE kind = 'task'").all();
  assert.equal(runs.length, 0);
  stop(f);
});

test('Claude down: cards wait instead of being blocked, checks back off, then the task resumes', async () => {
  const f = fixture(['First job', 'Second job']);
  const downFile = join(f.base, 'down');
  writeFileSync(downFile, '');
  process.env.FAKE_DOWN = downFile;
  try {
    start(f);
    await until(() => /unavailable/.test(f.inst.autopilot.status.reason), 10000, 'waiting on the outage');
    assert.equal(f.inst.autopilot.status.mode, 'waiting');
    // The usage check before the first card already found the outage, so no card was touched.
    const l = lanes(f.boardFile);
    assert.deepEqual([l.Doing, l['This week'], l.Blocked], [[], ['First job', 'Second job'], []]);
    assert.equal(f.db.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()!.n, 0);
    type Down = { checks: number; nextCheckAt: number } | null;
    const down = () => f.db.getMeta<Down>('providerDown', null);
    assert.ok(down()!.nextCheckAt > Date.now() + 50_000, 'first check about a minute out');

    // A check while still down backs off further.
    f.db.setMeta('providerDown', { ...down(), nextCheckAt: Date.now() });
    f.inst.autopilot.wake();
    await until(() => down()?.checks === 1, 10000, 'second check');
    assert.ok(down()!.nextCheckAt > Date.now() + 110_000, 'wait doubled');

    // Claude comes back.
    unlinkSync(downFile);
    f.db.setMeta('providerDown', { ...down(), nextCheckAt: Date.now() });
    f.inst.autopilot.wake();
    await until(() => lanes(f.boardFile).Testing.length === 2, 20000, 'both cards done after recovery');
    assert.equal(down(), null);
    stop(f);
    const calls = fakeCalls(f.log);
    // Nothing ran twice from scratch.
    assert.equal(calls.filter((c) => !c.resume && c.prompt.startsWith('First job')).length, 1);
    assert.equal(calls.filter((c) => !c.resume && c.prompt.startsWith('Second job')).length, 1);
  } finally {
    delete process.env.FAKE_DOWN;
  }
});

test('without Claude\'s usage report, limits are checked with a prompt only right before work, and only when stale', async () => {
  const f = fixture([]);
  start(f);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(allCalls(f.log).length, 0, 'no checks while there is nothing to do');

  // A card arrives and no limits are known yet: one check, then the card.
  const b = parseBoard(readFileSync(f.boardFile, 'utf8'));
  insertCardTop(findLane(b, 'This week')!, { kind: 'card', lines: ['- [ ] First'] });
  writeFileSync(f.boardFile, serializeBoard(b));
  await until(() => lanes(f.boardFile).Testing.length === 1, 10000, 'first card done');
  assert.deepEqual(workCalls(f.log).map((c) => c.prompt.split('\n')[0]).slice(0, 2), [PROBE, 'First']);

  // The run just reported the limits, so the next card starts without another check.
  const b2 = parseBoard(readFileSync(f.boardFile, 'utf8'));
  insertCardTop(findLane(b2, 'This week')!, { kind: 'card', lines: ['- [ ] Second'] });
  writeFileSync(f.boardFile, serializeBoard(b2));
  await until(() => lanes(f.boardFile).Testing.length === 2, 10000, 'second card done');
  stop(f);
  assert.equal(allCalls(f.log).filter((c) => c.prompt === PROBE).length, 1);
});

test('a limit hit with no known reset waits out the 5-hour window, then checks before resuming', async () => {
  const f = fixture(['Later']);
  f.db.setMeta('limitHitUnknown', Date.now() - 60_000);
  start(f);
  await until(() => /checking again/.test(f.inst.autopilot.status.reason), 10000, 'waiting on the guessed reset');
  assert.equal(allCalls(f.log).length, 0, 'no checks while waiting');
  // The window has passed.
  f.db.setMeta('limitHitUnknown', Date.now() - 5 * 3600_000 - 1);
  f.inst.autopilot.wake();
  await until(() => lanes(f.boardFile).Testing.length === 1, 10000, 'card done after the reset');
  stop(f);
  assert.deepEqual(workCalls(f.log).map((c) => c.prompt.split('\n')[0]).slice(0, 2), [PROBE, 'Later']);
});

test('a card the user moves back to This week is logged and runs as a new round', async () => {
  const f = fixture(['[needs-input] Choose a DB']);
  start(f);
  await until(() => lanes(f.boardFile).Blocked.length === 1, 10000, 'Blocked');
  // The user answers on the card (removing the marker) and drags it back, e.g. in Obsidian.
  const b = parseBoard(readFileSync(f.boardFile, 'utf8'));
  const blocked = findLane(b, 'Blocked')!;
  const card = cards(blocked)[0];
  blocked.items.splice(blocked.items.indexOf(card), 1);
  card.lines[0] = card.lines[0].replace('[needs-input] ', '');
  card.lines.push('\tUse SQLite.');
  insertCardTop(findLane(b, 'This week')!, card);
  writeFileSync(f.boardFile, serializeBoard(b));
  await until(() => lanes(f.boardFile).Testing.length === 1, 10000, 'Testing after requeue');
  stop(f);
  const userMoves = f.db.sql.prepare("SELECT from_lane, to_lane FROM board_events WHERE actor = 'user'").all() as { from_lane: string; to_lane: string }[];
  assert.deepEqual(userMoves.map((m) => `${m.from_lane}→${m.to_lane}`), ['Blocked→This week']);
  const rounds = f.db.sql.prepare('SELECT round, state FROM tasks ORDER BY id').all() as { round: number; state: string }[];
  assert.deepEqual(rounds.map((r) => `${r.round}:${r.state}`), ['1:blocked', '2:testing']);
  assert.match(fakeCalls(f.log).at(-1).prompt, /Choose a DB\n\n[\s\S]*⛔ Needs input[\s\S]*Use SQLite\./);
  // The blocked round's WIP commit is folded into the finished card's single commit.
  const branch = sh(f.repo, 'branch', '--format=%(refname:short)').split('\n').find((b) => b.startsWith('clauto/'))!;
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${branch}`), '1');
  assert.equal(sh(f.repo, 'diff', '--name-only', `main...${branch}`), 'partial.txt\nwork.txt');
  assert.doesNotMatch(sh(f.repo, 'log', '--format=%B', `main..${branch}`), /wip/);
});

test('the AI splits its work into the commits it proposes, without attribution lines', async () => {
  const f = fixture(['[split] Two parts']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  const branch = sh(f.repo, 'branch', '--format=%(refname:short)').split('\n').find((b) => b.startsWith('clauto/'))!;
  assert.deepEqual(sh(f.repo, 'log', '--reverse', '--format=%s', `main..${branch}`).split('\n'), ['Add a', 'Add b and the work log']);
  assert.equal(sh(f.repo, 'show', '--format=', '--name-only', `${branch}~1`), 'a.txt');
  // Files no commit claimed (work.txt) go into the last one instead of an extra commit.
  assert.equal(sh(f.repo, 'show', '--format=', '--name-only', branch), 'b.txt\nwork.txt');
  const bodies = sh(f.repo, 'log', '--format=%B', `main..${branch}`);
  assert.doesNotMatch(bodies, /co-authored-by|generated with|anthropic/i);
  assert.match(bodies, /Card: [0-9a-f]{6}/);
  assert.match(readFileSync(f.boardFile, 'utf8'), /@[0-9a-f]+ \(2 commits\)/);
  // Claude itself is told not to add attribution either.
  const args: string[] = fakeCalls(f.log)[0].args;
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.deepEqual([settings.includeCoAuthoredBy, settings.attribution], [false, { commit: '', pr: '' }]);
  // Nor can it reach the board through its own tools: Clauto hands it the card. (The rule's path syntax is links.ts's business, per platform.)
  const boardRule = vaultDenyRules([f.boardFile], f.repo)[0];
  assert.match(boardRule, /^Read\(.*Board\.md\)$/);
  assert.ok(settings.permissions.deny.includes(boardRule));
  // Git writes are Clauto's job, not the AI's.
  const denied = args.slice(args.indexOf('--disallowedTools') + 1);
  for (const verb of ['commit', 'checkout', 'switch', 'branch', 'reset', 'rebase', 'merge', 'stash', 'push', 'tag']) assert.ok(denied.includes(`Bash(git ${verb}:*)`), verb);
  assert.equal(new Set(denied).size, denied.length);
});

test('before a card starts, the Icebox is topped up to exactly 5 of the AI\'s own ideas', async () => {
  const f = fixture(['First card', 'Second card']);
  // The user's own Icebox cards stay and don't count toward the 5.
  const b = parseBoard(readFileSync(f.boardFile, 'utf8'));
  insertCardTop(findLane(b, 'Icebox')!, { kind: 'card', lines: ['- [ ] My own idea'] });
  writeFileSync(f.boardFile, serializeBoard(b));
  addProject(f);
  f.inst.boot();
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'first card done');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 15000, 'paused');

  const icebox = lanes(f.boardFile).Icebox;
  assert.equal(icebox.length, 6);
  assert.equal(icebox[0], 'My own idea');
  assert.ok(icebox.slice(1).every((t) => /^Idea /.test(t)));
  const text = readFileSync(f.boardFile, 'utf8');
  assert.match(text, /- \[ \] Idea \S+ %%clauto:[0-9a-f]{6}%%\n\tWhy idea 1 helps\.\n\t%% ↳ .* · idea from Clauto %%/);
  // Ideas come first, from a read-only run that knows what's already on the board.
  const calls = allCalls(f.log).filter((c) => c.prompt !== PROBE);
  assert.ok(isIdeas(calls[0]));
  assert.equal(calls[1].prompt, 'First card');
  assert.match(calls[0].prompt, /Suggest 5 new ideas[\s\S]*- My own idea\n- First card\n- Second card/);
  const args: string[] = calls[0].args;
  const allowed = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools'));
  assert.ok(allowed.includes('Read') && !allowed.includes('Edit') && !allowed.includes('Write'));
  assert.deepEqual(args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--disallowedTools') + 4), ['Edit', 'Write', 'NotebookEdit']);

  // The user takes one idea into the Backlog and deletes another: exactly two new ones replace them.
  const b2 = parseBoard(readFileSync(f.boardFile, 'utf8'));
  const ice = findLane(b2, 'Icebox')!;
  const [, taken, dropped] = cards(ice);
  ice.items.splice(ice.items.indexOf(taken), 1);
  ice.items.splice(ice.items.indexOf(dropped), 1);
  insertCardTop(findLane(b2, 'Backlog')!, taken);
  writeFileSync(f.boardFile, serializeBoard(b2));
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 2, 15000, 'second card done');
  stop(f);
  assert.equal(ideaCalls(f.log).length, 2);
  assert.match(ideaCalls(f.log)[1].prompt, /^Suggest 2 new ideas/);
  const after = lanes(f.boardFile);
  assert.equal(after.Icebox.length, 6);
  assert.equal(after.Backlog.length, 1);
});

test('ideas run on the model and effort chosen in Settings, not the card\'s', async () => {
  const f = fixture(['Expensive card']);
  addProject(f, { model: 'opus', effort: 'max' });
  // An Opus/max estimate would otherwise not fit the default 5-hour budget.
  f.db.saveSettings({ ...f.db.getSettings(), windowBudgetPct: 100 });
  assert.deepEqual(f.db.getSettings().ideas, { model: 'sonnet', effort: 'medium' });
  const put = (body: unknown) =>
    f.inst.app.request('/api/settings', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
  assert.equal((await put({ ideas: { model: 'haiku', effort: 'high' } })).status, 200);
  // A bad pick keeps the previous one.
  await put({ ideas: { model: '', effort: 'huge' } });
  assert.deepEqual(f.db.getSettings().ideas, { model: 'haiku', effort: 'high' });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card done');
  stop(f);
  const flags = (c: { args: string[] }) => [c.args[c.args.indexOf('--model') + 1], c.args[c.args.indexOf('--effort') + 1]];
  assert.deepEqual(flags(ideaCalls(f.log)[0]), ['haiku', 'high']);
  assert.deepEqual(flags(fakeCalls(f.log)[0]), ['opus', 'max']);
  const run = f.db.sql.prepare("SELECT model, effort FROM runs WHERE kind = 'ideas'").get() as { model: string; effort: string };
  assert.deepEqual([run.model, run.effort], ['haiku', 'high']);
});

test('a run that returns no usable ideas doesn\'t hold up the card', async () => {
  const f = fixture(['[bad-ideas] Card']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card done');
  stop(f);
  assert.equal(ideaCalls(f.log).length, 1);
  assert.deepEqual(lanes(f.boardFile).Icebox, []);
});

const local = { incoming: { socket: { remoteAddress: '127.0.0.1' } } };
const apiGet = async (f: ReturnType<typeof fixture>, path: string): Promise<any> => (await f.inst.app.request(`/api${path}`, {}, local)).json();
const apiPost = async (f: ReturnType<typeof fixture>, path: string, body: unknown) =>
  f.inst.app.request(`/api${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, local);

test('review readiness: externally deleted and merged task branches no longer count in app state', { timeout: 30000 }, async () => {
  const f = fixture([], { remote: true });
  const p = addProject(f, { pushBranch: 'release' });
  sh(f.repo, 'branch', 'release', 'main');
  sh(f.repo, 'checkout', '-qb', 'clauto/external');
  writeFileSync(join(f.repo, 'external.txt'), 'finished work\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Finished card');
  const tip = sh(f.repo, 'rev-parse', 'HEAD');
  sh(f.repo, 'checkout', '-q', 'release');
  f.db.sql.prepare("INSERT INTO tasks (project_id, card_id, title, round, state, branch, created_at, updated_at) VALUES (?, 'external', 'Finished card', 1, 'testing', 'clauto/external', 1, 1)").run(p.id);

  // What connected windows were told last: a push carries only the parts of the state that changed.
  let pushed: number | undefined;
  const off = f.inst.hub.subscribe((e) => {
    if (e.type === 'state') pushed = e.data.boards?.find((b) => b.projectId === p.id)?.ready ?? pushed;
  });
  const check = async (expected: number) => {
    const view = await apiGet(f, `/projects/${p.id}/changes`);
    assert.equal(view.branches.filter((b: any) => b.ready).length, expected);
    assert.equal(await f.inst.shipper.readyCount(p.id), expected);
    assert.equal((await apiGet(f, '/state')).boards.find((b: any) => b.projectId === p.id).ready, expected);
  };
  await check(1);
  sh(f.repo, 'branch', '-D', 'clauto/external');
  await check(0);
  sh(f.repo, 'branch', 'clauto/external', tip);
  await check(1);
  // Told of the branch before it is merged, or a push that was still on its way would be taken for the refresh below.
  await until(() => pushed === 1, 15000, 'connected windows know of the branch');
  sh(f.repo, 'merge', '-q', '--no-ff', '-m', 'Merge outside Clauto', 'clauto/external');
  await check(0);
  await until(() => pushed === 0, 15000, 'opening review refreshes the badge in connected windows');
  off();
  sh(f.repo, 'branch', '-d', 'clauto/external');
  sh(f.repo, 'push', '-q', 'origin', 'release');
  await check(0);
  // Reading review status preserves task history and never rewrites the repository.
  assert.equal((f.db.sql.prepare('SELECT state FROM tasks WHERE project_id = ?').get(p.id) as { state: string }).state, 'testing');
  assert.equal(sh(f.repo, 'rev-parse', 'main'), sh(f.remote, 'rev-parse', 'main'));
});

test('review readiness: shared branch state, blocked cards and WIP commits agree with the dialog', async () => {
  const f = fixture(['First %%clauto:abc123%%', 'Second %%clauto:def456%%']);
  const p = addProject(f);
  // Connect the project's paths without starting autopilot or a provider CLI.
  await f.inst.app.request(`/api/projects/${p.id}`, { method: 'PUT', body: JSON.stringify(p), headers: { 'content-type': 'application/json' } }, local);
  sh(f.repo, 'checkout', '-qb', 'clauto/shared');
  writeFileSync(join(f.repo, 'shared.txt'), 'work\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Shared work');
  sh(f.repo, 'checkout', '-q', 'main');
  const insert = f.db.sql.prepare("INSERT INTO tasks (project_id, card_id, title, round, state, branch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'clauto/shared', 1, 1)");
  insert.run(p.id, 'abc123', 'First', 1, 'testing');
  insert.run(p.id, 'def456', 'Second', 1, 'running');
  const check = async (expected: number) => {
    const view = await apiGet(f, `/projects/${p.id}/changes`);
    assert.equal(view.branches.filter((b: any) => b.ready).length, expected);
    assert.equal(await f.inst.shipper.readyCount(p.id), expected);
    assert.equal((await apiGet(f, '/state')).boards[0].ready, expected);
  };
  await check(0);
  f.db.sql.prepare("UPDATE tasks SET state = 'done' WHERE card_id = 'def456'").run();
  // Ready needs every card still on the board to be in Testing or Done: both cards start in This week here.
  await check(0);
  f.inst.store.move(f.boardFile, 'abc123', 'Testing');
  f.inst.store.move(f.boardFile, 'def456', 'Done');
  await check(1);
  f.inst.store.move(f.boardFile, 'abc123', 'Blocked');
  await check(0);
  f.inst.store.move(f.boardFile, 'abc123', 'Testing');
  await check(1);
  insert.run(p.id, 'abc123', 'First', 2, 'blocked');
  await check(0);
  f.db.sql.prepare("UPDATE tasks SET state = 'testing' WHERE card_id = 'abc123' AND round = 2").run();
  sh(f.repo, 'checkout', '-q', 'clauto/shared');
  sh(f.repo, 'commit', '-qm', 'clauto(wip): unfinished work', '--allow-empty');
  sh(f.repo, 'checkout', '-q', 'main');
  await check(0);
});

test('review readiness: a missing local push branch is compared with its remote copy', async () => {
  const f = fixture([], { remote: true });
  const p = addProject(f, { pushBranch: 'release' });
  sh(f.repo, 'checkout', '-qb', 'clauto/remote-merged');
  writeFileSync(join(f.repo, 'remote.txt'), 'work\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Already published work');
  sh(f.repo, 'push', '-q', 'origin', 'HEAD:refs/heads/release');
  sh(f.repo, 'checkout', '-q', 'main');
  f.db.sql.prepare("INSERT INTO tasks (project_id, card_id, title, round, state, branch, created_at, updated_at) VALUES (?, 'remote', 'Published card', 1, 'done', 'clauto/remote-merged', 1, 1)").run(p.id);
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  assert.equal(view.startsFrom, 'origin/release');
  assert.deepEqual(view.branches, []);
  assert.equal(await f.inst.shipper.readyCount(p.id), 0);
  assert.equal((await apiGet(f, '/state')).boards[0].ready, 0);
});

test('review: push unpushed commits without merging waiting card branches', async () => {
  const f = fixture([], { remote: true });
  const p = addProject(f);
  writeFileSync(join(f.repo, 'local.txt'), 'local\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Local change');
  const tip = sh(f.repo, 'rev-parse', 'main');
  sh(f.repo, 'checkout', '-qb', 'clauto/waiting');
  writeFileSync(join(f.repo, 'waiting.txt'), 'waiting\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Waiting card');
  sh(f.repo, 'checkout', '-q', 'main');
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).unpushed.length, 1);
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches: [] })).status, 200);
  await until(() => f.inst.shipper.job(p.id)?.state !== 'running', 15000, 'push finished');
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.error, null);
  assert.equal(job.pushed, true);
  assert.deepEqual(job.merged, []);
  assert.equal(sh(f.remote, 'rev-parse', 'main'), tip);
  const after = await apiGet(f, `/projects/${p.id}/changes`);
  assert.deepEqual(after.unpushed, []);
  assert.equal(after.branches[0].branch, 'clauto/waiting');
  const report = await apiGet(f, `/projects/${p.id}/report`);
  assert.equal(report.length, 1);
  assert.deepEqual(report[0].items, [{ title: 'Local change', summary: null }]);
  assert.equal(report[0].head, tip);
});

test('review: reverting an unpushed commit preserves history, remote and original checkout', async () => {
  const f = fixture([], { remote: true });
  const p = addProject(f, { pushBranch: 'release' });
  const main = sh(f.repo, 'rev-parse', 'main');
  sh(f.repo, 'checkout', '-qb', 'release');
  sh(f.repo, 'push', '-qu', 'origin', 'release');
  writeFileSync(join(f.repo, 'undo.txt'), 'undo\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Undo this');
  const sha = sh(f.repo, 'rev-parse', '--short', 'HEAD');
  writeFileSync(join(f.repo, 'keep.txt'), 'keep\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Keep this');
  const tip = sh(f.repo, 'rev-parse', 'HEAD');
  sh(f.repo, 'checkout', '-q', 'main');
  const res = await apiPost(f, `/projects/${p.id}/revert-commit`, { sha });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const after = await res.json() as any;
  assert.equal(after.unpushed.length, 3);
  assert.equal(sh(f.repo, 'rev-parse', 'release^'), tip);
  assert.equal(sh(f.repo, 'ls-tree', '--name-only', 'release', 'undo.txt'), '');
  assert.equal(sh(f.repo, 'show', 'release:keep.txt'), 'keep');
  assert.equal(sh(f.repo, 'branch', '--show-current'), 'main');
  assert.equal(sh(f.repo, 'rev-parse', 'main'), main);
  assert.equal(sh(f.remote, 'rev-parse', 'release'), main);
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
});

test('review: revert rejects invalid, pushed and dirty requests and aborts conflicts', async () => {
  const f = fixture([], { remote: true });
  const p = addProject(f);
  const route = `/projects/${p.id}/revert-commit`;
  assert.equal((await apiPost(f, route, { sha: '--all' })).status, 400);
  assert.equal((await apiPost(f, route, { sha: sh(f.repo, 'rev-parse', '--short', 'HEAD') })).status, 409);
  assert.equal((await apiPost(f, route, { sha: 'deadbee' })).status, 409);
  writeFileSync(join(f.repo, 'README.md'), 'first\n');
  sh(f.repo, 'commit', '-qam', 'First edit');
  const sha = sh(f.repo, 'rev-parse', '--short', 'HEAD');
  writeFileSync(join(f.repo, 'README.md'), 'second\n');
  assert.equal((await apiPost(f, route, { sha })).status, 409);
  assert.equal(readFileSync(join(f.repo, 'README.md'), 'utf8'), 'second\n');
  sh(f.repo, 'commit', '-qam', 'Second edit');
  const content = readFileSync(join(f.repo, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  const tip = sh(f.repo, 'rev-parse', 'HEAD');
  const res = await apiPost(f, route, { sha });
  assert.equal(res.status, 409);
  assert.match((await res.json() as any).error, /revert was aborted/);
  assert.equal(sh(f.repo, 'rev-parse', 'HEAD'), tip);
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  assert.equal(readFileSync(join(f.repo, 'README.md'), 'utf8').replace(/\r\n/g, '\n'), content);
  // A failed request releases the review lock and allows another revert.
  assert.equal((await apiPost(f, route, { sha: sh(f.repo, 'rev-parse', '--short', 'HEAD') })).status, 200);
});

test('review: merging without pushing keeps each card’s commits on main, then a push sends them', async () => {
  const f = fixture(['[own-file] One', '[own-file] Two'], { remote: true });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 2, 20000, 'both cards in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const remoteBefore = sh(f.remote, 'rev-parse', 'main');
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  const branches = view.branches.map((b: any) => b.branch);

  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches: [], push: false })).status, 409);
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches, push: false })).status, 200);
  await until(() => f.inst.shipper.job(p.id)?.state !== 'running', 15000, 'merge finished');
  const merged = f.inst.shipper.job(p.id)!;
  assert.deepEqual([merged.state, merged.error, merged.push, merged.pushed, merged.merged.length], ['done', null, false, false, 2]);
  assert.equal(sh(f.remote, 'rev-parse', 'main'), remoteBefore);
  assert.equal(sh(f.repo, 'log', '--merges', '--oneline', 'main'), '');
  assert.match(readFileSync(f.boardFile, 'utf8'), /merged into main · 1 commit/);
  const after = await apiGet(f, `/projects/${p.id}/changes`);
  assert.deepEqual(after.branches, []);
  // Both cards' own commits wait on main, to try before pushing.
  assert.equal(after.unpushed.length, 2);

  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches: [] })).status, 200);
  await until(() => f.inst.shipper.job(p.id)?.state !== 'running', 15000, 'push finished');
  const pushed = f.inst.shipper.job(p.id)!;
  assert.deepEqual([pushed.state, pushed.error, pushed.pushed], ['done', null, true]);
  assert.equal(sh(f.remote, 'rev-parse', 'main'), sh(f.repo, 'rev-parse', 'main'));
  assert.deepEqual((await apiGet(f, `/projects/${p.id}/changes`)).unpushed, []);
});

test('review and push: ready branches merge into main as linear history, get pushed, and their cards go to Done', async () => {
  const f = fixture(['[own-file] One', '[own-file] Two'], { remote: true });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 2, 20000, 'both cards in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  assert.equal(await f.inst.shipper.readyCount(p.id), 2);

  const view = await apiGet(f, `/projects/${p.id}/changes`);
  assert.equal(view.blocker, null);
  assert.equal(view.remote, 'origin');
  assert.deepEqual(view.unpushed, []);
  assert.deepEqual(view.branches.map((b: any) => [b.title, b.ready, b.commits.length, b.files.length, b.lane]), [
    ['[own-file] One', true, 1, 1, 'Testing'],
    ['[own-file] Two', true, 1, 1, 'Testing'],
  ]);

  const res = await apiPost(f, `/projects/${p.id}/ship`, { branches: view.branches.map((b: any) => b.branch) });
  assert.equal(res.status, 200);
  await until(() => f.inst.shipper.job(p.id)?.state !== 'running', 15000, 'merge finished');
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.error, null);
  assert.equal(job.state, 'done');
  assert.equal(job.pushed, true);

  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'rev-list', '--count', 'main'), '3');
  assert.equal(sh(f.repo, 'log', '--merges', '--oneline', 'main'), '');
  assert.equal(sh(f.remote, 'rev-parse', 'main'), sh(f.repo, 'rev-parse', 'main'));
  assert.equal(sh(f.repo, 'branch', '--list', 'clauto/*'), '');
  assert.deepEqual(lanes(f.boardFile).Done.sort(), ['[own-file] One', '[own-file] Two']);
  assert.match(readFileSync(f.boardFile, 'utf8'), /merged into main and pushed · 1 commit/);
  assert.equal(await f.inst.shipper.readyCount(p.id), 0);
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).branches.length, 0);
  const report = await apiGet(f, `/projects/${p.id}/report`);
  assert.equal(report.length, 1);
  assert.deepEqual(report[0].items.map((i: any) => i.title), ['[own-file] One', '[own-file] Two']);
  assert.ok(report[0].items.every((i: any) => i.summary));
  assert.equal(report[0].commits.length, 2);
});

test('review and push: with a push branch, cards merge into that branch and only it is pushed', async () => {
  const f = fixture(['[own-file] One'], { remote: true });
  addProject(f, { pushBranch: 'alice/work' });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'card in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const mainBefore = sh(f.repo, 'rev-parse', 'main');

  const view = await apiGet(f, `/projects/${p.id}/changes`);
  assert.equal(view.base, 'alice/work');
  assert.equal(view.startsFrom, 'main');
  assert.deepEqual(view.branches.map((b: any) => [b.title, b.ready, b.commits.length]), [['[own-file] One', true, 1]]);

  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches: view.branches.map((b: any) => b.branch) })).status, 200);
  await until(() => f.inst.shipper.job(p.id)?.state !== 'running', 15000, 'merge finished');
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.error, null);
  assert.equal(job.pushed, true);

  // main stays where it was, here and on the remote; the work is on alice/work.
  assert.equal(sh(f.repo, 'rev-parse', 'main'), mainBefore);
  assert.equal(sh(f.remote, 'rev-parse', 'main'), mainBefore);
  assert.equal(sh(f.repo, 'rev-list', '--count', 'alice/work'), '2');
  assert.equal(sh(f.remote, 'rev-parse', 'alice/work'), sh(f.repo, 'rev-parse', 'alice/work'));
  await until(() => sh(f.repo, 'branch', '--show-current') === 'main', 5000, 'original branch restored');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.match(readFileSync(f.boardFile, 'utf8'), /merged into alice\/work and pushed/);
  const after = await apiGet(f, `/projects/${p.id}/changes`);
  assert.equal(after.startsFrom, null);
  assert.deepEqual(after.unpushed, []);

  // The next card starts from main even though the push branch holds earlier work.
  const b = parseBoard(readFileSync(f.boardFile, 'utf8'));
  insertCardTop(findLane(b, 'This week')!, { kind: 'card', lines: ['- [ ] [own-file] Two'] });
  writeFileSync(f.boardFile, serializeBoard(b));
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'second card in Testing');
  f.inst.autopilot.pause();
  const task = f.db.sql.prepare('SELECT base, branch FROM tasks ORDER BY id DESC LIMIT 1').get() as { base: string; branch: string };
  assert.equal(task.base, 'main');
  assert.equal(sh(f.repo, 'rev-parse', `${task.branch}^`), mainBefore);
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${task.branch}`), '1');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('a push branch must be a valid branch outside clauto/*', async () => {
  const f = fixture([]);
  for (const pushBranch of ['clauto/mine', 'has space', '-x', 'a..b']) {
    const res = await apiPost(f, '/projects', { name: 'P', dir: f.repo, kanbanPath: f.boardFile, pushBranch });
    assert.equal(res.status, 400, pushBranch);
  }
  const ok = await apiPost(f, '/projects', { name: 'P', dir: f.repo, kanbanPath: f.boardFile, pushBranch: ' me/autopilot ' });
  assert.equal(((await ok.json()) as Project).pushBranch, 'me/autopilot');
});

test('review and push: a conflicting branch is skipped and kept; a dirty tree blocks the merge', async () => {
  const f = fixture(['Add feature A', 'Add feature B'], { remote: true });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 2, 20000, 'both cards in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  const branches = view.branches.map((b: any) => b.branch);
  const notifications = toasts(f);

  // The AI can't settle these conflicts, so they are left to the user.
  process.env.FAKE_NO_RESOLVE = '1';
  writeFileSync(join(f.repo, 'scratch.txt'), 'x');
  const refused = await apiPost(f, `/projects/${p.id}/ship`, { branches });
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /Uncommitted changes in the repo \(scratch\.txt\)/);
  unlinkSync(join(f.repo, 'scratch.txt'));

  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches })).status, 200);
  await until(() => f.inst.shipper.job(p.id)?.state !== 'running', 15000, 'merge finished');
  const job = f.inst.shipper.job(p.id)!;
  // Both cards append to work.txt, so the second no longer applies on top of the first.
  assert.deepEqual(job.merged, [branches[0]]);
  assert.deepEqual(job.conflicts.map((c) => c.branch), [branches[1]]);
  assert.equal(job.state, 'error', 'partial merges must not claim that all selected work succeeded');
  assert.deepEqual(job.conflicts[0], { branch: branches[1], title: 'Add feature B', base: 'main', reason: 'Conflicts with changes already on main that the AI could not resolve: the two changes contradict each other', files: ['work.txt'] });
  assert.ok(notifications.some((n) => n.level === 'error' && /merge conflicts need attention/.test(n.title) && /Add feature B.*Resolve conflicts/.test(n.body)));
  assert.equal(job.pushed, true);
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'branch', '--list', 'clauto/*', '--format=%(refname:short)'), branches[1]);
  assert.deepEqual(lanes(f.boardFile).Done, ['Add feature A']);
  assert.deepEqual(lanes(f.boardFile).Testing, ['Add feature B']);
  const report = await apiGet(f, `/projects/${p.id}/report`);
  assert.deepEqual(report[0].items.map((i: any) => i.title), ['Add feature A']);

  const after = await apiGet(f, `/projects/${p.id}/changes`);
  assert.deepEqual(after.branches[0].conflict, job.conflicts[0], 'reopening review retains the conflict and affected files');
  f.inst.close();
  f.db = new Db(join(f.base, 'c.db'));
  f.inst = createApp({ db: f.db });
  assert.deepEqual((await apiGet(f, `/projects/${p.id}/changes`)).branches[0].conflict, job.conflicts[0], 'conflicts survive a restart');

  // Follow the repair steps the review presents, then retry the merge.
  sh(f.repo, 'switch', '-q', branches[1]);
  assert.notEqual((await git(f.repo, ['rebase', 'main'])).code, 0);
  const blocked = await apiPost(f, `/projects/${p.id}/ship`, { branches: [branches[1]] });
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json() as any).error, /Git rebase is in progress/);
  assert.equal(await gitOperation(f.repo), 'rebase', 'review must leave the user\'s repair intact');
  writeFileSync(join(f.repo, 'work.txt'), 'Add feature A\nAdd feature B\n');
  sh(f.repo, 'add', '--', 'work.txt');
  assert.equal((await git(f.repo, ['-c', 'core.editor=true', 'rebase', '--continue'])).code, 0);
  sh(f.repo, 'switch', '-q', 'main');
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).branches[0].conflict, null, 'refresh clears a resolved conflict');
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches: [branches[1]] })).status, 200);
  await until(() => !f.inst.shipper.running, 15000, 'repaired branch merged');
  assert.equal(f.inst.shipper.job(p.id)?.state, 'done');
  assert.deepEqual(f.inst.shipper.job(p.id)?.conflicts, []);
  assert.deepEqual(lanes(f.boardFile).Done.sort(), ['Add feature A', 'Add feature B']);
  assert.equal(sh(f.remote, 'rev-parse', 'main'), sh(f.repo, 'rev-parse', 'main'));
});

test('review and push: an entirely conflicting selection reports failure and keeps all work', async () => {
  const f = fixture([], { remote: true });
  const p = addProject(f);
  writeFileSync(join(f.repo, 'notes.txt'), 'start\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Notes');
  sh(f.repo, 'checkout', '-qb', 'clauto/conflict');
  writeFileSync(join(f.repo, 'notes.txt'), 'card changes [unresolvable]\n');
  sh(f.repo, 'commit', '-qam', 'Card changes');
  const cardHead = sh(f.repo, 'rev-parse', 'HEAD');
  sh(f.repo, 'checkout', '-q', 'main');
  writeFileSync(join(f.repo, 'notes.txt'), 'base changes\n');
  sh(f.repo, 'commit', '-qam', 'Base changes');
  sh(f.repo, 'push', '-q', 'origin', 'main');
  const baseHead = sh(f.repo, 'rev-parse', 'HEAD');
  const notifications = toasts(f);
  await f.inst.shipper.start(p, ['clauto/conflict']);
  await until(() => !f.inst.shipper.running, 15000, 'conflict reported');
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.state, 'error');
  assert.deepEqual(job.merged, []);
  assert.equal(job.pushed, false);
  assert.deepEqual(job.conflicts[0].files, ['notes.txt']);
  assert.match(job.conflicts[0].reason, /could not resolve: the two changes contradict each other/);
  assert.ok(notifications.some((n) => n.level === 'error' && /Resolve conflicts/.test(n.body)));
  assert.equal(sh(f.repo, 'rev-parse', 'main'), baseHead);
  assert.equal(sh(f.repo, 'rev-parse', 'clauto/conflict'), cardHead);
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  assert.equal(await gitOperation(f.repo), null);
  // Discarding the affected branch is also a supported way out.
  await f.inst.shipper.discard(p, 'clauto/conflict');
  assert.deepEqual((await f.inst.shipper.changes(p)).branches, []);
  assert.deepEqual(f.db.getMeta(`ship-conflicts:${p.id}`, {}), {});
});

test('review and push: the AI resolves merge conflicts on a cheap but capable model, then merges and pushes', async () => {
  const f = fixture(['Add feature A', 'Add feature B [touch-readme]'], { remote: true });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 2, 20000, 'both cards in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const branches = (await apiGet(f, `/projects/${p.id}/changes`)).branches.map((b: any) => b.branch);
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches })).status, 200);
  await until(() => f.inst.shipper.job(p.id)?.state !== 'running', 15000, 'merge finished');
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.state, 'done', job.error ?? '');
  assert.deepEqual(job.merged, branches);
  assert.deepEqual(job.resolved, [branches[1]]);
  assert.deepEqual(job.conflicts, []);
  // Both cards' lines are kept, and what the resolver did to the README was undone.
  assert.equal(readFileSync(join(f.repo, 'work.txt'), 'utf8').replace(/\r\n/g, '\n'), 'Add feature A\nAdd feature B [touch-readme]\n');
  assert.equal(sh(f.repo, 'diff', '--name-only', sh(f.repo, 'rev-list', '--max-parents=0', 'main'), 'main', '--', 'README.md'), '');
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  const resolver = workCalls(f.log).filter((c) => c.args.some((a: string) => a.includes('"resolved"')));
  assert.equal(resolver.length, 1);
  const flag = (c: any, name: string) => c.args[c.args.indexOf(name) + 1];
  assert.equal(flag(resolver[0], '--model'), 'sonnet');
  assert.equal(flag(resolver[0], '--effort'), 'medium');
  assert.match(resolver[0].prompt, /- work\.txt/);
  assert.deepEqual(lanes(f.boardFile).Done.sort(), ['Add feature A', 'Add feature B [touch-readme]']);
  assert.match(readFileSync(f.boardFile, 'utf8'), /conflicts resolved by AI \(sonnet medium\)/);
  assert.equal(sh(f.remote, 'rev-parse', 'main'), sh(f.repo, 'rev-parse', 'main'));
});

test('review and push: a README conflict keeps the base branch\'s README without asking the AI', async () => {
  const f = fixture([], { remote: true });
  const p = addProject(f, { testCommand: '' });
  writeFileSync(join(f.repo, 'README.md'), 'start\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Readme');
  sh(f.repo, 'checkout', '-qb', 'clauto/readme');
  writeFileSync(join(f.repo, 'README.md'), 'card changes\n');
  writeFileSync(join(f.repo, 'feature.txt'), 'feature\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Card changes');
  sh(f.repo, 'checkout', '-q', 'main');
  writeFileSync(join(f.repo, 'README.md'), 'base changes\n');
  sh(f.repo, 'commit', '-qam', 'Base changes');
  await f.inst.shipper.start(p, ['clauto/readme']);
  await until(() => !f.inst.shipper.running, 15000, 'merged');
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.state, 'done', job.error ?? '');
  assert.deepEqual(job.merged, ['clauto/readme']);
  assert.deepEqual(job.resolved, ['clauto/readme']);
  assert.equal(readFileSync(join(f.repo, 'README.md'), 'utf8').replace(/\r\n/g, '\n'), 'base changes\n');
  assert.equal(readFileSync(join(f.repo, 'feature.txt'), 'utf8').replace(/\r\n/g, '\n'), 'feature\n');
  assert.equal(fakeCalls(f.log).length, 0, 'no AI run for a README-only conflict');
  assert.equal(await gitOperation(f.repo), null);
});

test('review and push: a Git failure without unmerged files is surfaced as an error', async () => {
  const f = fixture([]);
  const p = addProject(f);
  sh(f.repo, 'checkout', '-qb', 'clauto/hook');
  writeFileSync(join(f.repo, 'README.md'), 'card changes\n');
  sh(f.repo, 'commit', '-qam', 'Card changes');
  sh(f.repo, 'checkout', '-q', 'main');
  writeFileSync(join(f.repo, 'base.txt'), 'base changes\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Base changes');
  const hooks = join(f.base, 'hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-rebase'), '#!/bin/sh\necho "rebase blocked by test hook" >&2\nexit 1\n', { mode: 0o755 });
  sh(f.repo, 'config', 'core.hooksPath', hooks);
  const notifications = toasts(f);
  await f.inst.shipper.start(p, ['clauto/hook']);
  await until(() => !f.inst.shipper.running, 15000, 'Git failure reported');
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.state, 'error');
  assert.match(job.error!, /rebase blocked by test hook/);
  assert.deepEqual(job.conflicts, [], 'Git failures must not be mislabeled as conflicts');
  assert.ok(notifications.some((n) => n.level === 'error' && /rebase blocked by test hook/.test(n.body)));
  assert.equal((await f.inst.shipper.changes(p)).branches[0].conflict, null);
});

test('project report: failed pushes retain summaries across restart, successful retries append once', async () => {
  const f = fixture([], { remote: true });
  const p = addProject(f, { testCommand: '' });
  sh(f.repo, 'checkout', '-qb', 'clauto/report');
  writeFileSync(join(f.repo, 'report.txt'), 'report\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Implement report');
  sh(f.repo, 'checkout', '-q', 'main');
  f.db.sql.prepare(`INSERT INTO tasks (project_id, card_id, title, round, state, branch, summary, created_at, updated_at)
    VALUES (?, 'report', 'Project report', 1, 'testing', 'clauto/report', 'Saved a report after each push.', 1, 1)`).run(p.id);
  sh(f.repo, 'config', 'remote.origin.pushurl', join(f.base, 'missing-remote.git'));
  await f.inst.shipper.start(p, ['clauto/report']);
  await until(() => !f.inst.shipper.running, 15000, 'failed push finished');
  assert.equal(f.inst.shipper.job(p.id)?.pushed, false);
  assert.deepEqual(await apiGet(f, `/projects/${p.id}/report`), []);
  assert.equal(sh(f.repo, 'branch', '--list', 'clauto/report'), '');

  f.inst.close();
  f.db = new Db(join(f.base, 'c.db'));
  f.inst = createApp({ db: f.db });
  sh(f.repo, 'config', '--unset', 'remote.origin.pushurl');
  await f.inst.shipper.start(p, []);
  await until(() => !f.inst.shipper.running, 15000, 'retry finished');
  const report = await apiGet(f, `/projects/${p.id}/report`);
  assert.equal(report.length, 1);
  assert.deepEqual(report[0].items, [{ title: 'Project report', summary: 'Saved a report after each push.' }]);
  assert.equal(report[0].commits.length, 1);
  assert.equal(f.db.sql.prepare('SELECT * FROM review_work').all().length, 0);
  await assert.rejects(f.inst.shipper.start(p, []), /Nothing to merge or push/);
  assert.equal((await apiGet(f, `/projects/${p.id}/report`)).length, 1);

  writeFileSync(join(f.repo, 'another.txt'), 'another\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Another change');
  await f.inst.shipper.start(p, []);
  await until(() => !f.inst.shipper.running, 15000, 'next push finished');
  const next = await apiGet(f, `/projects/${p.id}/report`);
  assert.equal(next.length, 2);
  assert.equal(next[0].items[0].title, 'Another change');
  assert.deepEqual(next[1], report[0]);
});

test('project report: failed tests and local-only merges do not record a pushed review', async () => {
  const f = fixture([]);
  const p = addProject(f, { testCommand: 'node -e "process.exit(1)"' });
  sh(f.repo, 'checkout', '-qb', 'clauto/local');
  writeFileSync(join(f.repo, 'local.txt'), 'local\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Local work');
  sh(f.repo, 'checkout', '-q', 'main');
  const before = sh(f.repo, 'rev-parse', 'main');
  await f.inst.shipper.start(p, ['clauto/local']);
  await until(() => !f.inst.shipper.running, 15000, 'tests failed');
  assert.match(f.inst.shipper.job(p.id)?.error ?? '', /Tests failed/);
  assert.equal(sh(f.repo, 'rev-parse', 'main'), before);
  assert.deepEqual(await apiGet(f, `/projects/${p.id}/report`), []);
  assert.equal(f.db.sql.prepare('SELECT * FROM review_work').all().length, 0);

  await f.inst.shipper.start({ ...p, testCommand: '' }, ['clauto/local']);
  await until(() => !f.inst.shipper.running, 15000, 'local merge finished');
  assert.equal(f.inst.shipper.job(p.id)?.state, 'done');
  assert.equal(f.inst.shipper.job(p.id)?.pushed, false);
  assert.deepEqual(await apiGet(f, `/projects/${p.id}/report`), []);
  assert.equal(f.db.sql.prepare('SELECT * FROM review_work').all().length, 1);
});

test('related cards get independent branches from the configured base and can be merged separately', async () => {
  const f = fixture(['[own-file] List endpoint', '[own-file] [related] Paginate the list', '[own-file] Settings dark mode'], { remote: true });
  sh(f.repo, 'checkout', '-qb', 'develop');
  writeFileSync(join(f.repo, 'base.txt'), 'configured base\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'base change');
  const baseSha = sh(f.repo, 'rev-parse', 'HEAD');
  sh(f.repo, 'checkout', '-qb', 'clauto/previous-task');
  writeFileSync(join(f.repo, 'previous.txt'), 'previous task\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'previous task');
  addProject(f, { baseBranch: 'develop' });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 3, 25000, 'all cards in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];

  assert.equal(joinCalls(f.log).length, 0);
  const tasks = f.db.sql.prepare('SELECT branch, base, title FROM tasks ORDER BY id').all() as { branch: string; base: string; title: string }[];
  assert.equal(new Set(tasks.map((t) => t.branch)).size, 3);
  for (const task of tasks) {
    assert.equal(task.base, 'develop');
    assert.equal(sh(f.repo, 'rev-parse', `${task.branch}^`), baseSha);
    assert.equal(sh(f.repo, 'log', '--format=%s', `develop..${task.branch}`), task.title);
    assert.equal(sh(f.repo, 'ls-tree', '--name-only', task.branch, 'previous.txt'), '');
  }
  assert.equal(await f.inst.shipper.readyCount(p.id), 3);

  const view = await apiGet(f, `/projects/${p.id}/changes`);
  assert.deepEqual(view.branches.filter((b: any) => b.ready).map((b: any) => [b.branch, b.cards.map((c: any) => c.title), b.commits.length]),
    tasks.map((t) => [t.branch, [t.title], 1]));

  // Merging the first card leaves the related card available for separate review.
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches: ['clauto/own-file-list'] })).status, 200);
  await until(() => f.inst.shipper.job(p.id)?.state !== 'running', 15000, 'merge finished');
  assert.equal(f.inst.shipper.job(p.id)!.error, null);
  assert.deepEqual(lanes(f.boardFile).Done, ['[own-file] List endpoint']);
  assert.deepEqual(lanes(f.boardFile).Testing.sort(), ['[own-file] Settings dark mode', '[own-file] [related] Paginate the list']);
  assert.equal(sh(f.repo, 'rev-list', '--count', 'develop'), '3');
  assert.equal(await f.inst.shipper.readyCount(p.id), 2);
});

test('review: discard shelves the card by default, with explicit options to delete or redo it', async () => {
  const f = fixture(['[own-file] One', '[own-file] Two', '[own-file] Three'], { remote: true });
  addProject(f, { allowPush: true });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 3, 25000, 'all cards in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  const [one, two, three] = view.branches.map((b: any) => b.branch);
  const oldTip = sh(f.repo, 'rev-parse', three);

  assert.equal((await apiPost(f, `/projects/${p.id}/discard`, { branch: one, card: 'nowhere' })).status, 400);
  const res = await apiPost(f, `/projects/${p.id}/discard`, { branch: one, card: 'delete' });
  assert.equal(res.status, 200);
  assert.deepEqual(((await res.json()) as any).branches.map((b: any) => b.branch), [two, three]);
  assert.equal((await apiPost(f, `/projects/${p.id}/discard`, { branch: two })).status, 200);
  assert.equal((await apiPost(f, `/projects/${p.id}/discard`, { branch: three, card: 'requeue' })).status, 200);
  // Gone already, so there is nothing left to discard.
  assert.equal((await apiPost(f, `/projects/${p.id}/discard`, { branch: three, card: 'requeue' })).status, 409);

  assert.equal(sh(f.repo, 'branch', '--list', 'clauto/*'), '');
  assert.equal(sh(f.remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/clauto/'), '');
  assert.equal(sh(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/clauto/'), '');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'rev-list', '--count', 'main'), '1');
  const after = lanes(f.boardFile);
  assert.deepEqual([after.Testing, after.Backlog, after['This week']], [[], ['[own-file] Two'], ['[own-file] Three']]);
  assert.ok(!Object.values(after).flat().includes('[own-file] One'));
  assert.match(readFileSync(f.boardFile, 'utf8'), /work discarded in review · 1 commit on clauto\//);
  assert.equal(await f.inst.shipper.readyCount(p.id), 0);
  const events = f.db.sql.prepare("SELECT title, to_lane AS toLane FROM board_events WHERE note LIKE 'work discarded%' ORDER BY id").all() as { title: string; toLane: string }[];
  assert.deepEqual(events.map((e) => [e.title, e.toLane]), [['[own-file] One', 'Deleted'], ['[own-file] Two', 'Backlog'], ['[own-file] Three', 'This week']]);

  // Each retained card starts a new branch from the latest main, when it is needed again.
  writeFileSync(join(f.repo, 'new-main.txt'), 'updated main\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Update main after discard');
  const main = sh(f.repo, 'rev-parse', 'main');
  // A restored old ref must not make autopilot resume discarded work.
  sh(f.repo, 'branch', three, oldTip);
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'requeued card in Testing');
  f.inst.autopilot.pause();
  sh(f.repo, 'branch', '-D', three);
  assert.deepEqual((await apiGet(f, `/projects/${p.id}/changes`)).branches.map((b: any) => [b.title, b.ready]), [['[own-file] Three', true]]);
  const redo = f.inst.autopilot.tasks.latestForCard(p.id, view.branches[2].cardId)!;
  assert.notEqual(redo.branch, three);
  assert.equal(sh(f.repo, 'rev-parse', `${redo.branch}^`), main);
  const backlog = f.inst.autopilot.tasks.latestForCard(p.id, view.branches[1].cardId)!;
  f.inst.store.move(f.boardFile, backlog.card_id, 'This week');
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 2, 20000, 'backlog card redone');
  f.inst.autopilot.pause();
  const rerun = f.inst.autopilot.tasks.latestForCard(p.id, backlog.card_id)!;
  assert.notEqual(rerun.branch, two);
  assert.equal(sh(f.repo, 'rev-parse', `${rerun.branch}^`), main);
});

test('review: a failed remote deletion preserves the card and a stale remote copy does not block discard', async () => {
  const f = fixture(['[own-file] Keep'], { remote: true });
  addProject(f, { allowPush: true });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const [b] = (await apiGet(f, `/projects/${p.id}/changes`)).branches;
  sh(f.repo, 'config', 'remote.origin.pushurl', join(f.base, 'missing-remote.git'));
  const failed = await apiPost(f, `/projects/${p.id}/discard`, { branch: b.branch });
  assert.equal(failed.status, 409);
  assert.equal(sh(f.repo, 'branch', '--list', b.branch, '--format=%(refname:short)'), b.branch);
  assert.deepEqual(lanes(f.boardFile).Testing, ['[own-file] Keep']);
  assert.equal(f.inst.autopilot.tasks.latestForCard(p.id, b.cardId)!.state, 'testing');
  sh(f.repo, 'config', '--unset', 'remote.origin.pushurl');
  // The remote branch disappeared elsewhere, but the local tracking ref is stale.
  sh(f.remote, 'update-ref', '-d', `refs/heads/${b.branch}`);
  assert.equal((await apiPost(f, `/projects/${p.id}/discard`, { branch: b.branch })).status, 200);
  assert.equal(sh(f.repo, 'branch', '--list', 'clauto/*'), '');
  assert.equal(sh(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/clauto/'), '');
  assert.deepEqual(lanes(f.boardFile).Backlog, ['[own-file] Keep']);
});

for (const fate of ['backlog', 'requeue', 'delete'] as const) {
  test(`review: bulk discard sends only selected cards to ${fate}`, async () => {
    const f = fixture(['[own-file] One', '[own-file] Two', '[own-file] Keep'], { remote: true });
    addProject(f, { allowPush: true });
    start(f);
    await until(() => lanes(f.boardFile).Testing.length === 3, 25000, 'all cards in Testing');
    f.inst.autopilot.pause();
    const p = f.db.listProjects()[0];
    const route = `/projects/${p.id}/discard-selected`;
    const view = await apiGet(f, `/projects/${p.id}/changes`);
    const [one, two, keep] = view.branches.map((b: any) => b.branch);
    const main = sh(f.repo, 'rev-parse', 'main');
    const kept = sh(f.repo, 'rev-parse', keep);
    assert.equal((await apiPost(f, route, { branches: [], card: fate })).status, 400);
    assert.equal((await apiPost(f, route, { branches: [one, 'main'], card: fate })).status, 400);
    assert.equal((await apiPost(f, route, { branches: [one, two], card: 'nowhere' })).status, 400);
    // A stale selection is rejected before deleting any valid branch.
    assert.equal((await apiPost(f, route, { branches: [one, 'clauto/missing'], card: fate })).status, 409);
    assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).branches.length, 3);
    // Include a duplicate to verify each card is discarded only once.
    sh(f.repo, 'checkout', '-q', one);
    const res = await apiPost(f, route, { branches: [one, two, one], card: fate });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    assert.deepEqual(((await res.json()) as any).branches.map((b: any) => b.branch), [keep]);
    assert.equal(sh(f.repo, 'branch', '--list', 'clauto/*', '--format=%(refname:short)'), keep);
    assert.equal(sh(f.remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/clauto/'), keep);
    assert.equal(sh(f.repo, 'rev-parse', 'main'), main);
    assert.equal(sh(f.repo, 'rev-parse', keep), kept);
    assert.equal(sh(f.repo, 'branch', '--show-current'), 'main');
    assert.equal(sh(f.repo, 'status', '--porcelain'), '');
    const after = lanes(f.boardFile);
    assert.deepEqual(after.Testing, ['[own-file] Keep']);
    if (fate === 'delete') {
      assert.ok(!Object.values(after).flat().includes('[own-file] One'));
      assert.ok(!Object.values(after).flat().includes('[own-file] Two'));
    }
    else assert.deepEqual(after[fate === 'backlog' ? 'Backlog' : 'This week'].sort(), ['[own-file] One', '[own-file] Two']);
    assert.equal(await f.inst.shipper.readyCount(p.id), 1);
    const events = f.db.sql.prepare("SELECT to_lane FROM board_events WHERE note LIKE 'work discarded%'").all() as { to_lane: string }[];
    const destination = fate === 'delete' ? 'Deleted' : fate === 'backlog' ? 'Backlog' : 'This week';
    assert.deepEqual(events.map((e) => e.to_lane), [destination, destination]);
  });
}

test('review: one commit can be dropped from a card branch, but never its only one', async () => {
  const f = fixture(['[split] Two parts']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const [b] = (await apiGet(f, `/projects/${p.id}/changes`)).branches;
  assert.deepEqual([b.commits.map((c: any) => c.subject), b.testsPassed], [['Add a', 'Add b and the work log'], true]);

  const res = await apiPost(f, `/projects/${p.id}/drop-commit`, { branch: b.branch, sha: b.commits[0].sha });
  assert.equal(res.status, 200);
  const [after] = ((await res.json()) as any).branches;
  assert.deepEqual(after.commits.map((c: any) => c.subject), ['Add b and the work log']);
  assert.deepEqual(after.files.map((x: any) => x.path).sort(), ['b.txt', 'work.txt']);
  // The tests ran on what the branch held before.
  assert.equal(after.testsPassed, null);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  assert.match(readFileSync(f.boardFile, 'utf8'), /dropped commit [0-9a-f]+ \(Add a\) in review/);

  const only = await apiPost(f, `/projects/${p.id}/drop-commit`, { branch: b.branch, sha: after.commits[0].sha });
  assert.equal(only.status, 409);
  assert.match(((await only.json()) as { error: string }).error, /only commit/);
  assert.equal((await apiPost(f, `/projects/${p.id}/drop-commit`, { branch: b.branch, sha: 'deadbee' })).status, 409);
});

// --- correctness: loops, parking, paths, concurrency ---

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const taskRows = (f: ReturnType<typeof fixture>) =>
  f.db.sql.prepare('SELECT id, state, branch, card_id FROM tasks ORDER BY id').all() as { id: number; state: string; branch: string | null; card_id: string }[];
/** Everything the user would see as a toast, from now on. */
function toasts(f: ReturnType<typeof fixture>) {
  const list: { level: string; title: string; body: string }[] = [];
  f.inst.hub.subscribe((e) => e.type === 'toast' && list.push(e));
  return list;
}
function editBoard(f: ReturnType<typeof fixture>, fn: (b: ReturnType<typeof parseBoard>) => void) {
  const b = parseBoard(readFileSync(f.boardFile, 'utf8'));
  fn(b);
  writeFileSync(f.boardFile, serializeBoard(b));
}
/** Wait until the AI is working on the card (it has a session) and has made its first edit. */
const working = (f: ReturnType<typeof fixture>) => !!f.inst.autopilot.tasks.pending()?.session_id && fakeCalls(f.log).length >= 1;

test('a board without the Testing lane holds the project: no task starts and nothing loops', async () => {
  const f = fixture(['Needs a lane']);
  editBoard(f, (b) => b.lanes.splice(b.lanes.indexOf(findLane(b, 'Testing')!), 1));
  const list = toasts(f);
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting' && /no Testing lane/.test(f.inst.autopilot.status.reason), 8000, 'project held');
  await sleep(2500);
  assert.equal(taskRows(f).length, 0);
  assert.equal(allCalls(f.log).length, 0);
  assert.deepEqual(lanes(f.boardFile)['This week'], ['Needs a lane']);
  assert.equal(list.filter((t) => /on hold/.test(t.title)).length, 1);
  // With the lane back, the card goes ahead.
  f.inst.store.addMissingLanes(f.boardFile);
  f.inst.autopilot.wake();
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card in Testing');
  stop(f);
});

for (const [what, change] of [
  ['the card is deleted', (b: ReturnType<typeof parseBoard>) => { const l = findLane(b, 'Doing')!; l.items = l.items.filter((it) => it.kind !== 'card'); }],
  ['the Testing lane is removed', (b: ReturnType<typeof parseBoard>) => b.lanes.splice(b.lanes.indexOf(findLane(b, 'Testing')!), 1)],
] as const) {
  test(`${what} mid-run: the task ends once, the work is kept, and autopilot does not loop on it`, async () => {
    const f = fixture(['[slow] Doomed card']);
    const list = toasts(f);
    start(f);
    await until(() => working(f), 8000, 'AI working');
    editBoard(f, change);
    await until(() => taskRows(f)[0]?.state === 'testing', 15000, 'task recorded as finished');
    await sleep(3500);
    stop(f);
    // One task, one CLI run, no retries every couple of seconds.
    assert.equal(taskRows(f).length, 1);
    assert.equal(fakeCalls(f.log).length, 1);
    const notes = list.filter((t) => /couldn't move the card/.test(t.title));
    assert.equal(notes.length, 1);
    assert.match(notes[0].body, /on clauto\//);
    // The commit is on the branch and the checkout is back on main.
    assert.equal(sh(f.repo, 'rev-list', '--count', `main..${taskRows(f)[0].branch}`), '1');
    assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  });
}

test('a card body with blank lines between paragraphs reaches the AI whole and moves as one card', async () => {
  const f = fixture(['Multi paragraph']);
  editBoard(f, (b) => {
    const card = cards(findLane(b, 'This week')!)[0];
    card.lines.push('\tFirst paragraph.', '\t', '\tSecond paragraph.', '', '\tThird paragraph.');
  });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  assert.match(fakeCalls(f.log)[0].prompt, /^Multi paragraph\n\nFirst paragraph\.\n\nSecond paragraph\.\n\nThird paragraph\.$/);
  const b = parseBoard(readFileSync(f.boardFile, 'utf8'));
  assert.match(cardBody(cards(findLane(b, 'Testing')!)[0]), /^First paragraph\.\n\nSecond paragraph\.\n\nThird paragraph\.\n/);
  // Nothing of it was left behind in the lane the card came from.
  assert.deepEqual(findLane(b, 'This week')!.items.filter((it) => it.kind === 'raw' && it.line.trim() !== ''), []);
});

test('a board in a subfolder of the repo, with the project in another subfolder, is never counted as dirty work', async () => {
  const f = fixture(['Nested card'], { boardInRepo: 'docs', projectSub: 'app' });
  addProject(f, { dir: join(f.repo, 'app'), autoDone: true });
  start(f);
  await until(() => lanes(f.boardFile).Done.length === 1, 20000, 'Done');
  stop(f);
  const branch = sh(f.repo, 'branch', '--format=%(refname:short)').split('\n').find((b) => b.startsWith('clauto/'))!;
  assert.equal(sh(f.repo, 'diff', '--name-only', `main...${branch}`), 'app/work.txt');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.doesNotMatch(f.inst.autopilot.status.reason, /uncommitted/);
});

test('two passes started at once start one task, and Pause still reaches its run', async () => {
  const f = fixture(['[slow] Only once']);
  addProject(f);
  f.inst.boot();
  const a = f.inst.autopilot as unknown as { tick(): Promise<void> };
  f.inst.autopilot.start();
  // A wake from a board change, a merge and a settings save, on top of the pass that is already looking around.
  for (let i = 0; i < 4; i++) {
    void a.tick();
    f.inst.autopilot.wake();
    f.inst.autopilot.release(0);
    await sleep(40);
  }
  await until(() => working(f), 8000, 'AI working');
  await sleep(500);
  assert.equal(taskRows(f).length, 1);
  assert.equal(fakeCalls(f.log).length, 1);
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 8000, 'run stopped by Pause');
  assert.equal(f.inst.autopilot.status.mode, 'paused');
  assert.equal(taskRows(f).length, 1);
  assert.equal(fakeCalls(f.log).length, 1);
  stop(f);
});

test("a pass that fails unexpectedly is logged and tried again, instead of leaving autopilot dead", async () => {
  const f = fixture(['Survivor']);
  addProject(f);
  const list = toasts(f);
  f.inst.boot();
  const tasks = f.inst.autopilot.tasks;
  // Every pass starts by reading the unfinished tasks.
  const real = tasks.waiting.bind(tasks);
  let failures = 1;
  tasks.waiting = () => {
    if (failures-- > 0) throw new Error('database is locked');
    return real();
  };
  f.inst.autopilot.start();
  await until(() => /database is locked/.test(f.inst.autopilot.status.reason), 8000, 'error shown');
  assert.equal(f.inst.autopilot.status.mode, 'waiting');
  assert.equal(list.filter((t) => t.title === 'Autopilot error').length, 1);
  // Its timer is armed again (a minute out here); waking it carries on.
  assert.ok((f.inst.autopilot.status.nextWakeAt ?? 0) > Date.now() + 30_000);
  f.inst.autopilot.wake();
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card done after the error');
  stop(f);
});

test('an error that is not tied to a card backs off instead of retrying every two seconds', async () => {
  const f = fixture(['Never reached']);
  addProject(f);
  const list = toasts(f);
  let calls = 0;
  f.inst.autopilot.tasks.start = async () => {
    calls++;
    throw new Error('boom');
  };
  start(f);
  await until(() => /boom/.test(f.inst.autopilot.status.reason), 10000, 'error shown');
  await sleep(3500);
  assert.equal(calls, 1);
  assert.match(f.inst.autopilot.status.reason, /trying again in 1 min/);
  stop(f);
  assert.equal(list.filter((t) => t.title === 'Autopilot error').length, 1);
});

test('a task that throws every time it is resumed is blocked with the error after three tries', async () => {
  const f = fixture(['[slow] Cursed card']);
  start(f);
  await until(() => working(f), 8000, 'AI working');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 8000, 'paused');
  let resumes = 0;
  f.inst.autopilot.tasks.resume = async () => {
    resumes++;
    throw new Error('disk on fire');
  };
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Blocked.length === 1, 20000, 'card blocked');
  await sleep(2500);
  stop(f);
  assert.equal(resumes, 3);
  assert.equal(taskRows(f)[0].state, 'blocked');
  assert.match(readFileSync(f.boardFile, 'utf8'), /⛔ Autopilot failed 3 times on this card: disk on fire/);
});

test("pausing parks the AI's edits on its branch and hands the checkout back; resuming restores them exactly", async () => {
  const f = fixture(['[edit-first] [slow] Interrupted work']);
  start(f);
  await until(() => working(f) && existsSync(join(f.repo, 'early.txt')), 8000, 'AI edited the tree');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 8000, 'run stopped');
  const task = f.inst.autopilot.tasks.pending()!;
  // The checkout is the user's again: the base branch, clean, without the AI's file.
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(f.repo, 'early.txt')), false);
  // The edits are kept on the task branch in one recognisable commit.
  assert.match(sh(f.repo, 'log', '-1', '--format=%B', task.branch!), /^clauto\(wip\): .*\n\nParked: paused by the user\n\nCard: [0-9a-f]{6}$/);
  assert.equal(sh(f.repo, 'show', '--format=', '--name-only', task.branch!), 'early.txt');

  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'Testing after resume');
  stop(f);
  // The finished card is one commit with the work from both runs, and no park commit is left in the history.
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${task.branch}`), '1');
  assert.equal(sh(f.repo, 'diff', '--name-only', `main...${task.branch}`), 'early.txt\nwork.txt');
  assert.doesNotMatch(sh(f.repo, 'log', '--format=%B', `main..${task.branch}`), /^Parked: |clauto\(wip\)/m);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session);
});

test('edits the user makes while a task is parked are never swept into the card; the task waits for them', async () => {
  const f = fixture(['[edit-first] [slow] Careful work']);
  start(f);
  await until(() => working(f) && existsSync(join(f.repo, 'early.txt')), 8000, 'AI edited the tree');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 8000, 'run stopped');
  writeFileSync(join(f.repo, 'mine.txt'), 'my own work\n');
  const list = toasts(f);
  f.inst.autopilot.start();
  await until(() => f.inst.autopilot.status.mode === 'waiting', 8000, 'waiting for the user');
  assert.match(f.inst.autopilot.status.reason, /uncommitted changes in the repo \(mine\.txt\); commit or stash them so the task can continue on clauto\//);
  // Nothing was touched: still their branch, their file, and no second run.
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(existsSync(join(f.repo, 'mine.txt')), true);
  assert.equal(existsSync(join(f.repo, 'early.txt')), false);
  assert.equal(fakeCalls(f.log).length, 1);
  assert.equal(list.filter((t) => /Task waiting/.test(t.title)).length, 1);

  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'my own work');
  f.inst.autopilot.wake();
  await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'Testing after the user committed');
  stop(f);
  const branch = taskRows(f)[0].branch!;
  assert.equal(sh(f.repo, 'diff', '--name-only', `main...${branch}`), 'early.txt\nwork.txt');
});

test('a task that is waiting for a limit steps aside too, and a restart finds it parked', async () => {
  const f = fixture(['[edit-first] [ratelimit] Limited work']);
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'waiting' && /usage limit hit/.test(f.inst.autopilot.status.reason), 10000, 'waiting on the limit');
  const task = f.inst.autopilot.tasks.pending()!;
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  assert.match(sh(f.repo, 'log', '-1', '--format=%B', task.branch!), /Parked: waiting for the usage limit to reset/);
  stop(f);
});

test('the AI committing on the task branch itself still counts as the card\'s work', async () => {
  const f = fixture(['[ai-commit] Commit it myself']);
  addProject(f, { autoDone: true });
  start(f);
  await until(() => lanes(f.boardFile).Done.length === 1, 15000, 'Done');
  stop(f);
  const text = readFileSync(f.boardFile, 'utf8');
  assert.match(text, /clauto\/[\w-]+@[0-9a-f]+ · tests pass/);
  assert.doesNotMatch(text, /no file changes/);
  const branch = taskRows(f)[0].branch!;
  assert.equal(sh(f.repo, 'log', '--format=%s', `main..${branch}`), 'AI committed this itself');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('a card that changed nothing goes to Testing, never to Done, and leaves no empty branch', async () => {
  const f = fixture(['[no-change] Nothing to do']);
  addProject(f, { autoDone: true });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  assert.equal(lanes(f.boardFile).Done.length, 0);
  assert.match(readFileSync(f.boardFile, 'utf8'), /no file changes · tests pass/);
  assert.equal(sh(f.repo, 'branch', '--list', 'clauto/*'), '');
});

test('an AI that leaves the task branch is brought back before its work is committed, and the card says so', async () => {
  const f = fixture(['[switch-branch] Wander off']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  assert.match(readFileSync(f.boardFile, 'utf8'), /the AI had left clauto\/[\w-]+, now back on it/);
  const branch = taskRows(f)[0].branch!;
  assert.equal(sh(f.repo, 'diff', '--name-only', `main...${branch}`), 'work.txt');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('a saved session the CLI no longer has: the card starts over with a note instead of being blocked', async () => {
  const f = fixture(['[slow] [lose-session] Lost session']);
  start(f);
  await until(() => working(f), 8000, 'AI working');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 8000, 'paused');
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 25000, 'Testing');
  stop(f);
  assert.deepEqual(lanes(f.boardFile).Blocked, []);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].resume, calls[0].session);
  assert.equal(calls[2].resume, null);
  // The card as it stands on the board (with Clauto's own notes), then what happened to the session.
  assert.match(calls[2].prompt, /^\[slow\] \[lose-session\] Lost session\n\n[\s\S]*Clauto note: .*could not be resumed/);
});

test('three cards in a row blocked by run errors pause autopilot instead of emptying the lane', async () => {
  const f = fixture(['[error] One', '[error] Two', '[error] Three', 'Four']);
  const list = toasts(f);
  start(f);
  await until(() => f.inst.autopilot.status.mode === 'paused', 30000, 'paused');
  stop(f);
  assert.equal(lanes(f.boardFile).Blocked.length, 3);
  assert.deepEqual(lanes(f.boardFile)['This week'], ['Four']);
  assert.equal(f.inst.autopilot.status.enabled, false);
  assert.equal(f.db.getMeta('autopilotPaused', false), true);
  assert.equal(list.filter((t) => /runs keep failing/.test(t.title)).length, 1);
  assert.match(list.find((t) => /runs keep failing/.test(t.title))!.body, /simulated failure/);
});

test('cards that end for their own reasons do not count toward that breaker', async () => {
  const f = fixture(['[error] One', '[needs-input] Ask', '[error] Two', '[error] Three', 'Four']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 40000, 'Four reaches Testing');
  assert.notEqual(f.inst.autopilot.status.mode, 'paused');
  assert.equal(lanes(f.boardFile).Blocked.length, 4);
  stop(f);
});

test('children recorded by a crashed server are stopped when the next one starts', async () => {
  const f = fixture([]);
  const marker = `clauto-orphan-${process.pid}`;
  const orphan = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)', marker], { stdio: 'ignore' });
  const gone = new Promise((r) => orphan.once('exit', r));
  f.db.setMeta('livePids', [{ pid: orphan.pid, at: Date.now(), what: marker }]);
  const { Runner } = await import('../src/runner.ts');
  const { Hub } = await import('../src/hub.ts');
  new Runner(f.db, new Hub(), f.inst.usage, f.inst.estimator);
  await Promise.race([gone, sleep(10000)]);
  assert.ok(orphan.exitCode !== null || orphan.signalCode !== null, 'orphan stopped');
  assert.deepEqual(f.db.getMeta('livePids', null), []);
  f.inst.close();
});

// --- smarter picks: escalation, the reviewer, pacing, run-ahead, learning, and the reasons ---

/** The model and effort a CLI call was given. */
const rungOf = (c: { args: string[] }) => ({ model: c.args[c.args.indexOf('--model') + 1], effort: c.args[c.args.indexOf('--effort') + 1] as Effort });
/** The system prompt a CLI call was given. */
const rulesOf = (c: { args: string[] }) => c.args[c.args.indexOf('--append-system-prompt') + 1];
const withoutIcebox = (f: ReturnType<typeof fixture>) => editBoard(f, (b) => b.lanes.splice(b.lanes.indexOf(findLane(b, 'Icebox')!), 1));
/** An untouched window and week, so no usage check runs before the card and a card that needs most of the window may start. */
const freshWindow = (f: ReturnType<typeof fixture>) =>
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 0, windowResetsAt: Date.now() + 4 * 3600_000, weekPct: 0, weekResetsAt: Date.now() + 5 * 86400_000 });
const taskOf = (f: ReturnType<typeof fixture>, n = 0) => f.db.sql.prepare('SELECT * FROM tasks ORDER BY id').all()[n] as any;

test('failing tests are fixed on the next rung up, which is saved on the task and dropped from the economy note', async () => {
  const f = fixture(['[fail-tests] Flaky thing']);
  addProject(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  const [first, fix] = fakeCalls(f.log);
  assert.equal(fix.resume, first.session);
  assert.ok(relCost(rungOf(fix)) > relCost(rungOf(first)), `${JSON.stringify(rungOf(first))} then ${JSON.stringify(rungOf(fix))}`);
  const t = taskOf(f);
  assert.equal(`${t.model}/${t.effort}`, `${rungOf(fix).model}/${rungOf(fix).effort}`);
  assert.match(t.why, /↑ \S+\/\w+ after failing tests$/);
  assert.deepEqual([t.attempts, t.run_errors, t.test_fails], [1, 0, 1]);
  assert.equal(t.state, 'testing');
  assert.ok(t.cap > relCost(rungOf(first)));
});

test('a retry under Fast stays within what Auto would spend on the card, and escalating can be turned off', async () => {
  const f = fixture(['[fail-tests] Flaky thing']);
  addProject(f);
  f.inst.autopilot.setEffort('fast');
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  const [first, fix] = fakeCalls(f.log);
  const auto = autoRung(DEFAULT_SETTINGS.ladder, 0.5, sizeCard('[fail-tests] Flaky thing').cx);
  assert.ok(relCost(rungOf(first)) < relCost(auto), 'Fast started below Auto');
  assert.ok(relCost(rungOf(fix)) > relCost(rungOf(first)) && relCost(rungOf(fix)) <= relCost(auto), `${JSON.stringify(rungOf(fix))} against Auto's ${JSON.stringify(auto)}`);
  assert.match(rulesOf(first), /Work economically/);
  assert.doesNotMatch(rulesOf(fix), /Work economically/, 'a retry on a stronger option is not asked to economize');

  const off = fixture(['[fail-tests] Flaky thing']);
  addProject(off);
  off.inst.autopilot.setEffort('fast');
  off.db.saveSettings({ ...off.db.getSettings(), escalate: false });
  start(off);
  await until(() => lanes(off.boardFile).Testing.length === 1, 15000, 'Testing without escalating');
  stop(off);
  const [a, b] = fakeCalls(off.log);
  assert.deepEqual(rungOf(b), rungOf(a));
  assert.match(rulesOf(a), /Work economically/);
  assert.doesNotMatch(rulesOf(b), /Work economically/, 'recovery drops economy instructions even with escalation disabled');
  assert.doesNotMatch(taskOf(off).why, /↑/);
});

test('a tag that names its effort never escalates, and a tag without one only gets more effort', async () => {
  const exact = fixture(['[fail-tests] Pinned down #sonnet low']);
  addProject(exact);
  start(exact);
  await until(() => lanes(exact.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(exact);
  const [a, b] = fakeCalls(exact.log);
  assert.deepEqual(rungOf(a), { model: 'sonnet', effort: 'low' });
  assert.deepEqual(rungOf(b), { model: 'sonnet', effort: 'low' });
  assert.doesNotMatch(taskOf(exact).why, /↑/);
  assert.match(taskOf(exact).why, /tag sonnet low/);

  const open = fixture(['[fail-tests] Flexible #opus']);
  withoutIcebox(open);
  freshWindow(open);
  addProject(open);
  start(open);
  await until(() => lanes(open.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(open);
  const [c, d] = fakeCalls(open.log);
  assert.equal(rungOf(c).model, 'opus');
  assert.equal(rungOf(d).model, 'opus', 'the model stays');
  assert.ok(relCost(rungOf(d)) > relCost(rungOf(c)), 'the effort goes up');
  assert.match(taskOf(open).why, /tag opus · .*↑ opus\/\w+ after failing tests/);
});

test('one run error and one failing test are each retried once, and the card reaches Testing instead of Blocked', async () => {
  // It used to count both against one counter, so a run error and a test failure blocked the card with no fix attempt.
  const f = fixture(['[error-once] [fail-tests] Flaky twice over']);
  addProject(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'Testing');
  stop(f);
  assert.deepEqual(lanes(f.boardFile).Blocked, []);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 3);
  assert.deepEqual([calls[0].resume, calls[1].resume, calls[2].resume], [null, calls[0].session, calls[0].session]);
  assert.match(calls[1].prompt, /previous attempt ended with an error/);
  assert.match(calls[2].prompt, /failed\. This is attempt 2 of 3/);
  const t = taskOf(f);
  assert.deepEqual([t.state, t.attempts, t.run_errors, t.test_fails], ['testing', 2, 1, 1]);
  assert.ok(relCost(rungOf(calls[1])) > relCost(rungOf(calls[0])));
  assert.ok(relCost(rungOf(calls[2])) >= relCost(rungOf(calls[1])) && relCost(rungOf(calls[2])) <= t.cap);
});

test('a task that escalated resumes on the escalated rung after a pause', async () => {
  const f = fixture(['[error-once] [slow] Flaky and slow']);
  addProject(f);
  start(f);
  await until(() => fakeCalls(f.log).length === 2, 25000, 'the retry started');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 10000, 'paused');
  const task = f.inst.autopilot.tasks.pending()!;
  const retry = rungOf(fakeCalls(f.log)[1]);
  assert.equal(`${task.model}/${task.effort}`, `${retry.model}/${retry.effort}`);
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Testing.length === 1, 25000, 'Testing');
  stop(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 3);
  assert.ok(relCost(retry) > relCost(rungOf(calls[0])));
  assert.deepEqual(rungOf(calls[2]), retry, 'the resumed run did not start over from the first pick');
  assert.equal(calls[2].resume, calls[0].session);
});

test("the paired reviewer follows the effort setting and the card's size, a rung below the implementer", async () => {
  const reviewEffort = async (effort: 'fastest' | 'auto' | 'max') => {
    // A feature reaching into several parts, so the reviewer sits mid-ladder and each setting moves it.
    const f = fixture(['Build the paired feature across several screens']);
    // A card that needs most of the window starts only in a fresh one, which the ideas run would use up first.
    withoutIcebox(f);
    freshWindow(f);
    const log = join(f.base, 'codex.jsonl');
    process.env.FAKE_CODEX_LOG = log;
    addProject(f, { provider: 'both', leadProvider: 'claude' });
    f.inst.autopilot.setEffort(effort);
    // The fake quota (12% a window, a day left) would lean every pick up a step: leave pacing out of what is measured here.
    f.db.saveSettings({ ...f.db.getSettings(), pacing: false });
    start(f);
    await until(() => lanes(f.boardFile).Testing.length === 1, 25000, 'paired card in Testing');
    stop(f);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => /Review the implementation/.test(c.prompt));
    assert.equal(calls.length, 1);
    return calls[0].args.find((a: string) => a.startsWith('model_reasoning_effort='));
  };
  try {
    assert.equal(await reviewEffort('auto'), 'model_reasoning_effort="medium"');
    assert.equal(await reviewEffort('fastest'), 'model_reasoning_effort="low"');
    assert.equal(await reviewEffort('max'), 'model_reasoning_effort="xhigh"');
  } finally {
    delete process.env.FAKE_CODEX_LOG;
  }
});

test('the pick and why are saved on the task, written on the card and shown while it runs', async () => {
  const f = fixture(['[slow] Add a CSV export, see src/export.ts']);
  withoutIcebox(f);
  addProject(f);
  // The week is lagging with two days left and the window has room: pacing leans up.
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 5, windowResetsAt: Date.now() + 4 * 3600_000, weekPct: 10, weekResetsAt: Date.now() + 2 * 86400_000 });
  start(f);
  await until(() => f.inst.autopilot.status.current?.step === 'AI is working', 10000, 'working');
  const cur = f.inst.autopilot.status.current!;
  assert.equal(cur.pick, 'opus/high', 'opus/medium, a step up');
  assert.match(cur.why!, /^opus\/high · size \.45 \(feature, 1 file\) · pacing ↑: 2\.0 days left and only 14% of the 80% cap in sight$/);
  assert.deepEqual((await apiGet(f, '/state')).autopilot.current.why, cur.why);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  const t = taskOf(f);
  assert.deepEqual([t.pick_src, t.stop, t.why], ['auto', 'auto', cur.why]);
  assert.ok(Math.abs(t.size - 0.45) < 1e-9 && t.cap > 0);
  assert.match(readFileSync(f.boardFile, 'utf8'), /· picked up · opus\/high · est [\d.]+–[\d.]+% · size \.45 \(feature, 1 file\) · pacing ↑: 2\.0 days left and only 14% of the 80% cap in sight %%/);
  assert.equal(rungOf(fakeCalls(f.log)[0]).effort, 'high');
});

test("a tag or a pin is the user's call: pacing and learning never move it, and the card says where the pick came from", async () => {
  const f = fixture(['Add feature A #haiku', 'Add feature B']);
  withoutIcebox(f);
  addProject(f, { model: 'sonnet', effort: 'medium' });
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 5, windowResetsAt: Date.now() + 4 * 3600_000, weekPct: 10, weekResetsAt: Date.now() + 2 * 86400_000 });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 2, 25000, 'both in Testing');
  stop(f);
  const [a, b] = fakeCalls(f.log);
  assert.equal(rungOf(a).model, 'haiku');
  assert.deepEqual(rungOf(b), { model: 'sonnet', effort: 'medium' });
  assert.deepEqual([taskOf(f, 0).pick_src, taskOf(f, 1).pick_src], ['tag', 'pin']);
  assert.match(taskOf(f, 0).why, /tag haiku/);
  assert.match(taskOf(f, 1).why, /pinned sonnet\/medium/);
  assert.doesNotMatch(taskOf(f, 1).why, /pacing/);
  // Tags and pins teach nothing.
  assert.deepEqual([taskOf(f, 0).outcome, taskOf(f, 1).outcome], ['-', '-']);
  assert.equal(f.db.getMeta('sizing:1', null), null);
});

// The window is at 55% of its 60% budget: a big card needs more than is left, a typo does not.
const BIG = 'Refactor the engine across server/src/a.ts and web/src/b.ts and migrate the cache';
const TYPO = 'Fix a typo in README.md';
function nearlyFull(f: ReturnType<typeof fixture>) {
  withoutIcebox(f);
  addProject(f);
  // The fake CLI reports its own utilization after a run: keep it where it was.
  const counter = join(f.base, 'counter');
  writeFileSync(counter, '0.55');
  process.env.FAKE_COUNTER = counter;
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 55, windowResetsAt: Date.now() + 3 * 3600_000, weekPct: 10, weekResetsAt: Date.now() + 5 * 86400_000 });
}

test('a card that does not fit what is left of the window lets a smaller one behind it run ahead, and says so on the card', async () => {
  const f = fixture([BIG, 'Add feature C', TYPO]);
  nearlyFull(f);
  try {
    start(f);
    await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'the typo in Testing');
    await sleep(1500);
    stop(f);
    assert.deepEqual(lanes(f.boardFile)['This week'], [BIG, 'Add feature C'], 'the big card keeps its place at the top');
    assert.deepEqual(lanes(f.boardFile).Testing, [TYPO]);
    assert.deepEqual(fakeCalls(f.log).map((c) => c.prompt), [TYPO]);
    assert.match(readFileSync(f.boardFile, 'utf8'), new RegExp(`${TYPO} %%clauto:[0-9a-f]{6}%%\\n\\t%% ↳ .* · picked up · .* · ran ahead of "${BIG}": needs ~\\d+%, 5% left %%`));
    // Only the card that ran got an id.
    const board = readFileSync(f.boardFile, 'utf8');
    assert.match(board, new RegExp(`${BIG} %%clauto:[0-9a-f]{6}%%`));
    assert.doesNotMatch(board, /Add feature C %%clauto/);
  } finally {
    delete process.env.FAKE_COUNTER;
  }
});

test('run-ahead looks only as far as the setting allows, and 0 holds everything behind a card that does not fit', async () => {
  const f = fixture([BIG, 'Add feature C', TYPO]);
  nearlyFull(f);
  const put = (body: object) => f.inst.app.request('/api/settings', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, local);
  try {
    f.db.saveSettings({ ...f.db.getSettings(), lookahead: 1 });
    start(f);
    await until(() => f.inst.autopilot.status.mode === 'waiting' && /would exceed/.test(f.inst.autopilot.status.reason), 10000, 'waiting for room');
    await sleep(800);
    assert.equal(fakeCalls(f.log).length, 0, 'one card ahead is the other big one, and it does not fit either');
    // Looking two ahead finds the typo.
    assert.equal((await put({ lookahead: 2 })).status, 200);
    await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'the typo in Testing');
    assert.deepEqual(fakeCalls(f.log).map((c) => c.prompt), [TYPO]);
    // Turned off, nothing runs ahead of a card that does not fit.
    stop(f);
    const g = fixture([BIG, TYPO]);
    nearlyFull(g);
    g.db.saveSettings({ ...g.db.getSettings(), lookahead: 0 });
    start(g);
    await until(() => g.inst.autopilot.status.mode === 'waiting', 10000, 'waiting');
    await sleep(800);
    assert.equal(allCalls(g.log).length, 0);
    assert.deepEqual(lanes(g.boardFile)['This week'], [BIG, TYPO]);
    stop(g);
  } finally {
    delete process.env.FAKE_COUNTER;
  }
});

test('the new settings are checked like the rest', async () => {
  const f = fixture([]);
  const put = (body: object) => f.inst.app.request('/api/settings', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, local);
  const settings = async () => (await apiGet(f, '/settings')) as typeof DEFAULT_SETTINGS;
  assert.deepEqual([(await settings()).lookahead, (await settings()).pacing, (await settings()).calibrate, (await settings()).escalate], [2, true, true, true]);
  assert.equal((await put({ lookahead: 9 })).status, 200);
  assert.equal((await settings()).lookahead, 3);
  await put({ lookahead: -4 });
  assert.equal((await settings()).lookahead, 0);
  await put({ lookahead: 1.6 });
  assert.equal((await settings()).lookahead, 2);
  const bad = await put({ lookahead: 'lots', pacing: false });
  assert.equal(bad.status, 400);
  assert.equal((await settings()).pacing, true, 'nothing is half-saved');
  await put({ pacing: false, calibrate: 'false', escalate: false });
  assert.deepEqual([(await settings()).pacing, (await settings()).calibrate, (await settings()).escalate], [false, false, false]);
  assert.equal((await settings()).lookahead, 2, 'what was not sent stays');
});

test('a finished card the user sends back to This week is marked as rework, and its next round starts a rung higher', async () => {
  const f = fixture(['Add feature A']);
  withoutIcebox(f);
  addProject(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  const first = taskOf(f);
  assert.ok(['.', 'c'].includes(first.outcome), `marked once it finished: ${first.outcome}`);
  assert.equal(f.db.getMeta<any>('sizing:1', null).bands.mid.recent.length, 1);
  // The user sends it back, as they would in Obsidian.
  editBoard(f, (b) => {
    const testing = findLane(b, 'Testing')!;
    const card = cards(testing)[0];
    testing.items.splice(testing.items.indexOf(card), 1);
    insertCardTop(findLane(b, 'This week')!, card);
  });
  await until(() => f.db.sql.prepare('SELECT COUNT(*) AS n FROM tasks').get()!.n === 2 && taskOf(f, 1).state === 'testing', 25000, 'a second round in Testing');
  stop(f);
  assert.equal(taskOf(f, 0).outcome, 'R');
  const sizing = f.db.getMeta<any>('sizing:1', null).bands.mid;
  assert.deepEqual(sizing.recent[0], { id: taskOf(f, 0).id, m: 'R' });
  assert.ok(sizing.off > 0.5, `${sizing.off}`);
  const [one, two] = fakeCalls(f.log);
  assert.ok(relCost(rungOf(two)) > relCost(rungOf(one)), `${JSON.stringify(rungOf(one))} then ${JSON.stringify(rungOf(two))}`);
  assert.match(taskOf(f, 1).why, /↑ above last round \(it was sent back\)/);
});

test('throwing a finished card away in Review & push counts as rework too', async () => {
  const f = fixture(['Add feature A']);
  withoutIcebox(f);
  const p = addProject(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  assert.ok(['.', 'c'].includes(taskOf(f).outcome));
  const res = await apiPost(f, `/projects/${p.id}/discard`, { branch: taskOf(f).branch, card: 'backlog' });
  assert.equal(res.status, 200);
  assert.equal(taskOf(f).outcome, 'R');
  assert.deepEqual(lanes(f.boardFile).Backlog, ['Add feature A']);
});

test('a task that ended while Clauto was down is marked at boot', async () => {
  const f = fixture(['Add feature A']);
  withoutIcebox(f);
  addProject(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  f.db.sql.prepare('UPDATE tasks SET outcome = NULL').run();
  f.db.setMeta('sizing:1', null);
  f.inst.boot();
  f.inst.autopilot.pause();
  assert.ok(['.', 'c'].includes(taskOf(f).outcome));
  assert.equal(f.db.getMeta<any>('sizing:1', null).bands.mid.n, 1);
});

test('Codex runs record their share of the window, learn their own quota ratio and then get estimates in %', async () => {
  const f = fixture([]);
  const p = addProject(f, { provider: 'codex' });
  const counter = join(f.base, 'codex-counter');
  writeFileSync(counter, '12');
  process.env.FAKE_CODEX_COUNTER = counter;
  process.env.FAKE_CODEX_SCALE = '10000';
  try {
    const ask = async () => ((await (await apiPost(f, '/estimate', { prompt: 'Hello', dial: 0.5, provider: 'codex', projectId: p.id })).json()) as any).estimate;
    const before = await ask();
    assert.equal(before.window, null);
    assert.equal(before.calibrated, false);
    const ids: number[] = [];
    for (let i = 0; i < 4; i++) {
      const sent = (await (await apiPost(f, '/prompt', { prompt: 'Hello', dial: 0.5, provider: 'codex', projectId: p.id })).json()) as any;
      await until(() => f.db.sql.prepare('SELECT status FROM runs WHERE id = ?').get(sent.runId)?.status === 'done', 8000, `Codex prompt ${i + 1}`);
      ids.push(sent.runId);
    }
    const runs = f.db.sql.prepare(`SELECT actual_window, actual_week, cost_units FROM runs WHERE id IN (${ids.join(',')})`).all() as any[];
    assert.ok(runs.every((r) => r.actual_window > 0 && r.actual_week > 0 && r.cost_units === null), JSON.stringify(runs));
    const ratio = f.inst.runner.usageFor('codex').ratio('window');
    assert.equal(ratio.learned, true);
    assert.ok(ratio.value < 1.5, `2 points of quota per ~6 units: ${ratio.value}`);
    const after = await ask();
    assert.equal(after.calibrated, true);
    assert.ok(after.window && after.window.lo < after.window.hi);
    assert.equal(after.basis, 'model');
    assert.equal(f.inst.usage.ratio('window').learned, false, "Claude's ratio is untouched");
  } finally {
    delete process.env.FAKE_CODEX_COUNTER;
    delete process.env.FAKE_CODEX_SCALE;
  }
});

test('the state carries a forecast per provider, from the readings Clauto stored', async () => {
  const f = fixture([]);
  const now = Date.now();
  const windowReset = now + 6 * 3600_000;
  const weekReset = now + 2 * 86400_000;
  for (let i = 6; i >= 0; i--) {
    f.db.sql
      .prepare("INSERT INTO usage_snapshots (ts, provider, window_pct, window_resets, week_pct, week_resets, source) VALUES (?, 'claude', ?, ?, ?, ?, 'server')")
      .run(now - i * 10 * 60_000, 24 + (6 - i), windowReset, 36 + (6 - i) / 3, weekReset);
  }
  f.inst.usage.applyRate({ status: 'allowed', windowPct: 30, windowResetsAt: windowReset, weekPct: 38, weekResetsAt: weekReset });
  const state = await apiGet(f, '/state');
  const claude = state.forecast.claude;
  assert.equal(claude.provider, 'claude');
  assert.ok(Math.abs(claude.window.ratePerHour - 6) < 0.5, `${claude.window.ratePerHour}`);
  assert.ok(claude.window.budgetAt > now && claude.window.budgetAt < windowReset);
  assert.equal(claude.week.state, 'under');
  assert.ok(claude.week.projectedPct > 38 && claude.week.projectedPct < 80);
  assert.deepEqual(state.forecast.codex.window, { ratePerHour: null, budgetAt: null, limitAt: null });
  assert.equal(state.forecast.codex.week.state, 'unknown');
});

test('a big card that fit a fresh window still starts after the Icebox ideas run spent some of it', async () => {
  const f = fixture(['Big rework #opus']);
  // Needs about 43% at p90: it fits a fresh window, but not the 10% the ideas run reports on top of it.
  f.db.saveSettings({ ...f.db.getSettings(), windowBudgetPct: 50 });
  freshWindow(f);
  addProject(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'Testing');
  stop(f);
  assert.equal(ideaCalls(f.log).length, 1, 'the ideas run came first');
  assert.equal(rungOf(fakeCalls(f.log)[0]).model, 'opus');
});

test('review: a follow-up prompt refines a card on its branch, in the card\'s own session, and keeps it in review', async () => {
  const f = fixture(['Polish the list']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const [b] = (await apiGet(f, `/projects/${p.id}/changes`)).branches;
  const session = (f.db.sql.prepare('SELECT session_id FROM tasks').get() as { session_id: string }).session_id;
  const originalChoice = rungOf(fakeCalls(f.log).at(-1)!);
  assert.deepEqual(b.refineChoice, { provider: 'claude', ...originalChoice });

  assert.equal((await apiPost(f, `/projects/${p.id}/refine`, { branch: b.branch, prompt: '  ' })).status, 400);
  assert.equal((await apiPost(f, `/projects/${p.id}/refine`, { branch: 'main', prompt: 'x' })).status, 400);
  const res = await apiPost(f, `/projects/${p.id}/refine`, { branch: b.branch, prompt: 'Sort it by date too' });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).state, 'running');
  await until(() => f.inst.shipper.refineJob(p.id)?.state !== 'running', 15000, 'follow-up finished');

  const job = f.inst.shipper.refineJob(p.id)!;
  assert.deepEqual([job.state, job.testsPassed, job.commits, job.error], ['done', true, 1, null]);
  const last = fakeCalls(f.log).at(-1)!;
  assert.equal(last.resume, session, 'continues the card\'s session');
  assert.deepEqual(rungOf(last), originalChoice, 'omitted options keep the card\'s model and effort');
  assert.match(last.prompt, /Sort it by date too/);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${b.branch}`), '2');
  assert.deepEqual(lanes(f.boardFile).Testing, ['Polish the list']);
  assert.match(readFileSync(f.boardFile, 'utf8'), /refined in review: made the change · tests pass · 1 commit/);
  const after = (await apiGet(f, `/projects/${p.id}/changes`)).branches[0];
  assert.deepEqual([after.ready, after.testsPassed, after.commits.length], [true, true, 2]);
  assert.match(after.summary, /then: made the change/);
});

test('review: a follow-up starts a new session from the card when the old one is gone, and reports failing tests', async () => {
  const f = fixture(['[lose-session] Tidy the header']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card in Testing');
  f.inst.autopilot.pause();
  const p = f.db.listProjects()[0];
  const [b] = (await apiGet(f, `/projects/${p.id}/changes`)).branches;

  assert.equal((await apiPost(f, `/projects/${p.id}/refine`, { branch: b.branch, prompt: 'Make the title bold', model: 'opus', effort: 'high' })).status, 200);
  // Nothing else may change the repo while it runs.
  assert.equal((await apiPost(f, `/projects/${p.id}/discard`, { branch: b.branch })).status, 409);
  await until(() => f.inst.shipper.refineJob(p.id)?.state !== 'running', 15000, 'follow-up finished');
  assert.equal(f.inst.shipper.refineJob(p.id)!.state, 'done');
  const last = fakeCalls(f.log).at(-1)!;
  assert.equal(last.resume, null);
  assert.deepEqual(rungOf(last), { model: 'opus', effort: 'high' }, 'a fresh session keeps the requested options');
  assert.match(last.prompt, /Card:\n\[lose-session\] Tidy the header/);
  assert.match(last.prompt, /Make the title bold/);

  // A follow-up that breaks the tests is committed, but says so and leaves the branch marked as failing.
  sh(f.repo, 'checkout', '-q', b.branch);
  writeFileSync(join(f.repo, 'FAIL'), 'x');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'break the tests');
  sh(f.repo, 'checkout', '-q', 'main');
  assert.equal((await apiPost(f, `/projects/${p.id}/refine`, { branch: b.branch, prompt: 'One more thing' })).status, 200);
  await until(() => f.inst.shipper.refineJob(p.id)?.state !== 'running', 15000, 'second follow-up finished');
  const job = f.inst.shipper.refineJob(p.id)!;
  assert.deepEqual([job.state, job.testsPassed], ['error', false]);
  assert.match(job.error!, /tests failed/);
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).branches[0].testsPassed, false);
});

test('review: a follow-up sent while autopilot works in the project waits for its card, then runs before the next one', async () => {
  const f = fixture(['Polish the list', '[slow] Second', 'Third']);
  start(f);
  await until(() => f.inst.autopilot.working && f.inst.autopilot.status.current?.title === '[slow] Second', 15000, 'working on the slow card');
  const p = f.db.listProjects()[0];
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  const b = view.branches.find((x: any) => x.title === 'Polish the list');
  assert.match(view.blocker, /Autopilot is working/);
  assert.equal(view.refineBlocker, null);
  assert.match(view.refineWait, /autopilot to finish "\[slow\] Second"/);

  // Queued, then called off: nothing runs.
  const queued = await apiPost(f, `/projects/${p.id}/refine`, { branch: b.branch, prompt: 'Never mind' });
  assert.equal(queued.status, 200);
  assert.equal(((await queued.json()) as any).state, 'queued');
  assert.equal((await apiPost(f, `/projects/${p.id}/discard`, { branch: b.branch })).status, 409);
  assert.equal((await apiPost(f, `/projects/${p.id}/refine`, { branch: b.branch, prompt: 'Twice' })).status, 409);
  assert.equal(((await (await apiPost(f, `/projects/${p.id}/refine/stop`, {})).json()) as any).ok, true);
  assert.deepEqual([f.inst.shipper.refineJob(p.id)!.state, f.inst.shipper.refineJob(p.id)!.error], ['error', 'Cancelled before it started.']);

  assert.equal((await apiPost(f, `/projects/${p.id}/refine`, { branch: b.branch, prompt: 'Sort it by date too' })).status, 200);
  await until(() => !['queued', 'running'].includes(f.inst.shipper.refineJob(p.id)!.state), 20000, 'follow-up finished');
  assert.equal(f.inst.shipper.refineJob(p.id)!.state, 'done');
  await until(() => lanes(f.boardFile).Testing.length === 3, 20000, 'all cards in Testing');
  stop(f);
  const prompts = fakeCalls(f.log).map((c) => c.prompt);
  const at = (re: RegExp) => prompts.findIndex((x) => re.test(x));
  assert.ok(!prompts.some((x) => /Never mind/.test(x)), 'the cancelled follow-up never ran');
  assert.ok(at(/^\[slow\] Second$/) < at(/Sort it by date too/), 'after the card autopilot was working on');
  assert.ok(at(/Sort it by date too/) < at(/^Third$/), 'before autopilot takes the next card');
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${b.branch}`), '2');
});

test('review: a task set aside at its usage limit does not hold up a follow-up in its project', async () => {
  const f = fixture(['Polish the list', '[ratelimit] Big job']);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1 && f.inst.autopilot.status.mode === 'waiting' && !f.inst.autopilot.working, 15000, 'big job set aside');
  assert.equal(f.inst.autopilot.tasks.waiting().length, 1);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  const p = f.db.listProjects()[0];
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  const b = view.branches.find((x: any) => x.title === 'Polish the list');
  assert.deepEqual([view.refineBlocker, view.refineWait], [null, null]);
  // The set-aside card's own branch can't be refined while autopilot still owes it work.
  const aside = view.branches.find((x: any) => x.title === '[ratelimit] Big job');
  if (aside) assert.equal((await apiPost(f, `/projects/${p.id}/refine`, { branch: aside.branch, prompt: 'x' })).status, 409);

  const res = await apiPost(f, `/projects/${p.id}/refine`, { branch: b.branch, prompt: 'Sort it by date too' });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).state, 'running');
  await until(() => f.inst.shipper.refineJob(p.id)!.state !== 'running', 15000, 'follow-up finished');
  assert.equal(f.inst.shipper.refineJob(p.id)!.state, 'done');
  stop(f);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.deepEqual(lanes(f.boardFile).Doing, ['[ratelimit] Big job']);
  assert.equal(f.inst.autopilot.tasks.waiting().length, 1, 'the set-aside task still waits for its limit');
});

for (const provider of ['claude', 'codex'] as const) {
  test(`review: ${provider} follow-ups use the selected model and effort in the card's session`, async () => {
    const f = fixture(['Adjust the card']);
    const log = provider === 'codex' ? join(f.base, 'codex.log') : f.log;
    if (provider === 'codex') process.env.FAKE_CODEX_LOG = log;
    try {
      const p = addProject(f, { provider });
      start(f);
      await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card in Testing');
      f.inst.autopilot.pause();
      const [b] = (await apiGet(f, `/projects/${p.id}/changes`)).branches;
      assert.equal(b.refineChoice.provider, provider);
      const session = (f.db.sql.prepare('SELECT session_id FROM tasks').get() as { session_id: string }).session_id;
      const path = `/projects/${p.id}/refine`;
      const body = { branch: b.branch, prompt: 'Adjust the spacing' };
      for (const invalid of [{ model: '' }, { model: '  ' }, { model: 123 }, { effort: 'huge' }, { effort: null }]) {
        assert.equal((await apiPost(f, path, { ...body, ...invalid })).status, 400);
      }
      if (provider === 'codex') {
        assert.equal((await apiPost(f, path, { ...body, effort: 'max' })).status, 409);
        assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
      }
      const model = provider === 'claude' ? 'opus' : 'gpt-fake-mini';
      const effort = 'xhigh';
      assert.equal((await apiPost(f, path, { ...body, model: ` ${model} `, effort })).status, 200);
      await until(() => f.inst.shipper.refineJob(p.id)?.state !== 'running', 15000, 'follow-up finished');
      assert.equal(f.inst.shipper.refineJob(p.id)!.state, 'done');
      const last = allCalls(log).at(-1)!;
      assert.equal(last.resume, session);
      assert.equal(last.args[last.args.indexOf('--model') + 1], model);
      if (provider === 'claude') assert.equal(rungOf(last).effort, effort);
      else assert.ok(last.args.includes('model_reasoning_effort="xhigh"'));
      const run = f.db.sql.prepare('SELECT provider, model, effort FROM runs WHERE id = ?').get(f.inst.shipper.refineJob(p.id)!.runId);
      assert.deepEqual({ ...run }, { provider, model, effort });
      assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    } finally {
      if (provider === 'codex') delete process.env.FAKE_CODEX_LOG;
    }
  });
}

// ---- Related cards share one chat and one branch ----

const chainTasks = (f: ReturnType<typeof fixture>) => f.db.sql.prepare('SELECT * FROM tasks ORDER BY id').all() as any[];
const settled = (f: ReturnType<typeof fixture>, n: number) => () => {
  const l = lanes(f.boardFile);
  return l.Testing.length + l.Done.length === n;
};
/** Runs the cards in order, with their chat settings, until all of them are finished in Testing or Done. */
async function runChain(cardTitles: string[], extra: Partial<Project> = {}) {
  const f = fixture(cardTitles);
  addProject(f, extra);
  start(f);
  await until(settled(f, cardTitles.length), 30000, 'all cards finished');
  f.inst.autopilot.pause();
  return f;
}

test('chat auto: a related card resumes the earlier card\'s chat and goes on its branch', async () => {
  const f = await runChain(['Add the list endpoint', '[related] Paginate the list'], { chat: 'auto' });
  const [a, b] = chainTasks(f);
  assert.equal(joinCalls(f.log).length, 1);
  assert.equal(joinCalls(f.log)[0].args[joinCalls(f.log)[0].args.indexOf('--model') + 1], 'haiku');
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].resume, null);
  assert.equal(calls[1].resume, calls[0].session);
  assert.match(calls[1].prompt, /^Clauto note: this is a new card in the same chat\.[\s\S]*Card:\n\[related\] Paginate the list/);
  assert.equal(b.branch, a.branch);
  assert.equal(b.chat_parent, a.id);
  assert.equal(b.session_id, calls[0].session);
  assert.equal(a.ctx_tokens, 1150);
  assert.match(b.why, /same chat as "Add the list endpoint": same area/);
  assert.match(readFileSync(f.boardFile, 'utf8'), /continues the chat of "Add the list endpoint"/);
  // Two commits, one per card, on the one branch.
  const bodies = sh(f.repo, 'log', '--reverse', '--format=%B%x00', `main..${a.branch}`).split('\0').map((s) => s.trim()).filter(Boolean);
  assert.equal(bodies.length, 2);
  assert.match(bodies[0], new RegExp(`Card: ${a.card_id}$`));
  assert.match(bodies[1], new RegExp(`Card: ${b.card_id}$`));
  const p = f.db.listProjects()[0];
  const view = await f.inst.shipper.changes(p);
  assert.equal(view.branches.length, 1);
  assert.deepEqual(view.branches[0].cards.map((c) => c.cardId), [a.card_id, b.card_id]);
  assert.equal(view.branches[0].ready, true);
});

test('chat auto: an unrelated or failed answer gives the card its own chat and branch', async () => {
  for (const [second, calls] of [['Settings dark mode', 1], ['[chain-error] Settings dark mode', 1]] as const) {
    const f = await runChain(['Add the list endpoint', second], { chat: 'auto' });
    const [a, b] = chainTasks(f);
    assert.equal(joinCalls(f.log).length, calls);
    assert.notEqual(b.branch, a.branch);
    assert.equal(b.chat_parent, null);
    assert.equal(fakeCalls(f.log)[1].resume, null);
    assert.doesNotMatch(fakeCalls(f.log)[1].prompt, /same chat/);
  }
});

test('chat never and #new-chat never ask, and the tag stays out of the prompt and the branch name', async () => {
  const f1 = await runChain(['Add the list endpoint', '[related] Paginate the list'], { chat: 'never' });
  assert.equal(joinCalls(f1.log).length, 0);
  assert.notEqual(chainTasks(f1)[0].branch, chainTasks(f1)[1].branch);
  const f2 = await runChain(['Add the list endpoint', '[related] #new-chat Paginate the list'], { chat: 'auto' });
  assert.equal(joinCalls(f2.log).length, 0);
  const [a, b] = chainTasks(f2);
  assert.notEqual(a.branch, b.branch);
  assert.doesNotMatch(b.branch, /new|chat/);
  assert.doesNotMatch(fakeCalls(f2.log)[1].prompt, /#new-chat/);
  assert.equal(fakeCalls(f2.log)[1].resume, null);
});

test('#same-chat and chat always continue the chat without asking', async () => {
  const f1 = await runChain(['Add the list endpoint', 'Paginate the list #same-chat'], { chat: 'never' });
  assert.equal(joinCalls(f1.log).length, 0);
  assert.equal(chainTasks(f1)[1].branch, chainTasks(f1)[0].branch);
  assert.match(chainTasks(f1)[1].why, /its #same-chat tag/);
  assert.doesNotMatch(fakeCalls(f1.log)[1].prompt, /#same-chat/);
  assert.doesNotMatch(chainTasks(f1)[1].branch, /same|chat/);
  const f2 = await runChain(['Add the list endpoint', 'Paginate the list'], { chat: 'always' });
  assert.equal(joinCalls(f2.log).length, 0);
  assert.equal(chainTasks(f2)[1].branch, chainTasks(f2)[0].branch);
  assert.match(chainTasks(f2)[1].why, /this project keeps one chat/);
  assert.equal(fakeCalls(f2.log)[1].resume, fakeCalls(f2.log)[0].session);
});

test('a chained card that changes nothing goes to Testing, not Done, and leaves the branch', async () => {
  const f = await runChain(['Add the list endpoint', '[no-change] Check the list'], { chat: 'always', autoDone: true });
  const [a, b] = chainTasks(f);
  assert.deepEqual(lanes(f.boardFile).Done, ['Add the list endpoint']);
  assert.deepEqual(lanes(f.boardFile).Testing, ['[no-change] Check the list']);
  assert.equal(b.chat_parent, a.id);
  assert.equal(b.branch, null);
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${a.branch}`), '1');
  assert.match(readFileSync(f.boardFile, 'utf8'), /no file changes/);
  const view = await f.inst.shipper.changes(f.db.listProjects()[0]);
  assert.deepEqual(view.branches.map((x) => x.cards.length), [1]);
});

test('a chained card that blocks with work forks onto its own branch, and merging it sweeps the first card', async () => {
  const f = await runChain(['Add the list endpoint'], { chat: 'always' });
  // The first card alone is waiting; now add the second card that blocks.
  const b0 = parseBoard(readFileSync(f.boardFile, 'utf8'));
  insertCardTop(findLane(b0, 'This week')!, { kind: 'card', lines: ['- [ ] [needs-input] Paginate the list'] });
  writeFileSync(f.boardFile, serializeBoard(b0));
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Blocked.length === 1, 30000, 'second card blocked');
  f.inst.autopilot.pause();
  const [a, b] = chainTasks(f);
  assert.equal(b.chat_parent, a.id);
  assert.notEqual(b.branch, a.branch);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.match(sh(f.repo, 'log', '-1', '--format=%s', b.branch), /^clauto\(wip\):/);
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${a.branch}`), '1');
  const p = f.db.listProjects()[0];
  const view = await f.inst.shipper.changes(p);
  assert.deepEqual(view.branches.map((x) => [x.branch, x.ready]), [[a.branch, true], [b.branch, false]]);

  // Once the card is finished on its fork (simulated: the WIP commit is dropped), merging the fork takes the first card with it.
  sh(f.repo, 'branch', '-f', b.branch, `${b.branch}~1`);
  f.db.sql.prepare("UPDATE tasks SET state = 'testing' WHERE id = ?").run(b.id);
  f.inst.store.move(f.boardFile, b.card_id, 'Testing');
  await f.inst.shipper.start({ ...p, testCommand: '' }, [b.branch]);
  await until(() => !f.inst.shipper.running, 15000, 'merge finished');
  assert.equal(f.inst.shipper.job(p.id)?.error, null);
  assert.deepEqual(lanes(f.boardFile).Done.sort(), ['Add the list endpoint', '[needs-input] Paginate the list']);
  assert.equal(sh(f.repo, 'branch', '--list', 'clauto/*'), '');
  assert.equal(chainTasks(f)[0].state, 'merged');
});

test('a card whose first card was dragged back to This week is not ready', async () => {
  const f = await runChain(['Add the list endpoint', 'Paginate the list'], { chat: 'always' });
  const [a] = chainTasks(f);
  const p = f.db.listProjects()[0];
  assert.equal(await f.inst.shipper.readyCount(p.id), 1);
  f.inst.store.move(f.boardFile, a.card_id, 'This week');
  assert.equal(await f.inst.shipper.readyCount(p.id), 0);
  assert.equal((await f.inst.shipper.changes(p)).branches[0].ready, false);
});

test('a later round resumes the card\'s own chat, unless chat is never', async () => {
  for (const chat of ['auto', 'never'] as const) {
    const f = fixture(['Add the list endpoint']);
    addProject(f, { chat });
    start(f);
    await until(settled(f, 1), 20000, 'first round');
    f.inst.autopilot.pause();
    const [a] = chainTasks(f);
    f.inst.store.move(f.boardFile, a.card_id, 'This week');
    f.inst.autopilot.start();
    await until(() => chainTasks(f).length === 2 && chainTasks(f)[1].state === 'testing', 20000, 'second round');
    f.inst.autopilot.pause();
    const calls = fakeCalls(f.log);
    assert.equal(calls.length, 2);
    assert.equal(joinCalls(f.log).length, 0);
    const b = chainTasks(f)[1];
    assert.equal(b.branch, a.branch);
    if (chat === 'auto') {
      assert.equal(calls[1].resume, calls[0].session);
      assert.match(calls[1].prompt, /back for another round/);
      assert.equal(b.chat_parent, a.id);
    } else {
      assert.equal(calls[1].resume, null);
      assert.doesNotMatch(calls[1].prompt, /another round/);
    }
  }
});

test('a lost session on a chained first run starts fresh from the card', async () => {
  const f = await runChain(['Add the list endpoint', '[lose-session] Paginate the list'], { chat: 'always' });
  const [a, b] = chainTasks(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].resume, calls[0].session);
  assert.equal(calls[2].resume, null);
  assert.match(calls[2].prompt, /could not be resumed[\s\S]*already committed on this branch/);
  assert.equal(b.branch, a.branch);
  assert.equal(b.attempts, 0);
  assert.equal(b.session_id, calls[2].session);
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${a.branch}`), '2');
});

test('a chat that has grown big, or hit chatMaxCards, is not continued', async () => {
  const big = await runChain(['[big-chat] Add the list endpoint', 'Paginate the list'], { chat: 'always' });
  assert.equal(chainTasks(big)[0].ctx_tokens, 90150);
  assert.notEqual(chainTasks(big)[1].branch, chainTasks(big)[0].branch);
  const f = await runChain(['Add the list endpoint', 'Paginate the list', 'Sort the list'], { chat: 'always', chatMaxCards: 2 });
  const [a, b, c] = chainTasks(f);
  assert.equal(b.branch, a.branch);
  assert.notEqual(c.branch, a.branch);
  assert.equal(fakeCalls(f.log)[2].resume, null);
});

test('the chat to continue is the newest session of the earlier card, which can change on a resume', async () => {
  const f = await runChain(['[error-once] [new-session] Add the list endpoint', '[related] Paginate the list'], { chat: 'auto' });
  const [a] = chainTasks(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 3);
  const newest = (f.db.sql.prepare("SELECT session_id FROM runs WHERE task_id = ? AND kind = 'task' ORDER BY id DESC LIMIT 1").get(a.id) as { session_id: string }).session_id;
  assert.notEqual(newest, calls[1].resume);
  assert.equal(calls[2].resume, newest);
});

test('a card\'s run answers which chat it belongs to', async () => {
  const f = await runChain(['Add the list endpoint', 'Paginate the list'], { chat: 'always' });
  const runs = f.db.sql.prepare("SELECT id FROM runs WHERE kind = 'task' ORDER BY id").all() as { id: number }[];
  const second = await apiGet(f, `/runs/${runs[1].id}/task`);
  assert.equal(second.title, 'Paginate the list');
  assert.deepEqual(second.chatOf, { taskId: chainTasks(f)[0].id, title: 'Add the list endpoint' });
  assert.deepEqual(second.chat.map((r: any) => [r.runId, r.title]), [[runs[0].id, 'Add the list endpoint'], [runs[1].id, 'Paginate the list']]);
  assert.equal((await apiGet(f, `/runs/${runs[0].id}/task`)).chatOf, null);
  const probe = f.db.sql.prepare("INSERT INTO runs (kind, model, effort, preset, prompt, appended, status, started_at) VALUES ('probe', 'm', 'low', 'x', 'p', '', 'done', 1)").run();
  assert.equal(await apiGet(f, `/runs/${probe.lastInsertRowid}/task`), null);
  assert.equal((await f.inst.app.request('/api/runs/99999/task', {}, { incoming: { socket: { remoteAddress: '127.0.0.1' } } })).status, 404);
});

// ---- Skipping, steering and per-project settings ----

/** Waits until autopilot's card has its CLI running with a chat the CLI has reported. */
const running = (f: ReturnType<typeof fixture>, calls = 1) => until(() => fakeCalls(f.log).length >= calls && !!chainTasks(f).at(-1)?.session_id && f.inst.autopilot.status.current?.taskId === chainTasks(f).at(-1).id, 20000, 'the card running');

test('skip keeps the work on the card\'s branch, sets the card aside and goes on to the next card', async () => {
  const f = fixture(['[edit-first] [slow] [own-file] Skipped one', '[own-file] Next card']);
  addProject(f, { chat: 'auto' });
  start(f);
  await running(f);
  await until(() => existsSync(join(f.repo, 'early.txt')), 10000, 'early work');
  assert.equal(f.inst.autopilot.skipCurrent(), true);
  await until(() => lanes(f.boardFile).Testing.length === 1, 25000, 'next card in Testing');
  const [a, b] = chainTasks(f);
  assert.equal(a.state, 'abandoned');
  assert.equal(a.pending_prompt, null);
  assert.deepEqual(lanes(f.boardFile).Backlog, ['[edit-first] [slow] [own-file] Skipped one']);
  assert.match(readFileSync(f.boardFile, 'utf8'), new RegExp(`skipped · its work so far is kept on ${a.branch}`));
  assert.match(sh(f.repo, 'log', '-1', '--format=%B', a.branch), /^clauto\(wip\): [\s\S]*Skipped by the user/);
  assert.equal(sh(f.repo, 'show', `${a.branch}:early.txt`), 'edited before the pause');
  assert.notEqual(b.branch, a.branch);
  assert.equal(b.state, 'testing');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(f.db.getMeta('runErrorStreak', 0), 0);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) AS n FROM board_events WHERE to_lane = 'Blocked'").get()!.n, 0);

  // A later round goes on on the kept branch, and in the same chat.
  f.inst.store.move(f.boardFile, a.card_id, 'This week');
  await until(() => chainTasks(f).length === 3 && chainTasks(f)[2].state === 'testing', 30000, 'second round');
  f.inst.autopilot.pause();
  const again = chainTasks(f)[2];
  assert.equal(again.branch, a.branch);
  const calls = fakeCalls(f.log);
  assert.equal(calls.at(-1)!.resume, calls[0].session);
  assert.match(calls.at(-1)!.prompt, /back for another round/);
  assert.equal(sh(f.repo, 'show', `${a.branch}:early.txt`), 'edited before the pause');
  assert.doesNotMatch(sh(f.repo, 'log', '--format=%s', `main..${a.branch}`), /clauto\(wip\)/);
});

test('skip with nothing of the card\'s on the branch leaves no branch behind', async () => {
  const f = fixture(['[slow] Quiet card', 'Next card']);
  addProject(f);
  start(f);
  await running(f);
  assert.equal(f.inst.autopilot.skipCurrent(), true);
  await until(() => lanes(f.boardFile).Testing.length === 1, 25000, 'next card in Testing');
  f.inst.autopilot.pause();
  const [a, b] = chainTasks(f);
  assert.equal(a.state, 'abandoned');
  assert.equal(a.branch, null);
  assert.deepEqual(lanes(f.boardFile).Backlog, ['[slow] Quiet card']);
  assert.deepEqual(sh(f.repo, 'branch', '--list', 'clauto/*', '--format=%(refname:short)').split('\n'), [b.branch]);
  assert.match(readFileSync(f.boardFile, 'utf8'), /· skipped %%/);
});

test('steer stops only the run in progress and resumes the same chat with the note', async () => {
  const f = fixture(['[slow] [own-file] Steered card']);
  addProject(f);
  start(f);
  await running(f);
  assert.equal(f.inst.autopilot.steer('Use tabs, not spaces'), null);
  await until(settled(f, 1), 25000, 'card finished');
  f.inst.autopilot.pause();
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session);
  assert.match(calls[1].prompt, /the user sent this while you were working[\s\S]*Use tabs, not spaces[\s\S]*Take it into account and carry on with the card/);
  const [t] = chainTasks(f);
  assert.equal(t.attempts, 0);
  assert.equal(t.run_errors, 0);
  assert.equal(t.steer, null);
  assert.equal(t.state, 'testing');
});

test('a note sent before the task has a chat starts from the card with the note', async () => {
  const f = fixture(['[slow] [own-file] Steered card']);
  addProject(f);
  start(f);
  await running(f);
  f.db.sql.prepare('UPDATE tasks SET session_id = NULL').run();
  assert.equal(f.inst.autopilot.steer('First thing'), null);
  assert.equal(f.inst.autopilot.steer('Second thing'), null);
  await until(settled(f, 1), 25000, 'card finished');
  f.inst.autopilot.pause();
  const calls = fakeCalls(f.log);
  assert.equal(calls[1].resume, null);
  assert.match(calls[1].prompt, /^\[slow\] \[own-file\] Steered card\n\n[\s\S]*First thing\n\nSecond thing/);
});

test('a note sent while the tests run is taken before the card can finish', async () => {
  const f = fixture(['[own-file] Tested card']);
  addProject(f, { testCommand: `node -e "require('node:fs').appendFileSync('ran.log','x');setTimeout(()=>{},1500)"` });
  start(f);
  await until(() => existsSync(join(f.repo, 'ran.log')), 20000, 'tests running');
  assert.equal(f.inst.autopilot.steer('Also rename the helper'), null);
  await until(settled(f, 1), 30000, 'card finished');
  f.inst.autopilot.pause();
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session);
  assert.match(calls[1].prompt, /Also rename the helper/);
  assert.equal(sh(f.repo, 'show', `${chainTasks(f)[0].branch}:ran.log`), 'xx');
  assert.equal(chainTasks(f)[0].steer, null);
});

test('a note for a card that is committing or finished is refused', async () => {
  const f = await runChain(['Add the list endpoint'], {});
  const [t] = chainTasks(f);
  const tasks = f.inst.autopilot.tasks;
  assert.equal(tasks.steer(t.id, 'late'), 'That card is not running any more.');
  assert.equal(f.inst.autopilot.steer('late'), 'No card is running right now.');
  f.db.sql.prepare("UPDATE tasks SET state = 'committing' WHERE id = ?").run(t.id);
  assert.equal(tasks.steer(t.id, 'late'), 'The card is being committed; it is too late for a note.');
  assert.equal(chainTasks(f)[0].steer, null);
});

test('the project decides about the self-check, whatever Settings say', async () => {
  const off = fixture(['Add the list endpoint']);
  selfChecking(off);
  addProject(off, { selfCheck: 'off' });
  start(off);
  await until(settled(off, 1), 20000, 'card finished');
  off.inst.autopilot.pause();
  assert.equal(fakeCalls(off.log).length, 1);

  const on = fixture(['Add the list endpoint']);
  addProject(on, { selfCheck: 'on' });
  start(on);
  await until(settled(on, 1), 20000, 'card finished');
  on.inst.autopilot.pause();
  const calls = fakeCalls(on.log);
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /^Before Clauto takes your work/);
});

test('testAttempts is how often the tests may run on a card', async () => {
  const f = fixture(['[fail-tests] Breaks the tests']);
  addProject(f, { testAttempts: 1 });
  start(f);
  await until(() => lanes(f.boardFile).Blocked.length === 1, 20000, 'card blocked');
  f.inst.autopilot.pause();
  assert.equal(fakeCalls(f.log).length, 1);
  assert.match(chainTasks(f)[0].blocked_reason, /^Tests failed after 1 attempt:/);
});

test('the project\'s env reaches the test command and the AI', async () => {
  const f = fixture(['Add the list endpoint']);
  addProject(f, { env: { PROJ_VAR: 'yes' }, testCommand: `node -e "process.exit(process.env.PROJ_VAR === 'yes' ? 0 : 1)"` });
  start(f);
  await until(settled(f, 1), 20000, 'card finished');
  f.inst.autopilot.pause();
  assert.equal(chainTasks(f)[0].tests_passed, 1);
  assert.equal(fakeCalls(f.log)[0].env.PROJ_VAR, 'yes');
});

test('a CLI that goes quiet is stopped as a failed run, which the card retries', async () => {
  process.env.CLAUTO_RUN_IDLE_MS = '1500';
  try {
    const f = fixture(['[hang] Silent card']);
    addProject(f);
    start(f);
    await until(() => lanes(f.boardFile).Blocked.length === 1, 30000, 'card blocked');
    f.inst.autopilot.pause();
    const [t] = chainTasks(f);
    assert.match(t.blocked_reason, /^Failed twice\. Last error: The CLI produced no output for 2 seconds and was stopped\./);
    assert.doesNotMatch(t.blocked_reason, /Stopped by user/);
    assert.equal(t.run_errors, 2);
    assert.equal(fakeCalls(f.log).length, 2);
  } finally {
    delete process.env.CLAUTO_RUN_IDLE_MS;
  }
});

test('a resumed run that fails is not resumed again: the retry starts from the card', async () => {
  const f = fixture(['Add the list endpoint', '[error] Paginate the list']);
  addProject(f, { chat: 'always' });
  start(f);
  await until(() => lanes(f.boardFile).Blocked.length === 1, 30000, 'second card blocked');
  f.inst.autopilot.pause();
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].resume, calls[0].session);
  assert.equal(calls[2].resume, null);
  assert.match(calls[2].prompt, /could not be resumed[\s\S]*already committed on this branch[\s\S]*ended with an error/);
  assert.equal(chainTasks(f)[1].run_errors, 2);
});

// ---- review: merging is all or nothing, can be cancelled and taken back ------------------------------------------

/** Two finished cards waiting in Testing, autopilot paused. */
async function twoInReview(opts: Parameters<typeof fixture>[1] = {}, extra: Partial<Project> = {}) {
  const f = fixture(['[own-file] One', '[own-file] Two'], opts);
  const p = addProject(f, extra);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 2, 25000, 'both cards in Testing');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 5000, 'autopilot at rest');
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  return { f, p, branches: view.branches.map((b: any) => b.branch) as string[] };
}
const tipsOf = (f: ReturnType<typeof fixture>, branches: string[]) => branches.map((b) => sh(f.repo, 'rev-parse', b));
const merging = (f: ReturnType<typeof fixture>, id: number) => until(() => f.inst.shipper.job(id)?.state !== 'running', 20000, 'merge finished');

test('review: a board tracked in the repo, with card moves not committed, never stops a merge', async () => {
  const { f, p, branches } = await twoInReview({ boardInRepo: true });
  // The base branch moved on, so both branches have to be replayed onto it.
  writeFileSync(join(f.repo, 'base.txt'), 'base\n');
  sh(f.repo, 'add', '--', 'base.txt');
  sh(f.repo, 'commit', '-qm', 'Base moves', '--', 'base.txt');
  assert.equal(sh(f.repo, 'status', '--porcelain'), 'M Board.md', 'the card moves are uncommitted changes to a tracked file');
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches, push: false })).status, 200);
  await merging(f, p.id);
  const job = f.inst.shipper.job(p.id)!;
  assert.deepEqual([job.state, job.error, job.merged.length], ['done', null, 2]);
  assert.deepEqual(lanes(f.boardFile).Done.sort(), ['[own-file] One', '[own-file] Two']);
  assert.equal(sh(f.repo, 'log', '--format=%s', '-3', 'main').split('\n').length, 3);
  assert.equal(sh(f.repo, 'stash', 'list'), '', 'nothing of the board is left in a stash');
});

test('review: tests failing on the merged result put the base branch, the branches and the board back', async () => {
  const { f, p, branches } = await twoInReview({ boardInRepo: true });
  writeFileSync(join(f.repo, 'base.txt'), 'base\n');
  sh(f.repo, 'add', '--', 'base.txt');
  sh(f.repo, 'commit', '-qm', 'Base moves', '--', 'base.txt');
  const before = sh(f.repo, 'rev-parse', 'main');
  const tips = tipsOf(f, branches);
  const board = readFileSync(f.boardFile, 'utf8');
  f.db.updateProject(p.id, { ...f.db.getProject(p.id)!, testCommand: 'node -e "console.log(\'suite: 3 failed\');process.exit(1)"' });
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches, push: false })).status, 200);
  await merging(f, p.id);
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.state, 'error');
  assert.match(job.error!, /Tests failed after merging, so main is back where it was/);
  assert.match(job.output ?? '', /suite: 3 failed/);
  assert.deepEqual(job.merged, []);
  assert.equal(sh(f.repo, 'rev-parse', 'main'), before);
  // Each card is on its own branch again, as it was: merging one of them alone merges only that one.
  assert.deepEqual(tipsOf(f, branches), tips);
  assert.equal(readFileSync(f.boardFile, 'utf8'), board, 'the card moves the board held are not reset away');
  assert.deepEqual(lanes(f.boardFile).Testing.sort(), ['[own-file] One', '[own-file] Two']);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('review: a merge that fails half way takes back what it had already merged', async () => {
  const { f, p, branches } = await twoInReview();
  const before = sh(f.repo, 'rev-parse', 'main');
  const tips = tipsOf(f, branches);
  // The first branch fast-forwards; the second has to be replayed, which a hook refuses.
  const hooks = join(f.base, 'hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-rebase'), '#!/bin/sh\necho "rebase blocked by test hook" >&2\nexit 1\n', { mode: 0o755 });
  sh(f.repo, 'config', 'core.hooksPath', hooks);
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches, push: false })).status, 200);
  await merging(f, p.id);
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.state, 'error');
  assert.match(job.error!, /rebase blocked by test hook[\s\S]*Nothing was merged: main is back where it was/);
  assert.deepEqual(job.merged, []);
  assert.equal(sh(f.repo, 'rev-parse', 'main'), before);
  assert.deepEqual(tipsOf(f, branches), tips);
  assert.deepEqual(lanes(f.boardFile).Testing.sort(), ['[own-file] One', '[own-file] Two']);
  assert.deepEqual(chainTasks(f).map((t) => t.state), ['testing', 'testing']);
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).branches.length, 2, 'both cards are still in review');
});

test('review: a running merge can be cancelled, and nothing of it is kept', async () => {
  const { f, p, branches } = await twoInReview();
  const before = sh(f.repo, 'rev-parse', 'main');
  f.db.updateProject(p.id, { ...f.db.getProject(p.id)!, testCommand: 'node -e "setTimeout(()=>{},30000)"' });
  assert.equal((await apiPost(f, `/projects/${p.id}/ship/cancel`, {})).status, 409, 'nothing to cancel yet');
  assert.equal((await apiPost(f, `/projects/${p.id}/ship`, { branches, push: false })).status, 200);
  await until(() => f.inst.shipper.job(p.id)?.step === 'running tests on the merged result', 15000, 'tests running');
  assert.equal((await apiPost(f, `/projects/${p.id}/ship/cancel`, {})).status, 200);
  await merging(f, p.id);
  const job = f.inst.shipper.job(p.id)!;
  assert.equal(job.state, 'error');
  assert.match(job.error!, /^Cancelled\. main is back where it was/);
  assert.equal(sh(f.repo, 'rev-parse', 'main'), before);
  assert.deepEqual(lanes(f.boardFile).Testing.sort(), ['[own-file] One', '[own-file] Two']);
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).branches.length, 2);
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
});

test('review: the last merge can be undone until it is pushed', async () => {
  const { f, p, branches } = await twoInReview({ remote: true });
  const before = sh(f.repo, 'rev-parse', 'main');
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).undo, null);
  assert.equal((await apiPost(f, `/projects/${p.id}/undo-merge`, {})).status, 409);
  await apiPost(f, `/projects/${p.id}/ship`, { branches, push: false });
  await merging(f, p.id);
  const merged = await apiGet(f, `/projects/${p.id}/changes`);
  assert.deepEqual(merged.undo.cards.sort(), ['[own-file] One', '[own-file] Two']);
  assert.equal(merged.undo.commits, 2);

  const res = await apiPost(f, `/projects/${p.id}/undo-merge`, {});
  assert.equal(res.status, 200);
  const view = (await res.json()) as any;
  assert.equal(sh(f.repo, 'rev-parse', 'main'), before);
  assert.deepEqual(view.branches.map((b: any) => [b.branch, b.ready]), branches.map((b) => [b, true]));
  assert.deepEqual([view.undo, view.unpushed, view.job], [null, [], null]);
  assert.deepEqual(lanes(f.boardFile).Testing.sort(), ['[own-file] One', '[own-file] Two']);
  assert.deepEqual(lanes(f.boardFile).Done, []);
  assert.match(readFileSync(f.boardFile, 'utf8'), /merge undone · back in review on clauto\//);
  assert.deepEqual(chainTasks(f).map((t) => t.state), ['testing', 'testing']);
  assert.equal(f.db.sql.prepare('SELECT COUNT(*) AS n FROM review_work').get()!.n, 0);

  // Each card is on its own again: the second branch no longer carries the first card's commit.
  for (const b of branches) assert.equal(sh(f.repo, 'rev-list', '--count', `main..${b}`), '1', b);
  assert.equal((await apiPost(f, `/projects/${p.id}/discard`, { branch: branches[0] })).status, 200);
  await apiPost(f, `/projects/${p.id}/ship`, { branches: [branches[1]], push: false });
  await merging(f, p.id);
  assert.equal(f.inst.shipper.job(p.id)?.state, 'done');
  assert.equal(sh(f.repo, 'rev-list', '--count', `${before}..main`), '1', 'only the second card is on main');
  assert.doesNotMatch(sh(f.repo, 'log', '--format=%s', `${before}..main`), /One/);
  branches.splice(0, 2);
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).branches.length, 0);

  // Pushed, a merge stands: what is on the remote is only ever reverted.
  assert.notEqual((await apiGet(f, `/projects/${p.id}/changes`)).undo, null);
  await apiPost(f, `/projects/${p.id}/ship`, { branches: [] });
  await merging(f, p.id);
  assert.equal(f.inst.shipper.job(p.id)?.pushed, true);
  assert.equal((await apiGet(f, `/projects/${p.id}/changes`)).undo, null);
  assert.equal((await apiPost(f, `/projects/${p.id}/undo-merge`, {})).status, 409);
});

test('review: unfinished work is never merged, and the review says what it waits for', async () => {
  const f = fixture(['[needs-input] Stuck card']);
  const p = addProject(f);
  start(f);
  await until(() => lanes(f.boardFile).Blocked.length === 1, 25000, 'card blocked');
  f.inst.autopilot.pause();
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  assert.equal(view.branches.length, 1);
  assert.deepEqual([view.branches[0].ready, view.branches[0].wip], [false, true]);
  assert.match(view.branches[0].hold, /"\[needs-input\] Stuck card" is blocked/);
  const refused = await apiPost(f, `/projects/${p.id}/ship`, { branches: [view.branches[0].branch], push: false });
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as any).error, /can't be merged yet: .*is blocked/);
  assert.deepEqual(lanes(f.boardFile).Blocked, ['[needs-input] Stuck card']);
});

test('review: a commit can be reworded and a file\'s changes read', async () => {
  const f = fixture(['[split] Split work']);
  const p = addProject(f);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'card in Testing');
  f.inst.autopilot.pause();
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  const b = view.branches[0];
  assert.equal(b.hold, null);
  const first = b.commits[0];
  assert.deepEqual(await apiGet(f, `/projects/${p.id}/commit-message?sha=${first.sha}`), { message: 'Add a' });
  const res = await apiPost(f, `/projects/${p.id}/reword-commit`, { branch: b.branch, sha: first.sha, message: 'Add the a file\n\nFor the first half of the card.' });
  assert.equal(res.status, 200);
  const after = (await res.json()) as any;
  assert.deepEqual(after.branches[0].commits.map((c: any) => c.subject), ['Add the a file', b.commits[1].subject]);
  assert.match(sh(f.repo, 'log', '-1', '--format=%B', `${b.branch}~1`), /^Add the a file\n\nFor the first half of the card\.\n\nCard: [0-9a-f]{6}$/);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(after.branches[0].ready, true);
  assert.equal((await apiPost(f, `/projects/${p.id}/reword-commit`, { branch: b.branch, sha: first.sha, message: 'gone' })).status, 409, 'the old sha is no longer on the branch');
  assert.equal((await apiPost(f, `/projects/${p.id}/reword-commit`, { branch: 'main', sha: first.sha, message: 'x' })).status, 400);
  const diff = await apiGet(f, `/projects/${p.id}/diff?branch=${encodeURIComponent(b.branch)}&file=a.txt`);
  assert.match(diff.diff, /^\+a$/m);
  assert.equal((await f.inst.app.request(`/api/projects/${p.id}/diff?branch=main&file=a.txt`, {}, local)).status, 400);
});

test('review: a card branch Clauto pushed is deleted here when merged, and on the remote once the base branch is pushed', async () => {
  const f = fixture(['[own-file] Pushed card'], { remote: true });
  const p = addProject(f, { allowPush: true });
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 20000, 'card in Testing');
  f.inst.autopilot.pause();
  const branch = chainTasks(f)[0].branch;
  assert.match(sh(f.remote, 'branch', '--list', 'clauto/*'), new RegExp(branch.replace('clauto/', '')));
  // The base branch moves, so the merge replays the branch: it no longer matches the copy that was pushed.
  writeFileSync(join(f.repo, 'base.txt'), 'base\n');
  sh(f.repo, 'add', '-A');
  sh(f.repo, 'commit', '-qm', 'Base moves');
  await apiPost(f, `/projects/${p.id}/ship`, { branches: [branch], push: false });
  await merging(f, p.id);
  assert.equal(f.inst.shipper.job(p.id)?.state, 'done');
  assert.equal(sh(f.repo, 'branch', '--list', 'clauto/*'), '', 'the merged branch is gone here');
  assert.notEqual(sh(f.remote, 'branch', '--list', 'clauto/*'), '', 'its copy stays on the remote until the merge is pushed');
  await apiPost(f, `/projects/${p.id}/ship`, { branches: [] });
  await merging(f, p.id);
  assert.equal(f.inst.shipper.job(p.id)?.pushed, true);
  assert.equal(sh(f.remote, 'branch', '--list', 'clauto/*'), '');
  assert.equal(sh(f.repo, 'branch', '-r', '--list', 'origin/clauto/*'), '');
});

test('review: without a remote, what was merged is listed and can be reverted', async () => {
  const { f, p, branches } = await twoInReview();
  await apiPost(f, `/projects/${p.id}/ship`, { branches: [branches[0]], push: false });
  await merging(f, p.id);
  const view = await apiGet(f, `/projects/${p.id}/changes`);
  assert.equal(view.remote, null);
  assert.equal(view.unpushed.length, 1);
  const res = await apiPost(f, `/projects/${p.id}/revert-commit`, { sha: view.unpushed[0].sha });
  assert.equal(res.status, 200);
  assert.match(sh(f.repo, 'log', '-1', '--format=%s', 'main'), /^Revert /);
});

// ---- the card can be stepped into at every phase -------------------------------------------------------------------

test('a commit the repository\'s hooks refuse gets a repair run, like failing tests', async () => {
  const f = fixture(['[fail-tests] Hooked card']);
  addProject(f, { testCommand: '' });
  const hooks = join(f.base, 'hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nif [ -f FAIL ]; then echo "lint: FAIL must not be committed" >&2; exit 1; fi\n', { mode: 0o755 });
  sh(f.repo, 'config', 'core.hooksPath', hooks);
  start(f);
  await until(() => lanes(f.boardFile).Testing.length === 1, 25000, 'card in Testing');
  stop(f);
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session);
  assert.match(calls[1].prompt, /the repository refused the commit[\s\S]*lint: FAIL must not be committed[\s\S]*never bypass, skip or disable the hook/);
  const [t] = chainTasks(f);
  assert.deepEqual([t.state, t.test_fails], ['testing', 1]);
  assert.equal(sh(f.repo, 'rev-list', '--count', `main..${t.branch}`), '1');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
});

test('a commit refused with no repair run left blocks the card with what the hook said', async () => {
  const f = fixture(['[fail-twice] Hooked card']);
  addProject(f, { testCommand: '', testAttempts: 1 });
  const hooks = join(f.base, 'hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho "lint: FAIL must not be committed" >&2\nexit 1\n', { mode: 0o755 });
  sh(f.repo, 'config', 'core.hooksPath', hooks);
  start(f);
  await until(() => lanes(f.boardFile).Blocked.length === 1, 25000, 'card blocked');
  stop(f);
  assert.match(readFileSync(f.boardFile, 'utf8'), /The repository refused the commit \(a commit hook said no\): lint: FAIL must not be committed/);
  assert.equal(sh(f.repo, 'status', '--porcelain'), '', 'the work is kept on the branch, not left in the checkout');
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('Stop now after Pause now blocks the card instead of leaving it paused', async () => {
  const f = fixture(['[slow] Stop me after all']);
  start(f);
  await running(f);
  f.inst.autopilot.pause();
  await f.inst.autopilot.stopNow();
  await until(() => !f.inst.autopilot.working, 8000, 'run ended');
  assert.deepEqual(lanes(f.boardFile).Blocked, ['[slow] Stop me after all']);
  assert.equal(f.inst.autopilot.tasks.pending(), undefined);
  assert.equal(f.inst.autopilot.status.mode, 'off');
});

test('skipping after Pause now sets the card aside; a card being committed is not skipped', async () => {
  const f = fixture(['[slow] Skip me after all']);
  start(f);
  await running(f);
  const id = f.inst.autopilot.status.current!.taskId;
  f.db.sql.prepare("UPDATE tasks SET state = 'committing' WHERE id = ?").run(id);
  assert.deepEqual(await f.inst.autopilot.skip(), { error: 'The card is being committed: it will be in Testing in a moment.' });
  assert.equal(await f.inst.autopilot.accept(), 'The card is being committed: it will be in Testing in a moment.');
  assert.equal(f.inst.autopilot.skipCurrent(), false);
  f.db.sql.prepare("UPDATE tasks SET state = 'running' WHERE id = ?").run(id);
  f.inst.autopilot.pause();
  assert.deepEqual(await f.inst.autopilot.skip(), { skipped: 'card' });
  await until(() => !f.inst.autopilot.working, 8000, 'run ended');
  assert.deepEqual(lanes(f.boardFile).Backlog, ['[slow] Skip me after all']);
  assert.equal(f.inst.autopilot.tasks.pending(), undefined);
});

test('a paused card can be taken as it is: its work is committed and it goes to Testing', async () => {
  const f = fixture(['[edit-first] [slow] Half done', 'Next card']);
  start(f);
  await until(() => working(f) && existsSync(join(f.repo, 'early.txt')), 8000, 'AI edited the tree');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 8000, 'run stopped');
  const res = await apiPost(f, '/autopilot/accept', {});
  assert.equal(res.status, 200);
  const [t] = chainTasks(f);
  assert.equal(t.state, 'testing');
  assert.deepEqual(lanes(f.boardFile).Testing, ['[edit-first] [slow] Half done']);
  assert.match(readFileSync(f.boardFile, 'utf8'), /taken as it is at your request, before its checks and tests were done/);
  assert.equal(sh(f.repo, 'show', `${t.branch}:early.txt`), 'edited before the pause');
  assert.doesNotMatch(sh(f.repo, 'log', '--format=%s', `main..${t.branch}`), /clauto\(wip\)/);
  assert.equal(sh(f.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(f.repo, 'status', '--porcelain'), '');
  // It is in review like any finished card, and autopilot is still paused with nothing left to resume.
  const view = await apiGet(f, `/projects/${t.project_id}/changes`);
  assert.deepEqual([view.branches[0].ready, view.branches[0].testsPassed], [true, null]);
  assert.equal(f.inst.autopilot.status.mode, 'paused');
  assert.equal(f.inst.autopilot.status.current, null);
  assert.equal((await apiPost(f, '/autopilot/accept', {})).status, 409);
});

test('the running card can be taken as it is, and autopilot goes on to the next one', async () => {
  const f = fixture(['[edit-first] [slow] [own-file] Enough already', '[own-file] Next card']);
  addProject(f);
  start(f);
  await running(f);
  await until(() => existsSync(join(f.repo, 'early.txt')), 10000, 'early work');
  assert.equal(await f.inst.autopilot.accept(), null);
  await until(settled(f, 2), 25000, 'both cards in Testing');
  f.inst.autopilot.pause();
  const [a, b] = chainTasks(f);
  assert.deepEqual([a.state, b.state], ['testing', 'testing']);
  assert.equal(a.tests_passed, null);
  assert.equal(sh(f.repo, 'show', `${a.branch}:early.txt`), 'edited before the pause');
  assert.equal(fakeCalls(f.log).length, 2, 'the card taken early is not run again');
});

test('a paused card can be skipped, and one of several waiting cards stopped on its own', async () => {
  // Both slow: a quick second card could finish before the pause that stops it.
  const f = fixture(['[edit-first] [slow] Set aside', '[slow] Other card']);
  start(f);
  await until(() => working(f) && existsSync(join(f.repo, 'early.txt')), 8000, 'AI edited the tree');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 8000, 'run stopped');
  const id = f.inst.autopilot.status.current!.taskId;
  assert.equal((await apiPost(f, '/autopilot/stop-task', {})).status, 400);
  const res = await apiPost(f, '/autopilot/skip', {});
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).skipped, 'card');
  const [t] = chainTasks(f);
  assert.equal(t.state, 'abandoned');
  assert.deepEqual(lanes(f.boardFile).Backlog, ['[edit-first] [slow] Set aside']);
  assert.equal(sh(f.repo, 'show', `${t.branch}:early.txt`), 'edited before the pause', 'its work so far is kept on its branch');
  assert.equal(f.inst.autopilot.status.current, null);
  assert.equal((await apiPost(f, '/autopilot/stop-task', { taskId: id })).status, 409, 'it no longer waits');

  // A second card, paused the same way, is stopped by its id: it goes to Blocked.
  f.inst.autopilot.start();
  await until(() => chainTasks(f).length === 2 && !!chainTasks(f)[1].session_id, 15000, 'second card running');
  f.inst.autopilot.pause();
  await until(() => !f.inst.autopilot.working, 8000, 'run stopped');
  const second = chainTasks(f)[1];
  assert.equal((await apiPost(f, '/autopilot/stop-task', { taskId: second.id })).status, 200);
  assert.deepEqual(lanes(f.boardFile).Blocked, ['[slow] Other card']);
  assert.equal(f.inst.autopilot.status.mode, 'paused');
});

test('a note left for a paused card is shown, can be taken back, and goes with the card when it continues', async () => {
  const f = fixture(['[slow] [own-file] Paused card']);
  await pauseMidTask(f);
  let res = await apiPost(f, '/autopilot/steer', { note: 'Use the new helper' });
  assert.deepEqual(await res.json(), { ok: true, queued: true });
  assert.equal(f.inst.autopilot.status.current?.note, 'Use the new helper');
  assert.equal((await apiPost(f, '/autopilot/steer/cancel', {})).status, 200);
  assert.equal(f.inst.autopilot.status.current?.note, undefined);
  assert.equal((await apiPost(f, '/autopilot/steer/cancel', {})).status, 409);
  res = await apiPost(f, '/autopilot/steer', { note: 'Keep the list sorted' });
  assert.equal(res.status, 200);
  f.inst.autopilot.start();
  await until(settled(f, 1), 25000, 'card finished');
  f.inst.autopilot.pause();
  const calls = fakeCalls(f.log);
  assert.equal(calls[1].resume, calls[0].session);
  assert.match(calls[1].prompt, /Keep the list sorted/);
  assert.doesNotMatch(calls[1].prompt, /Use the new helper/);
  assert.equal(chainTasks(f)[0].steer, null);
});

test('a note the card never got to before it was stopped goes with its next round', async () => {
  const f = fixture(['[slow] [own-file] Stopped card']);
  addProject(f);
  start(f);
  await running(f);
  // It arrives as the card is stopped: no run takes it.
  f.db.sql.prepare("UPDATE tasks SET steer = 'Mind the edge cases'").run();
  await f.inst.autopilot.stopNow();
  await until(() => lanes(f.boardFile).Blocked.length === 1, 8000, 'card blocked');
  assert.equal(chainTasks(f)[0].steer, 'Mind the edge cases');
  f.inst.store.move(f.boardFile, chainTasks(f)[0].card_id, 'This week');
  f.inst.autopilot.start();
  await until(settled(f, 1), 30000, 'second round finished');
  f.inst.autopilot.pause();
  const [first, second] = chainTasks(f);
  assert.deepEqual([first.steer, second.steer], [null, null]);
  assert.match(fakeCalls(f.log).at(-1)!.prompt, /the user sent this while you were working[\s\S]*Mind the edge cases/);
});

test('the check of a card\'s own work can be left out, and the card goes on to its tests', async () => {
  const f = fixture(['[slow] [own-file] Checked card']);
  selfChecking(f);
  start(f);
  assert.equal(f.inst.autopilot.skipCheck(), 'No card is running or waiting to continue.');
  await until(() => f.inst.autopilot.status.current?.phase === 'working', 15000, 'the AI working');
  assert.equal(f.inst.autopilot.skipCheck(), 'The card is not being checked right now.');
  await until(() => f.inst.autopilot.status.current?.phase === 'checking' && fakeCalls(f.log).length === 2, 20000, 'the check running');
  assert.equal((await apiPost(f, '/autopilot/skip-check', {})).status, 200);
  await until(settled(f, 1), 25000, 'card finished');
  f.inst.autopilot.pause();
  const [t] = chainTasks(f);
  assert.deepEqual([t.state, t.reviewed, t.attempts], ['testing', 1, 0]);
  assert.match(t.summary, /self-check left out by you/);
  assert.equal(fakeCalls(f.log).length, 2, 'no further check is run');
  assert.match(readFileSync(f.boardFile, 'utf8'), /self-check left out by you/);
});

test('the rest of a running card can go on on another model and effort, in the same chat', async () => {
  const f = fixture(['[slow] [own-file] Switched card']);
  addProject(f);
  start(f);
  await running(f);
  assert.equal((await apiPost(f, '/autopilot/pick', { model: 'opus', effort: 'nonsense' })).status, 409);
  assert.equal((await apiPost(f, '/autopilot/pick', { model: 'opus' })).status, 400);
  const res = await apiPost(f, '/autopilot/pick', { model: 'opus', effort: 'high' });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).current.pick, 'opus/high');
  await until(settled(f, 1), 25000, 'card finished');
  f.inst.autopilot.pause();
  const calls = fakeCalls(f.log);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, calls[0].session);
  assert.equal(calls[1].args[calls[1].args.indexOf('--model') + 1], 'opus');
  assert.match(calls[1].prompt, /continue on a different model or effort setting/);
  const [t] = chainTasks(f);
  assert.deepEqual([t.model, t.effort, t.attempts, t.state], ['opus', 'high', 0, 'testing']);
  assert.match(t.why, /→ opus\/high, picked by you/);
  assert.match(sh(f.repo, 'show', `${t.branch}:${calls[0].session.slice(0, 8)}.txt`), /Switched card/);
});

test('the status lists the cards that wait besides the one shown, with what each waits for', async () => {
  const f = fixture(['[slow] [own-file] Waiting card']);
  await pauseMidTask(f);
  const s = f.inst.autopilot.status;
  assert.equal(s.current?.title, '[slow] [own-file] Waiting card');
  assert.equal(s.current?.phase, 'working');
  assert.deepEqual(s.waiting, []);
  // Autopilot switched off instead of paused: no card is "current", and the one left unfinished is listed.
  f.db.setMeta('autopilotPaused', false);
  f.inst.close();
  const inst = createApp({ db: f.db });
  live.push({ inst });
  inst.boot();
  await until(() => inst.autopilot.status.waiting.length === 1, 5000, 'the unfinished card listed');
  const [w] = inst.autopilot.status.waiting;
  assert.deepEqual([w.title, w.why, w.checkOwed], ['[slow] [own-file] Waiting card', 'autopilot is off', false]);
  assert.deepEqual(await inst.autopilot.skip(w.taskId), { skipped: 'card' });
  assert.deepEqual(inst.autopilot.status.waiting, []);
  assert.deepEqual(lanes(f.boardFile).Backlog, ['[slow] [own-file] Waiting card']);
});

test('while the Icebox ideas run before a card, skip leaves them out and the card starts', async () => {
  const f = fixture(['[slow-ideas] [own-file] Card after the ideas']);
  addProject(f);
  start(f);
  await until(() => f.inst.autopilot.status.current?.phase === 'ideas' && ideaCalls(f.log).length === 1, 15000, 'the ideas run');
  assert.equal(f.inst.autopilot.skipCurrent(), false, 'there is no card to set aside yet');
  const res = await apiPost(f, '/autopilot/skip', {});
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).skipped, 'ideas');
  await until(settled(f, 1), 25000, 'card finished');
  f.inst.autopilot.pause();
  assert.equal(ideaCalls(f.log).length, 1, 'the ideas are not tried again for this card');
  assert.deepEqual(lanes(f.boardFile).Icebox, []);
  assert.deepEqual(lanes(f.boardFile).Backlog, []);
  assert.equal(chainTasks(f)[0].state, 'testing');
});

// Simple mode: no autopilot, only the cards you run yourself.
const simple = (f: ReturnType<typeof fixture>) => f.db.saveSettings({ ...f.db.getSettings(), simpleMode: true });
const runCard = (f: ReturnType<typeof fixture>, p: Project, title: string, prompt: string, lane = 'This week', index = 0) =>
  apiPost(f, `/projects/${p.id}/board/cards/run`, { card: { lane, index, title }, prompt, dial: 0.5 });

test('simple mode: autopilot stays off at boot, refuses to start, and turning it on lets the running card finish', async () => {
  const f = fixture(['[slow] First card', 'Second card']);
  addProject(f, { ideas: false });
  f.inst.boot();
  f.inst.autopilot.start();
  await until(() => lanes(f.boardFile).Doing.length === 1, 10000, 'autopilot working on the card');
  const res = await f.inst.app.request('/api/settings', { method: 'PUT', body: JSON.stringify({ simpleMode: true }), headers: { 'content-type': 'application/json' } }, local);
  assert.equal(res.status, 200);
  assert.equal(f.inst.autopilot.status.enabled, false);
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'the running card finished');
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(lanes(f.boardFile)['This week'], ['Second card'], 'nothing new started');
  const start = await apiPost(f, '/autopilot', { action: 'start' });
  assert.equal(start.status, 409);
  assert.match(((await start.json()) as any).error, /simple mode/);
  f.inst.autopilot.start();
  assert.equal(f.inst.autopilot.status.enabled, false);
  // Autopilot was on when the server stopped: in simple mode it stays off after a restart.
  f.db.setMeta('autopilotEnabled', true);
  const again = createApp({ db: f.db });
  live.push({ inst: again });
  assert.equal(again.autopilot.status.enabled, false);
});

test('simple mode: a card you run yourself sends your prompt and lands in Testing on a branch of its own', async () => {
  const f = fixture(['Card title']);
  const p = addProject(f, { enabled: false });
  simple(f);
  f.db.saveSettings({ ...f.db.getSettings(), selfCheck: true });
  f.inst.boot();
  const res = await runCard(f, p, 'Card title', 'My own words for this card');
  assert.equal(res.status, 200, await res.clone().text());
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'card in Testing');
  await until(() => f.inst.autopilot.idle, 5000, 'run finished');
  const calls = fakeCalls(f.log);
  assert.ok(calls.some((c) => c.prompt.includes('My own words for this card')), 'your prompt is what the AI gets');
  const check = calls.find((c) => c.prompt.startsWith('Before Clauto takes your work'));
  assert.ok(check, 'the card was checked');
  assert.match(check.prompt, /My own words for this card/, 'the check holds the work to your prompt');
  const task = f.db.sql.prepare("SELECT branch, pick_src, state FROM tasks").get() as any;
  assert.match(task.branch, /^clauto\//);
  assert.equal(task.pick_src, 'pin');
  assert.equal(task.state, 'testing');
  assert.ok(sh(f.repo, 'branch', '--list', task.branch));
  assert.equal(f.inst.autopilot.status.enabled, false);
  const review = await apiGet(f, `/projects/${p.id}/changes`);
  assert.ok(JSON.stringify(review).includes(task.branch), 'the branch waits in Review & push');
});

test('simple mode: running a card is refused while a merge holds the project, and the card stays put', async () => {
  const f = fixture(['Held card']);
  const p = addProject(f);
  simple(f);
  f.inst.boot();
  f.inst.autopilot.hold(p.id);
  const res = await runCard(f, p, 'Held card', 'Do it');
  assert.equal(res.status, 409);
  assert.match(((await res.json()) as any).error, /merge or a follow-up/);
  f.inst.autopilot.release(p.id);
  assert.deepEqual(lanes(f.boardFile)['This week'], ['Held card']);
  assert.equal(fakeCalls(f.log).length, 0);
  const empty = await runCard(f, p, 'Held card', '   ');
  assert.equal(empty.status, 400);
});

test('simple mode: a card you paused continues when you ask', async () => {
  const f = fixture(['Pausable']);
  const p = addProject(f);
  simple(f);
  f.inst.boot();
  assert.equal((await runCard(f, p, 'Pausable', '[slow] Take your time')).status, 200);
  await until(() => f.inst.autopilot.status.current?.manual === true && f.inst.autopilot.tasks.runningRun(f.inst.autopilot.status.current.taskId) !== null, 10000, 'manual card running');
  assert.equal(f.inst.autopilot.status.mode, 'working');
  f.inst.autopilot.pause();
  await until(() => f.inst.autopilot.idle && !!f.inst.autopilot.tasks.pending(), 10000, 'card waits');
  const task = f.inst.autopilot.tasks.pending()!;
  const res = await apiPost(f, '/autopilot/continue', { taskId: task.id });
  assert.equal(res.status, 200, await res.clone().text());
  await until(() => lanes(f.boardFile).Testing.length === 1, 15000, 'continued card in Testing');
});
