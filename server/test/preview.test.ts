import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Db, DEFAULT_PROJECT } from '../src/db.ts';
import { Hub } from '../src/hub.ts';
import { Previewer, findUrl, stripAnsi, runMode } from '../src/autopilot/preview.ts';
import type { Preview, PushEvent } from '../../shared/types.ts';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test('desktop detection respects explicit web and desktop settings and addresses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-run-mode-'));
  const p = { runMode: 'auto' as const, runUrl: '' };
  assert.equal(runMode(p, dir), 'web');
  assert.equal(runMode({ ...p, runMode: 'desktop' }, dir), 'desktop');
  mkdirSync(join(dir, 'src-tauri'));
  writeFileSync(join(dir, 'src-tauri', 'tauri.conf.json'), '{}');
  assert.equal(runMode(p, dir), 'desktop');
  assert.equal(runMode({ ...p, runMode: 'web' }, dir), 'web');
  assert.equal(runMode({ ...p, runUrl: 'http://localhost:1420' }, dir), 'web');
  assert.equal(runMode({ ...p, runMode: 'desktop', runUrl: 'http://localhost:1420' }, dir), 'desktop');
  const electron = mkdtempSync(join(tmpdir(), 'clauto-electron-'));
  writeFileSync(join(electron, 'package.json'), JSON.stringify({ devDependencies: { electron: '*' } }));
  assert.equal(runMode(p, electron), 'desktop');
  const nested = mkdtempSync(join(tmpdir(), 'clauto-nested-'));
  mkdirSync(join(nested, 'desktop app'));
  writeFileSync(join(nested, 'desktop app', 'package.json'), JSON.stringify({ devDependencies: { '@tauri-apps/cli': '*' } }));
  assert.equal(runMode({ ...p, runCommands: ['cd app && npm run tauri dev'] }, nested), 'desktop');
  assert.equal(runMode({ ...p, runCommands: ['cd /d "desktop app" && npm run dev'] }, nested), 'desktop');
  assert.equal(runMode({ ...p, runCommands: ["cd 'desktop app' && npm run dev"] }, nested), 'desktop');
  assert.equal(runMode({ ...p, runCommands: ['cd missing && npm run dev'] }, nested), 'web');
  assert.equal(runMode({ ...p, runMode: 'web', runCommands: ['cd app && npm run tauri dev'] }, nested), 'web');
});

test('desktop runs stay running without exposing the internal frontend URL', async () => {
  const base = mkdtempSync(join(tmpdir(), 'clauto-desktop-'));
  const repo = join(base, 'repo');
  mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  sh(repo, 'config', 'user.email', 't@t');
  sh(repo, 'config', 'user.name', 't');
  mkdirSync(join(repo, 'app'));
  writeFileSync(join(repo, 'app', 'package.json'), JSON.stringify({ devDependencies: { '@tauri-apps/cli': '*' } }));
  writeFileSync(join(repo, 'app.cjs'), `require('fs').writeFileSync('started', 'yes'); console.log('http://localhost:1420'); setInterval(() => {}, 1000);`);
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-qm', 'init');
  const db = new Db(join(base, 'c.db'));
  const p = db.createProject({ ...DEFAULT_PROJECT, name: 'Desktop', dir: repo, runCommands: ['cd app && node ../app.cjs'] });
  const previews = new Previewer(db, new Hub(), join(base, 'previews'));
  try {
    const preview = await previews.start(p, { branch: 'main' });
    const deadline = Date.now() + 20_000;
    while (!existsSync(join(preview.dir, 'app', 'started')) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    assert.ok(existsSync(join(preview.dir, 'app', 'started')), preview.error ?? 'desktop command never started');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(preview.mode, 'desktop');
    assert.equal(preview.state, 'running');
    assert.equal(preview.url, null);
    assert.equal(previews.stop(p.id), true);
    assert.deepEqual(previews.list(), []);
  } finally {
    previews.stopAll();
  }
});

test('the address a dev server prints is found, local ones first', () => {
  const vite = stripAnsi('\x1b[32m  VITE v7.0.0\x1b[39m  ready\n  ➜  Local:   \x1b[36mhttp://localhost:\x1b[1m5174\x1b[22m/\x1b[39m\n  ➜  Network: http://192.168.1.4:5174/\n');
  assert.equal(findUrl(vite), 'http://localhost:5174/');
  assert.equal(findUrl('Network: http://192.168.1.4:3000\nLocal: http://127.0.0.1:3000.'), 'http://127.0.0.1:3000');
  assert.equal(findUrl('listening on http://0.0.0.0:8080'), 'http://localhost:8080');
  assert.equal(findUrl('see https://vitejs.dev/config for help'), null);
  assert.equal(findUrl('nothing here'), null);
});

test('trying a card runs its branch in a checkout of its own and stops it again', async () => {
  const base = mkdtempSync(join(tmpdir(), 'clauto-preview-'));
  const repo = join(base, 'repo');
  mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  sh(repo, 'config', 'user.email', 't@t');
  sh(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'app.txt'), 'old\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-qm', 'init');
  sh(repo, 'checkout', '-qb', 'clauto/new-look');
  writeFileSync(join(repo, 'app.txt'), 'new\n');
  sh(repo, 'commit', '-qam', 'New look');
  sh(repo, 'checkout', '-q', 'main');

  const db = new Db(join(base, 'c.db'));
  const p = db.createProject({
    ...DEFAULT_PROJECT,
    name: 'App',
    dir: repo,
    runCommands: [`node -e "console.log(require('fs').readFileSync('app.txt','utf8').trim() + ' at http://localhost:4567/'); setInterval(() => {}, 1000)"`],
  });
  db.sql
    .prepare(`INSERT INTO tasks (project_id, card_id, title, round, state, branch, created_at, updated_at) VALUES (?, 'c1', 'New look', 1, 'testing', 'clauto/new-look', 0, 0)`)
    .run(p.id);
  const hub = new Hub();
  const seen: Preview[] = [];
  hub.subscribe((e: PushEvent) => {
    if (e.type === 'preview' && e.preview) seen.push(e.preview);
  });
  const previews = new Previewer(db, hub, join(base, 'previews'));

  try {
    const started = await previews.start(p, { cardId: 'c1' });
    assert.equal(started.branch, 'clauto/new-look');
    assert.deepEqual(started.cards, ['c1']);
    const deadline = Date.now() + 20_000;
    while (!previews.list()[0]?.url && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    const running = previews.list()[0];
    assert.equal(running.state, 'running', running.error ?? '');
    assert.equal(running.url, 'http://localhost:4567/');
    // The branch's version, while the project folder stays on main.
    assert.equal(readFileSync(join(running.dir, 'app.txt'), 'utf8').trim(), 'new');
    assert.equal(sh(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.equal(readFileSync(join(repo, 'app.txt'), 'utf8').trim(), 'old');
    // Detached, so the branch can still be merged and deleted.
    sh(repo, 'branch', '-q', '-D', 'clauto/new-look');
    assert.ok(seen.some((s) => s.state === 'preparing'));

    // Trying another card stops the first and reuses its checkout.
    sh(repo, 'branch', 'clauto/other', 'main');
    await previews.start(p, { branch: 'clauto/other' });
    while (previews.list()[0]?.state !== 'running' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    assert.equal(previews.list().length, 1);
    assert.equal(previews.list()[0].dir, running.dir);
    assert.equal(readFileSync(join(running.dir, 'app.txt'), 'utf8').trim(), 'old');

    assert.equal(previews.stop(p.id), true);
    assert.deepEqual(previews.list(), []);
    assert.equal(previews.stop(p.id), false);
    await assert.rejects(previews.start(p, { cardId: 'c1' }), /gone/);
    assert.ok(existsSync(running.dir));
  } finally {
    previews.stopAll();
  }
});

test('a project without a run command says so', async () => {
  const base = mkdtempSync(join(tmpdir(), 'clauto-preview-'));
  const db = new Db(join(base, 'c.db'));
  const p = db.createProject({ ...DEFAULT_PROJECT, name: 'App', dir: base });
  await assert.rejects(new Previewer(db, new Hub(), join(base, 'previews')).start(p, { branch: 'clauto/x' }), /run command/);
});
