import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppWindow, ownWindowArgs, type AppWindowDeps } from '../src/appWindow.ts';

/** A world with a fake clock: sleeping moves it on, and `onSleep` can change things meanwhile (a window connecting). */
function world(over: Partial<AppWindowDeps> = {}, onSleep: (t: number) => void = () => {}) {
  let t = 1_000_000;
  const calls: string[] = [];
  const windows = { count: 0, bootAt: t - 60_000 };
  const deps: AppWindowDeps = {
    inShell: false,
    showShell: () => void calls.push('shell'),
    runtime: () => null,
    mode: () => 'own',
    windows,
    now: () => t,
    sleep: async (ms) => {
      t += ms;
      onSleep(t);
    },
    spawnOwn: (url) => void calls.push(`own ${url}`),
    openBrowser: async (url) => {
      calls.push(`browser ${url}`);
      await Promise.resolve();
    },
    focusBrowser: async () => (calls.push('focus'), true),
    ...over,
  };
  return { win: new AppWindow(deps), calls, windows, tick: (ms: number) => (t += ms) };
}

test('inside the desktop app its own window is shown, nothing is spawned', async () => {
  const w = world({ inShell: true, runtime: () => '/electron', spawnOwn: () => assert.fail('spawned') });
  assert.equal(await w.win.open('http://localhost:4711'), 'shell');
  assert.deepEqual(w.calls, ['shell']);
});

test("with the runtime installed Clauto's own window is started every time; its single-instance lock raises the first", async () => {
  const w = world({ runtime: () => '/electron', openBrowser: () => assert.fail('browser') });
  assert.equal(await w.win.open('http://localhost:4711'), 'own');
  assert.equal(await w.win.open('http://localhost:4711'), 'own');
  assert.deepEqual(w.calls, ['own http://localhost:4711', 'own http://localhost:4711']);
});

test('the browser setting wins over an installed runtime', async () => {
  const w = world({ runtime: () => '/electron', mode: () => 'browser', spawnOwn: () => assert.fail('spawned') });
  assert.equal(await w.win.open('http://localhost:4711'), 'browser');
  assert.deepEqual(w.calls, ['browser http://localhost:4711']);
});

test('two browser opens at once open one window', async () => {
  const w = world();
  const [a, b] = await Promise.all([w.win.open('http://localhost:4711'), w.win.open('http://localhost:4711')]);
  assert.equal(a, 'browser');
  assert.equal(b, 'browser');
  assert.deepEqual(w.calls, ['browser http://localhost:4711']);
});

test('a window that is connected is brought forward, not opened again', async () => {
  const w = world();
  w.windows.count = 1;
  assert.equal(await w.win.open('http://localhost:4711'), 'already-open');
  assert.deepEqual(w.calls, ['focus']);
});

test('a window opened a moment ago that has not connected yet is not opened again', async () => {
  const w = world();
  assert.equal(await w.win.open('http://localhost:4711'), 'browser');
  w.tick(3000);
  assert.equal(await w.win.open('http://localhost:4711'), 'already-open');
  w.tick(10_000);
  assert.equal(await w.win.open('http://localhost:4711'), 'browser');
  assert.equal(w.calls.filter((c) => c.startsWith('browser')).length, 2);
});

test('just after the server started, no window yet may only mean it is reconnecting: wait for it', async () => {
  const w = world({}, (t) => {
    if (t > 1_003_000) w.windows.count = 1;
  });
  w.windows.bootAt = 1_000_000 - 1000;
  assert.equal(await w.win.open('http://localhost:4711'), 'already-open');
  assert.ok(!w.calls.some((c) => c.startsWith('browser')));
  assert.ok(w.calls.includes('focus'));
});

test('no window by the end of the boot grace opens one, once', async () => {
  const w = world();
  w.windows.bootAt = 1_000_000 - 1000;
  assert.equal(await w.win.open('http://localhost:4711'), 'browser');
  assert.deepEqual(w.calls, ['browser http://localhost:4711']);
});

test("Clauto's own window runs the desktop folder in window mode with its own data folder", () => {
  const args = ownWindowArgs('http://localhost:4711');
  assert.ok(args.includes('--clauto-mode=window'));
  assert.ok(args.includes('--clauto-url=http://localhost:4711'));
  assert.ok(args.some((a) => a.startsWith('--clauto-data=') && a.endsWith('window')));
  assert.ok(!args.some((a) => a.includes('ozone-platform=x11')));
});
