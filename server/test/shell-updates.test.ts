// The installed desktop app's updates (shellUpdates in src/shell.ts): the server asks the app over its parentPort,
// and Settings' betaUpdates picks the channel the app looks at.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FromShell, ToShell } from '../src/shell.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-shell-updates-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_NO_DESKTOP = '1';
process.env.CLAUTO_APP_UPDATES = '1';
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });

// The app's end of the port: answers each check with the newest release of the channel it was asked about.
const asked: Extract<ToShell, { type: 'update' }>[] = [];
const listeners: ((e: { data: FromShell }) => void)[] = [];
(process as { parentPort?: unknown }).parentPort = {
  on: (_: 'message', fn: (e: { data: FromShell }) => void) => listeners.push(fn),
  postMessage(m: ToShell) {
    if (m.type !== 'update') return;
    asked.push(m);
    const latest = m.beta ? '1.0.1-beta.7' : '1.0.0';
    const data: FromShell = { type: 'update-reply', id: m.id, ok: true, result: { current: '1.0.0', latest, available: latest !== '1.0.0', downloadUrl: null } };
    setImmediate(() => listeners.forEach((fn) => fn({ data })));
  },
};

const { createApp } = await import('../src/app.ts');
const { Db } = await import('../src/db.ts');
const { followBetas } = await import('../src/shell.ts');
const inst = createApp({ db: new Db(join(root, 'clauto.db')) });
after(() => inst.close());

const local = { incoming: { socket: { remoteAddress: '127.0.0.1' } } };
const put = (body: object) => inst.app.request('/api/settings', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, local);
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok());
};

test('releases only by default; Beta updates checks again and offers the newest beta', async () => {
  assert.equal(inst.db.getSettings().betaUpdates, false);
  assert.equal(inst.updates.status.channels, true, 'Settings offers the channel');
  const stable = await inst.updates.check();
  assert.equal(asked.at(-1)!.beta, false);
  assert.equal(stable.state, 'current');

  assert.equal((await put({ betaUpdates: true })).status, 200);
  assert.equal(inst.db.getSettings().betaUpdates, true);
  // Changing the channel looks again by itself.
  await until(() => inst.updates.status.latestVersion === '1.0.1-beta.7');
  assert.equal(asked.at(-1)!.beta, true);
  assert.equal(inst.updates.status.state, 'available');

  assert.equal((await put({ betaUpdates: false })).status, 200);
  await until(() => inst.updates.status.state === 'current');
  assert.equal(asked.at(-1)!.beta, false);
});

test('an installed beta follows the betas, until Beta updates is switched off', () => {
  const db = new Db(join(root, 'beta.db'));
  const on = () => db.getSettings().betaUpdates;
  const off = () => db.saveSettings({ ...db.getSettings(), betaUpdates: false });
  followBetas(db, '1.0.0-beta.185');
  assert.equal(on(), true);
  // Your choice, kept through restarts and the next beta.
  off();
  followBetas(db, '1.0.0-beta.185');
  followBetas(db, '1.0.0-beta.186');
  assert.equal(on(), false);
  // On a release it stays as it is; installing a beta again is choosing them again.
  followBetas(db, '1.0.0');
  assert.equal(on(), false);
  followBetas(db, '1.1.0-beta.3');
  assert.equal(on(), true);
  followBetas(db, '1.1.0');
  assert.equal(on(), true);
});
