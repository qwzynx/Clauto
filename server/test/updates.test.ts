import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkForUpdates, updateCommand, UPDATE_REPOSITORY, UpdateConflict, Updates, type UpdateCheck, type UpdateDriver } from '../src/updates.ts';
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
  // Redirect the fixed GitHub URL only inside this disposable checkout, keeping tests offline.
  git(local, 'config', `url.${remote.replaceAll('\\', '/')}.insteadOf`, UPDATE_REPOSITORY);
  return { root, remote, local };
}
function publish(remote: string) {
  writeFileSync(join(remote, 'app.txt'), 'new');
  git(remote, 'add', '.');
  git(remote, 'commit', '-m', 'new');
}
const available: UpdateCheck = { currentCommit: 'old', latestCommit: 'new', commitsBehind: 1, needsBuild: false };
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = () => new Promise((r) => setImmediate(r));
async function waitForFinish(updates: Updates) {
  const end = Date.now() + 20_000;
  while (updates.status.state === 'updating' && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.notEqual(updates.status.state, 'updating', 'update must finish');
  assert.equal(updates.status.error, null);
}

function buildableCheckout() {
  const f = checkout();
  writeFileSync(join(f.remote, 'package.json'), JSON.stringify({ name: 'clauto-update-test', private: true, scripts: { build: 'node build.mjs' } }));
  writeFileSync(join(f.remote, '.gitignore'), 'node_modules/\npackage-lock.json\nweb/dist/\n');
  writeFileSync(join(f.remote, 'build.mjs'), "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'; mkdirSync('web/dist', { recursive: true }); writeFileSync('web/dist/index.html', readFileSync('app.txt', 'utf8'));");
  publish(f.remote);
  return f;
}

test('checks official main by commit without changing local files or HEAD', async () => {
  const f = checkout();
  const initial = git(f.local, 'rev-parse', 'HEAD');
  assert.equal((await checkForUpdates(f.local)).commitsBehind, 0);
  publish(f.remote);
  const result = await checkForUpdates(f.local);
  assert.equal(result.commitsBehind, 1);
  assert.equal(result.currentCommit, initial);
  assert.equal(result.latestCommit, git(f.remote, 'rev-parse', 'HEAD'));
  assert.equal(result.needsBuild, true, 'a checkout without a build must be rebuilt');
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), initial);
  assert.equal(git(f.local, 'status', '--porcelain'), '');
});

test('checks remain advisory with local changes and commits; installation preserves conflicting work', async () => {
  const f = checkout();
  publish(f.remote);
  writeFileSync(join(f.local, 'app.txt'), 'my changes');
  assert.equal((await checkForUpdates(f.local)).commitsBehind, 1);
  await assert.rejects(update(4798, { root: f.local, restart: false }), /local changes|overwritten/);
  assert.equal(readFileSync(join(f.local, 'app.txt'), 'utf8'), 'my changes');
  git(f.local, 'add', '.');
  git(f.local, 'commit', '-m', 'local work');
  const localHead = git(f.local, 'rev-parse', 'HEAD');
  const result = await checkForUpdates(f.local);
  assert.equal(result.commitsBehind, 1);
  await assert.rejects(update(4798, { root: f.local, restart: false }), /outside GitHub main/);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), localHead);
});

test('checks work without an upstream or origin and on a detached checkout', async () => {
  const f = checkout();
  git(f.local, 'branch', '--unset-upstream');
  assert.equal((await checkForUpdates(f.local)).latestCommit, git(f.remote, 'rev-parse', 'main'));
  git(f.local, 'remote', 'remove', 'origin');
  assert.equal((await checkForUpdates(f.local)).commitsBehind, 0);
  git(f.local, 'checkout', '--detach');
  publish(f.remote);
  assert.equal((await checkForUpdates(f.local)).commitsBehind, 1);
  assert.throws(() => git(f.local, 'symbolic-ref', '--quiet', '--short', 'HEAD'));
});

test('a failed official-main fetch does not fall back to a configured remote or cached main', async () => {
  const f = checkout();
  await checkForUpdates(f.local);
  git(f.local, 'config', '--unset-all', `url.${f.remote.replaceAll('\\', '/')}.insteadOf`);
  git(f.local, 'config', `url.${join(f.root, 'missing-remote').replaceAll('\\', '/')}.insteadOf`, UPDATE_REPOSITORY);
  await assert.rejects(checkForUpdates(f.local), /repository|access rights/);
  await assert.rejects(update(4798, { root: f.local, restart: false }), /repository|access rights/);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), git(f.remote, 'rev-parse', 'main'));
});

test('the checker requires a Git checkout', async () => {
  await assert.rejects(checkForUpdates(mkdtempSync(join(tmpdir(), 'clauto-not-git-'))), /Git checkout/);
});

test('checker and installer ignore a fork origin and a different upstream branch', async () => {
  const f = buildableCheckout();
  const fork = join(f.root, 'fork');
  git(f.root, 'clone', f.remote, fork);
  config(fork);
  git(fork, 'checkout', '-b', 'preview');
  writeFileSync(join(fork, 'app.txt'), 'preview code');
  git(fork, 'add', '.');
  git(fork, 'commit', '-m', 'preview');
  git(fork, 'checkout', 'main');
  writeFileSync(join(fork, 'app.txt'), 'fork code');
  git(fork, 'add', '.');
  git(fork, 'commit', '-m', 'fork main');
  git(f.local, 'remote', 'set-url', 'origin', fork);
  git(f.local, 'fetch', 'origin');
  git(f.local, 'branch', '--set-upstream-to=origin/preview', 'main');
  const fetchHead = readFileSync(join(f.local, '.git/FETCH_HEAD'), 'utf8');
  const original = git(f.local, 'rev-parse', 'HEAD');
  const official = git(f.remote, 'rev-parse', 'main');
  const result = await checkForUpdates(f.local);
  assert.equal(result.latestCommit, official);
  assert.equal(result.commitsBehind, 1);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), original);
  assert.equal(await update(4798, { root: f.local, restart: false }), true);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), official);
  assert.equal(readFileSync(join(f.local, 'web/dist/index.html'), 'utf8'), 'new');
  assert.equal(git(f.local, 'config', '--get', 'remote.origin.url'), fork);
  assert.equal(git(f.local, 'config', '--get', 'branch.main.merge'), 'refs/heads/preview');
  assert.equal(readFileSync(join(f.local, '.git/FETCH_HEAD'), 'utf8'), fetchHead, 'update fetches must not change the default pull target');
});

test('changes on other GitHub branches and a stale local build do not advertise a new main update', async () => {
  const f = checkout();
  git(f.remote, 'checkout', '-b', 'preview');
  publish(f.remote);
  git(f.local, 'config', 'branch.main.merge', 'refs/heads/preview');
  const updates = new Updates({ check: () => checkForUpdates(f.local), install: async () => false, restart: () => {} }, () => {});
  const status = await updates.check();
  assert.equal(status.latestCommit, git(f.remote, 'rev-parse', 'main'));
  assert.equal(status.commitsBehind, 0);
  assert.equal(status.state, 'current');
  assert.equal(status.canUpdate, false);
  assert.throws(() => git(f.local, 'rev-parse', '--verify', 'refs/remotes/origin/preview'), 'the check fetches only main');
});

test('updates never build a feature branch or local commits outside official main', async () => {
  const f = buildableCheckout();
  git(f.local, 'checkout', '-b', 'feature');
  const original = git(f.local, 'rev-parse', 'HEAD');
  assert.equal((await checkForUpdates(f.local)).latestCommit, git(f.remote, 'rev-parse', 'main'));
  await assert.rejects(update(4798, { root: f.local, restart: false }), /only on main/);
  assert.equal(git(f.local, 'symbolic-ref', '--quiet', '--short', 'HEAD'), 'feature');
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), original);
  git(f.local, 'checkout', 'main');
  git(f.local, 'pull', '--ff-only');
  writeFileSync(join(f.local, 'local.txt'), 'preserve this commit');
  git(f.local, 'add', '.');
  git(f.local, 'commit', '-m', 'local only');
  const localHead = git(f.local, 'rev-parse', 'HEAD');
  await assert.rejects(update(4798, { root: f.local, restart: false }), /outside GitHub main/);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), localHead);
  assert.equal(readFileSync(join(f.local, 'local.txt'), 'utf8'), 'preserve this commit');
});

test('command failure and timeout reject instead of hanging the update', async () => {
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
  await updates.check();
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

test('running work blocks the update pipeline', async () => {
  const updates = new Updates({ check: async () => available, install: async () => assert.fail('must not install'), restart: () => {} }, () => {}, () => false);
  await assert.rejects(updates.start(), UpdateConflict);
});

test('an explicit update runs the pipeline even after a current check, without restarting an unchanged app', async () => {
  let installs = 0;
  const updates = new Updates({
    check: async () => ({ ...available, commitsBehind: 0 }),
    install: async () => { installs++; return false; },
    restart: () => assert.fail('a current build must stay running'),
  }, () => {});
  await updates.check();
  assert.equal(updates.status.state, 'current');
  await updates.start();
  await settle();
  assert.equal(installs, 1);
  assert.equal(updates.status.state, 'current');
  assert.equal(updates.busy, false);
  assert.equal(updates.pendingInstall, false);
});

test('an update waits for an in-flight startup check so it cannot overwrite installation progress', async () => {
  const check = deferred<UpdateCheck>();
  const build = deferred<void>();
  const updates = new Updates({ check: () => check.promise, install: () => build.promise, restart: () => {} }, () => {});
  void updates.check();
  const start = updates.start();
  await assert.rejects(updates.start(), UpdateConflict);
  check.resolve(available);
  await start;
  assert.equal(updates.status.state, 'updating');
  build.resolve();
  await settle();
  assert.equal(updates.status.state, 'restarting');
});

test('a failed background check does not block the terminal pipeline; failed builds are retryable', async () => {
  let checksFail = true;
  let buildsFail = true;
  let restarts = 0;
  const updates = new Updates({
    check: async () => { if (checksFail) throw new Error('offline'); return available; },
    install: async () => { if (buildsFail) throw new Error('build failed'); },
    restart: () => { restarts++; },
  }, () => {});
  assert.equal((await updates.check()).error, 'offline');
  await updates.start();
  await settle();
  assert.equal(updates.status.error, 'build failed');
  assert.equal(updates.busy, false);
  assert.equal(restarts, 0);
  buildsFail = false;
  checksFail = false;
  await updates.start();
  await settle();
  assert.equal(restarts, 1);
});

test('a failed build can be retried even after Git has already pulled the latest commit', async () => {
  let pulled = false;
  let attempts = 0;
  let restarted = false;
  const updates = new Updates({
    check: async () => ({ ...available, currentCommit: pulled ? 'new' : 'old', commitsBehind: pulled ? 0 : 1 }),
    install: async () => { pulled = true; if (++attempts === 1) throw new Error('build failed'); },
    restart: () => { restarted = true; },
  }, () => {});
  await updates.start();
  await settle();
  assert.equal(updates.status.state, 'error');
  assert.equal(updates.status.canUpdate, true);
  const checked = await updates.check();
  assert.equal(checked.commitsBehind, 0);
  assert.equal(checked.canUpdate, true);
  await updates.start();
  await settle();
  assert.equal(attempts, 2);
  assert.equal(restarted, true);
});

test('the real installer fast-forwards to main and builds an isolated app, marks its commit, and reports progress', async () => {
  const f = buildableCheckout();
  const progress: string[] = [];
  assert.equal(await update(4798, { root: f.local, restart: false, progress: (message) => progress.push(message) }), true);
  const builtAt = git(f.local, 'rev-parse', 'HEAD');
  assert.equal(builtAt, git(f.remote, 'rev-parse', 'HEAD'));
  assert.equal(readFileSync(join(f.local, 'web/dist/index.html'), 'utf8'), 'new');
  assert.equal(readFileSync(join(f.local, 'web/dist/.built-commit'), 'utf8'), builtAt);
  assert.equal(git(f.local, 'status', '--porcelain'), '');
  assert.ok(progress.includes('Installing dependencies…') && progress.includes('Building the updated app…'));

  writeFileSync(join(f.remote, 'build.mjs'), "throw new Error('broken build');");
  git(f.remote, 'add', '.');
  git(f.remote, 'commit', '-m', 'broken build');
  await assert.rejects(update(4798, { root: f.local, restart: false }), /broken build/);
  assert.equal(readFileSync(join(f.local, 'web/dist/.built-commit'), 'utf8'), builtAt, 'a failed build cannot be marked installed');
});

test('sidebar and terminal agree about stale builds, including a missing build at the latest Git commit', async () => {
  const f = buildableCheckout();
  git(f.local, 'pull', '--ff-only'); // Code was updated outside the updater, but the UI was never built.
  writeFileSync(join(f.local, 'notes.txt'), 'keep my unrelated local work');
  let restarts = 0;
  const driver: UpdateDriver = {
    check: () => checkForUpdates(f.local),
    install: (progress, retry) => update(4798, { root: f.local, restart: false, force: retry, progress }),
    restart: () => { restarts++; },
  };
  const updates = new Updates(driver, () => {});
  const status = await updates.check();
  assert.equal(status.currentCommit, status.latestCommit);
  assert.equal(status.commitsBehind, 0);
  assert.equal(status.canUpdate, false, 'a missing build is not new code on GitHub main');
  await updates.start();
  await waitForFinish(updates);
  assert.equal(restarts, 1);
  assert.equal(readFileSync(join(f.local, 'web/dist/index.html'), 'utf8'), 'new');
  assert.equal(readFileSync(join(f.local, 'notes.txt'), 'utf8'), 'keep my unrelated local work');
  assert.equal((await checkForUpdates(f.local)).needsBuild, false);

  const current = new Updates(driver, () => {});
  await current.check();
  await current.start(); // Same as running `clauto update` again.
  await waitForFinish(current);
  assert.equal(current.status.state, 'current');
  assert.equal(restarts, 1, 'a no-op update must not restart');
  assert.equal(await update(4798, { root: f.local, restart: false }), false);

  for (const file of ['.built-commit', 'index.html']) {
    unlinkSync(join(f.local, 'web/dist', file));
    const missing = new Updates(driver, () => {});
    assert.equal((await missing.check()).canUpdate, false);
    await missing.start();
    await waitForFinish(missing);
    assert.equal((await checkForUpdates(f.local)).needsBuild, false);
  }
  assert.equal(restarts, 3);
});

test('GitHub main is compared with the installed build even when the checkout was already advanced', async () => {
  const f = buildableCheckout();
  await update(4798, { root: f.local, restart: false });
  const installed = git(f.local, 'rev-parse', 'HEAD');
  writeFileSync(join(f.remote, 'app.txt'), 'newer main');
  git(f.remote, 'add', '.');
  git(f.remote, 'commit', '-m', 'newer main');
  git(f.local, 'pull', '--ff-only');
  const result = await checkForUpdates(f.local);
  assert.equal(result.currentCommit, installed);
  assert.equal(result.latestCommit, git(f.remote, 'rev-parse', 'main'));
  assert.equal(result.commitsBehind, 1);
  const updates = new Updates({
    check: () => checkForUpdates(f.local),
    install: (progress, retry) => update(4798, { root: f.local, restart: false, force: retry, progress }),
    restart: () => {},
  }, () => {});
  assert.equal((await updates.check()).canUpdate, true);
  await updates.start();
  await waitForFinish(updates);
  assert.equal(readFileSync(join(f.local, 'web/dist/index.html'), 'utf8'), 'newer main');
  assert.equal((await checkForUpdates(f.local)).commitsBehind, 0);
});

test('a failed restart can retry the installed build instead of stopping at already up to date', async () => {
  const retries: boolean[] = [];
  let restarts = 0;
  const updates = new Updates({
    check: async () => ({ ...available, commitsBehind: 0 }),
    install: async (_progress, retry) => { retries.push(retry); return true; },
    restart: () => { if (++restarts === 1) throw new Error('restart failed'); },
  }, () => {});
  await updates.start();
  await settle();
  assert.equal(updates.pendingInstall, true);
  await updates.start();
  await settle();
  assert.deepEqual(retries, [false, true]);
  assert.equal(updates.status.state, 'restarting');
});
