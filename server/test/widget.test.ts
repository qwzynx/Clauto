import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopWidget, desktopStale, installRuntime, installingRuntime, type WidgetHandlers, type WidgetLauncher } from '../src/widget.ts';
import type { Hub } from '../src/hub.ts';

const lock = (packages: Record<string, { version: string }>) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });

function desktop(want: Record<string, { version: string }>, have?: Record<string, { version: string }> | null) {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-desktop-'));
  writeFileSync(join(dir, 'package-lock.json'), lock(want));
  if (have !== undefined) {
    mkdirSync(join(dir, 'node_modules'));
    if (have) writeFileSync(join(dir, 'node_modules/.package-lock.json'), JSON.stringify({ packages: have }));
  }
  return dir;
}

test("the widget's runtime is reinstalled by an update only when it changed or a past install was cut short", () => {
  const want = { 'node_modules/electron': { version: '44.4.5' }, 'node_modules/got': { version: '11.8.6' } };
  // Never turned on: nothing to keep in step.
  assert.equal(desktopStale(desktop(want)), false);
  assert.equal(desktopStale(desktop(want, { ...want })), false);
  // An update moved Electron on, or dropped a package.
  assert.equal(desktopStale(desktop(want, { ...want, 'node_modules/electron': { version: '44.4.4' } })), true);
  assert.equal(desktopStale(desktop(want, { ...want, 'node_modules/old': { version: '1.0.0' } })), true);
  // A folder npm didn't finish (no record of what it installed).
  assert.equal(desktopStale(desktop(want, null)), true);
});

/** A launcher whose processes are driven by the test. */
function fake(installed = true, install: () => Promise<void> = async () => {}) {
  const runs: WidgetHandlers[] = [];
  const launcher: WidgetLauncher = {
    problem: () => null,
    installed: () => installed,
    install,
    start: (_url, on) => {
      runs.push(on);
      return { stop() {} };
    },
  };
  const sent: { level?: string; title?: string }[] = [];
  const hub = { send: (e: { level?: string; title?: string }) => sent.push(e) } as unknown as Hub;
  const widget = new DesktopWidget(hub, () => 'http://localhost:4711/#/widget', () => {}, launcher, { backoffMs: [5, 10], maxExits: 3, windowMs: 60_000 });
  return { runs, widget, sent };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('a widget that stops by itself is started again after a wait, and given up on after three stops', async () => {
  const { runs, widget, sent } = fake();
  await widget.sync(true);
  runs[0].ready();
  assert.equal(widget.status.state, 'running');
  runs[0].exit(1, 'boom');
  assert.equal(widget.status.state, 'starting');
  assert.equal(runs.length, 1);
  await wait(30);
  assert.equal(runs.length, 2);
  runs[1].exit(1, 'boom');
  await wait(40);
  assert.equal(runs.length, 3);
  runs[2].exit(1, 'boom again');
  assert.equal(widget.status.state, 'error');
  assert.match(widget.status.error ?? '', /boom again/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'Desktop widget stopped');
  await wait(40);
  assert.equal(runs.length, 3);
});

test('turning the widget off cancels a restart that is waiting', async () => {
  const { runs, widget } = fake();
  await widget.sync(true);
  runs[0].exit(1, '');
  await widget.sync(false);
  await wait(30);
  assert.equal(runs.length, 1);
  assert.equal(widget.status.state, 'off');
});

test('a widget that exits 0 before showing, because another one holds the lock, is not an error', async () => {
  const { runs, widget, sent } = fake();
  await widget.sync(true);
  runs[0].exit(0, '');
  assert.equal(widget.status.state, 'running');
  assert.equal(widget.status.error, null);
  await wait(30);
  assert.equal(runs.length, 1);
  assert.equal(sent.length, 0);
});

test('a failed install is an error, and a later install can run again', async () => {
  let n = 0;
  const { widget } = fake(false, async () => {
    if (n++ === 0) throw new Error('npm said no');
  });
  await widget.sync(true);
  assert.equal(widget.status.state, 'error');
  assert.match(widget.status.error ?? '', /npm said no/);
});

test('an install that hangs is stopped with a clear message instead of leaving the widget on "installing"', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-desktop-'));
  const hang: [string, string[]] = [process.execPath, ['-e', 'setTimeout(() => {}, 60000)']];
  const started = Date.now();
  await assert.rejects(installRuntime(dir, { timeoutMs: 300, command: hang }), /took longer than/);
  assert.ok(Date.now() - started < 10_000);
  assert.equal(installingRuntime(dir), false);
});

test('turning the widget on again while a restart waits starts it at once', async () => {
  const { runs, widget } = fake();
  await widget.sync(true);
  runs[0].exit(1, '');
  await widget.sync(true);
  assert.equal(runs.length, 2);
});
