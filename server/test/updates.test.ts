import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkForUpdates, updateCommand, UpdateConflict, Updates, type UpdateCheck, type UpdateDriver } from '../src/updates.ts';
import { update } from '../src/launcher.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const config = (cwd: string) => {
  git(cwd, 'config', 'user.name', 'Clauto Test');
  git(cwd, 'config', 'user.email', 'test@example.com');
};
function checkout() {
  const root = mkdtempSync(join(tmpdir(), 'clauto-update-'));
  const remote = join(root, 'remote');
  const local = join(root, 'local');
  git(root, 'init', '--initial-branch=main', remote);
  config(remote);
  writeFileSync(join(remote, 'app.txt'), 'first');
  git(remote, 'add', '.');
  git(remote, 'commit', '-m', 'first');
  git(root, 'clone', remote, local);
  config(local);
  return { root, remote, local };
}
function publish(remote: string, text = 'new') {
  writeFileSync(join(remote, 'app.txt'), text);
  git(remote, 'add', '.');
  git(remote, 'commit', '-m', text);
}
function buildableCheckout() {
  const f = checkout();
  writeFileSync(join(f.remote, 'package.json'), JSON.stringify({ name: 'clauto-update-test', private: true, scripts: { build: 'node build.mjs' } }));
  writeFileSync(join(f.remote, '.gitignore'), 'node_modules/\npackage-lock.json\nweb/dist/\n');
  writeFileSync(join(f.remote, 'build.mjs'), "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'; mkdirSync('web/dist', { recursive: true }); writeFileSync('web/dist/index.html', readFileSync('app.txt', 'utf8'));");
  publish(f.remote);
  return f;
}
const inApp = (root: string, progress: (message: string) => void = () => {}) => ({ root, progress, stopWidget: () => {} });
const available: UpdateCheck = { currentCommit: 'old', latestCommit: 'new', commitsBehind: 1, needsBuild: false };
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = () => new Promise((r) => setImmediate(r));

test('checks the configured upstream by commit without changing local files or HEAD', async () => {
  const f = checkout();
  const initial = git(f.local, 'rev-parse', 'HEAD');
  assert.equal((await checkForUpdates(f.local)).commitsBehind, 0);
  publish(f.remote);
  const result = await checkForUpdates(f.local);
  assert.equal(result.commitsBehind, 1);
  assert.equal(result.currentCommit, initial);
  assert.equal(result.latestCommit, git(f.remote, 'rev-parse', 'HEAD'));
  assert.equal(result.needsBuild, true, 'this checkout was never built');
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), initial);
  assert.equal(git(f.local, 'status', '--porcelain'), '');
});

test('local changes still show an update; git pull refuses to overwrite them and nothing is discarded', async () => {
  const f = checkout();
  publish(f.remote);
  writeFileSync(join(f.local, 'app.txt'), 'my changes');
  assert.equal((await checkForUpdates(f.local)).commitsBehind, 1);
  await assert.rejects(update(4798, inApp(f.local)), /overwritten|local changes/);
  assert.equal(readFileSync(join(f.local, 'app.txt'), 'utf8'), 'my changes');
});

test('missing upstream and unreachable remote produce actionable errors', async () => {
  const f = checkout();
  git(f.local, 'branch', '--unset-upstream');
  await assert.rejects(checkForUpdates(f.local), /configured upstream/);
  git(f.local, 'branch', '--set-upstream-to=origin/main');
  git(f.local, 'remote', 'set-url', 'origin', join(f.root, 'missing-remote'));
  await assert.rejects(checkForUpdates(f.local), /repository|access rights/);
});

test('command failure and timeout reject instead of hanging the check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clauto-command-'));
  await assert.rejects(updateCommand(root, process.execPath, ['-e', 'process.stderr.write("build failed");process.exit(1)']), /build failed/);
  await assert.rejects(updateCommand(root, process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 100), /timed out/);
});

test('simultaneous startup checks share one request and opening the UI reuses the result', async () => {
  const check = deferred<UpdateCheck>();
  let checks = 0;
  const driver: UpdateDriver = { check: () => { checks++; return check.promise; }, install: async () => {}, restart: () => {} };
  const updates = new Updates(driver, () => {});
  const first = updates.check();
  assert.equal(updates.status.state, 'checking');
  assert.equal(updates.check(false), first);
  assert.equal(checks, 1);
  check.resolve(available);
  const status = await first;
  assert.equal(status.state, 'available');
  assert.equal(status.canUpdate, true);
  await updates.check(false);
  assert.equal(checks, 1);
  await updates.check();
  assert.equal(checks, 2, 'manual checks are always fresh');
});

test('an install streams progress, prevents duplicate installs, and restarts only after the build', async () => {
  const build = deferred<void>();
  let installs = 0;
  let restarts = 0;
  const seen: string[] = [];
  const updates = new Updates({
    check: async () => available,
    install: async (progress) => { installs++; progress('Building…'); await build.promise; },
    restart: () => { restarts++; },
  }, () => seen.push(updates.status.state));
  const start = updates.start();
  await assert.rejects(updates.start(), UpdateConflict);
  await start;
  assert.equal(updates.status.message, 'Building…');
  assert.equal(updates.busy, true);
  assert.equal(restarts, 0);
  await assert.rejects(updates.start(), UpdateConflict);
  assert.equal((await updates.check()).state, 'updating');
  assert.equal(installs, 1);
  build.resolve();
  await settle();
  assert.equal(restarts, 1);
  assert.equal(updates.status.state, 'restarting');
  assert.ok(seen.includes('checking') && seen.includes('updating') && seen.includes('restarting'));
});

test('no update and running work never invoke the installer', async () => {
  for (const [result, ready] of [[{ ...available, commitsBehind: 0 }, true], [available, false]] as const) {
    let installs = 0;
    const updates = new Updates({ check: async () => result, install: async () => { installs++; }, restart: () => {} }, () => {}, () => ready);
    if (result.commitsBehind === 0) assert.equal((await updates.start()).state, 'current');
    else await assert.rejects(updates.start(), UpdateConflict);
    assert.equal(installs, 0);
  }
});

test('failed checks or builds report errors and never restart; a retry can recover', async () => {
  let checksFail = true;
  let buildsFail = true;
  let restarts = 0;
  const updates = new Updates({
    check: async () => { if (checksFail) throw new Error('offline'); return available; },
    install: async () => { if (buildsFail) throw new Error('build failed'); },
    restart: () => { restarts++; },
  }, () => {});
  assert.equal((await updates.check()).error, 'offline');
  await assert.rejects(updates.start(), /offline/);
  checksFail = false;
  await updates.start();
  await settle();
  assert.equal(updates.status.error, 'build failed');
  assert.equal(updates.busy, false);
  assert.equal(restarts, 0);
  buildsFail = false;
  await updates.start();
  await settle();
  assert.equal(restarts, 1);
});

test('a failed build or restart can be retried even after Git has already pulled the latest commit', async () => {
  let pulled = false;
  let attempts = 0;
  let restarts = 0;
  const updates = new Updates({
    check: async () => ({ ...available, currentCommit: pulled ? 'new' : 'old', commitsBehind: pulled ? 0 : 1 }),
    install: async () => { pulled = true; if (++attempts === 1) throw new Error('build failed'); },
    restart: () => { if (++restarts === 1) throw new Error('restart failed'); },
  }, () => {});
  await updates.start();
  await settle();
  assert.equal(updates.status.error, 'build failed');
  assert.equal(updates.status.canUpdate, true);
  const checked = await updates.check();
  assert.equal(checked.commitsBehind, 0);
  assert.equal(checked.canUpdate, true);
  await updates.start();
  await settle();
  assert.equal(updates.status.error, 'restart failed');
  assert.equal(updates.pendingInstall, true);
  await updates.start();
  await settle();
  assert.equal(attempts, 3);
  assert.equal(restarts, 2);
  assert.equal(updates.status.state, 'restarting');
});

test('the in-app update runs the clauto update steps: pull, install, build and mark the commit', async () => {
  const f = buildableCheckout();
  const progress: string[] = [];
  await update(4798, inApp(f.local, (message) => progress.push(message)));
  const builtAt = git(f.local, 'rev-parse', 'HEAD');
  assert.equal(builtAt, git(f.remote, 'rev-parse', 'HEAD'));
  assert.equal(readFileSync(join(f.local, 'web/dist/index.html'), 'utf8'), 'new');
  assert.equal(readFileSync(join(f.local, 'web/dist/.built-commit'), 'utf8'), builtAt);
  assert.equal(git(f.local, 'status', '--porcelain'), '');
  assert.deepEqual(progress, ['Downloading the update…', 'Installing dependencies…', 'Building the updated app…']);

  // Already pulled and built: like `clauto update`, it stops after the pull.
  progress.length = 0;
  await update(4798, inApp(f.local, (message) => progress.push(message)));
  assert.deepEqual(progress, ['Downloading the update…']);

  writeFileSync(join(f.remote, 'build.mjs'), "throw new Error('broken build');");
  git(f.remote, 'add', '.');
  git(f.remote, 'commit', '-m', 'broken build');
  await assert.rejects(update(4798, inApp(f.local)), /broken build/);
  assert.equal(readFileSync(join(f.local, 'web/dist/.built-commit'), 'utf8'), builtAt, 'a failed build cannot be marked installed');
});

test('a stale build shows an update even with nothing to pull, matching what clauto update would do', async () => {
  const f = buildableCheckout();
  const updates = new Updates({ check: () => checkForUpdates(f.local), install: (progress) => update(4798, inApp(f.local, progress)), restart: () => {} }, () => {});
  git(f.local, 'pull', '--ff-only'); // the code is current, but the app was never built from it
  let status = await updates.check();
  assert.equal(status.commitsBehind, 0);
  assert.equal(status.canUpdate, true);
  assert.match(status.message, /rebuild/);
  await updates.start();
  for (let i = 0; i < 1000 && updates.status.state === 'updating'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(updates.status.state, 'restarting');
  assert.equal(readFileSync(join(f.local, 'web/dist/index.html'), 'utf8'), 'new');

  // A local commit (made in this checkout, or pushed from it) leaves the build behind HEAD again.
  writeFileSync(join(f.local, 'app.txt'), 'local commit');
  git(f.local, 'commit', '-am', 'local commit');
  const fresh = new Updates({ check: () => checkForUpdates(f.local), install: async () => {}, restart: () => {} }, () => {});
  status = await fresh.check();
  assert.equal(status.canUpdate, true);
  await update(4798, inApp(f.local));
  assert.equal((await fresh.check()).canUpdate, false, 'once built, both agree there is nothing to do');
});
