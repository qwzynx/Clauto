import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UpdateStatus } from '../../shared/types.ts';
import type { UpdateDriver } from '../src/updates.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-updates-api-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_NO_DESKTOP = '1';
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });
const { createApp } = await import('../src/app.ts');
const { Db } = await import('../src/db.ts');
type App = ReturnType<typeof createApp>;
const live: App[] = [];
let next = 0;
function fixture(driver: UpdateDriver) {
  const inst = createApp({ db: new Db(join(root, `${++next}.db`)), updates: driver });
  live.push(inst);
  return inst;
}
afterEach(() => { for (const app of live.splice(0)) app.close(); });
const check = async () => ({ currentCommit: 'old', latestCommit: 'new', commitsBehind: 1, needsBuild: false });
const request = (app: App, path: string, body?: object, address = '127.0.0.1', headers = {}) => app.app.request(`/api${path}`, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
}, { incoming: { socket: { remoteAddress: address } } });

test('update endpoints enforce the existing PIN and same-origin protections', async () => {
  let checks = 0;
  let installs = 0;
  const app = fixture({ check: async () => { checks++; return check(); }, install: async () => { installs++; }, restart: () => {} });
  assert.equal((await request(app, '/updates')).status, 200);
  assert.equal((await request(app, '/updates/check', {}, '192.168.1.30')).status, 401);
  assert.equal((await request(app, '/updates/install', {}, '192.168.1.30')).status, 401);
  assert.equal((await request(app, '/updates/install', {}, '127.0.0.1', { origin: 'https://untrusted.example' })).status, 403);
  assert.equal(checks, 0);
  assert.equal(installs, 0);
});

test('app startup and manual checks expose their result in the app state', async () => {
  let checks = 0;
  const app = fixture({ check: async () => { checks++; return check(); }, install: async () => {}, restart: () => {} });
  await app.updates.check(); // The server startup path.
  const startup = await request(app, '/updates/check', { startup: true });
  assert.equal(startup.status, 200);
  assert.equal(((await startup.json()) as UpdateStatus).canUpdate, true);
  assert.equal(checks, 1);
  await request(app, '/updates/check', {});
  assert.equal(checks, 2);
  const state = await (await request(app, '/state')).json() as { update: UpdateStatus };
  assert.equal(state.update.latestCommit, 'new');
});

test('install responds asynchronously, keeps reads available, and blocks new work until restart', async () => {
  let finish!: () => void;
  const installing = new Promise<void>((r) => { finish = r; });
  let restarted = false;
  const app = fixture({
    check, install: async (progress) => { progress('Building the updated app…'); await installing; },
    restart: () => { restarted = true; },
  });
  const response = await request(app, '/updates/install', {});
  assert.equal(response.status, 202);
  assert.equal(((await response.json()) as UpdateStatus).state, 'updating');
  assert.equal(app.restartBlocked(), true);
  assert.equal((await request(app, '/updates')).status, 200);
  assert.equal((await request(app, '/updates/install', {})).status, 409);
  assert.equal((await request(app, '/prompt', { prompt: 'new work' })).status, 409);
  assert.equal((await request(app, '/autopilot', { action: 'start' })).status, 409);
  assert.equal(restarted, false);
  finish();
  await new Promise((r) => setImmediate(r));
  assert.equal(restarted, true);
  assert.equal(app.updates.status.state, 'restarting');
});

test('an active run blocks installation and a failed install leaves the API usable', async () => {
  let installs = 0;
  const app = fixture({ check, install: async () => { installs++; throw new Error('build failed'); }, restart: () => assert.fail('must not restart') });
  Object.defineProperty(app.runner, 'activeCount', { configurable: true, get: () => 1 });
  const busy = await request(app, '/updates/install', {});
  assert.equal(busy.status, 409);
  assert.match((await busy.json() as { error: string }).error, /running/);
  assert.equal(installs, 0);
  Object.defineProperty(app.runner, 'activeCount', { configurable: true, get: () => 0 });
  await request(app, '/updates/install', {});
  await new Promise((r) => setImmediate(r));
  assert.equal(installs, 1);
  assert.equal(app.updates.status.error, 'build failed');
  assert.equal(app.restartBlocked(), false);
  assert.equal((await request(app, '/autopilot', { action: 'pause' })).status, 200);
});

test('a pass preparing to run a card blocks updates before the CLI has started', async () => {
  let installs = 0;
  const app = fixture({ check, install: async () => { installs++; }, restart: () => {} });
  Object.defineProperty(app.autopilot, 'idle', { get: () => false });
  assert.equal(app.autopilot.working, false);
  assert.equal((await request(app, '/updates/install', {})).status, 409);
  assert.equal(installs, 0);
});

test('a current check still permits the terminal pipeline and its no-op result keeps the API available', async () => {
  let installs = 0;
  const app = fixture({
    check: async () => ({ currentCommit: 'new', latestCommit: 'new', commitsBehind: 0, needsBuild: false }),
    install: async () => { installs++; return false; },
    restart: () => assert.fail('must stay running'),
  });
  await request(app, '/updates/check', {});
  assert.equal(app.updates.status.canUpdate, false);
  const instance = app.updates.status.instanceId;
  assert.equal((await request(app, '/updates/install', {})).status, 202);
  await new Promise((r) => setImmediate(r));
  assert.equal(installs, 1);
  assert.equal(app.updates.status.state, 'current');
  assert.equal(app.updates.status.instanceId, instance);
  assert.equal(app.restartBlocked(), false);
  assert.equal((await request(app, '/autopilot', { action: 'pause' })).status, 200);
});

test('the connected page can distinguish a restarted app from an unchanged current build', () => {
  const driver: UpdateDriver = { check, install: async () => false, restart: () => {} };
  assert.notEqual(fixture(driver).updates.status.instanceId, fixture(driver).updates.status.instanceId);
});

test('a failed install stays retryable after restarting the server on the newly pulled commit', async () => {
  const file = join(root, 'retry.db');
  const first = createApp({ db: new Db(file), updates: { check, install: async () => { throw new Error('build failed'); }, restart: () => {} } });
  live.push(first);
  await request(first, '/updates/install', {});
  await new Promise((r) => setImmediate(r));
  assert.equal(first.db.getMeta('appUpdatePending', false), true);
  first.close();
  let installed = false;
  const second = createApp({ db: new Db(file), updates: {
    check: async () => ({ currentCommit: 'new', latestCommit: 'new', commitsBehind: 0, needsBuild: false }),
    install: async () => { installed = true; }, restart: () => {},
  } });
  live.push(second);
  assert.equal((await second.updates.check()).canUpdate, true);
  await request(second, '/updates/install', {});
  await new Promise((r) => setImmediate(r));
  assert.equal(installed, true);
  assert.equal(second.db.getMeta('appUpdatePending', true), false);
});
