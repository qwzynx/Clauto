import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopWidget, desktopStale, installRuntime, installingRuntime, type WidgetHandlers, type WidgetLauncher } from '../src/widget.ts';
import { desktopSession } from '../src/platform.ts';
// @ts-expect-error desktop/ is plain JavaScript
import { fillsScreen } from '../../desktop/windows.js';
import { REACH_IN, REACH_OLED, orbit } from '../../web/src/components/widget/orbit.ts';
import { REST_MS, Rest, SURE_MS } from '../../web/src/components/widget/rest.ts';
import { Presses } from '../../web/src/components/widget/press.ts';
import type { Hub } from '../src/hub.ts';

const lock = (packages: Record<string, { version: string; os?: string[] }>) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });

function desktop(want: Record<string, { version: string; os?: string[] }>, have?: Record<string, { version: string }> | null) {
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
  // A package for another system is in the lock file and never installed; one for this system has to be there.
  assert.equal(desktopStale(desktop({ ...want, 'node_modules/native': { version: '1.0.0', os: ['not-this-one'] } }, { ...want })), false);
  assert.equal(desktopStale(desktop({ ...want, 'node_modules/native': { version: '1.0.0', os: [process.platform] } }, { ...want })), true);
});

/** A launcher whose processes are driven by the test. */
function fake(installed = true, install: () => Promise<void> = async () => {}, problem: WidgetLauncher['problem'] = () => null) {
  const runs: WidgetHandlers[] = [];
  const launcher: WidgetLauncher = {
    problem,
    installed: () => installed,
    install,
    start: (_url, on) => {
      runs.push(on);
      return { stop() {} };
    },
  };
  const sent: { level?: string; title?: string }[] = [];
  const hub = { send: (e: { level?: string; title?: string }) => sent.push(e) } as unknown as Hub;
  const widget = new DesktopWidget(hub, () => 'http://localhost:4711/#/widget', () => {}, launcher, { backoffMs: [5, 10], maxExits: 3, windowMs: 60_000, problemMs: 10, heldMs: 60 });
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

test('without a desktop session the widget waits for one instead of giving up', async () => {
  // As at boot: the service is up before anyone has signed in.
  let there = false;
  const { runs, widget, sent } = fake(true, undefined, async () => (there ? null : 'no desktop yet'));
  await widget.sync(true);
  assert.equal(widget.status.state, 'error');
  assert.equal(widget.status.error, 'no desktop yet');
  await wait(40);
  assert.equal(runs.length, 0);
  there = true;
  await wait(40);
  assert.equal(runs.length, 1);
  assert.equal(widget.status.state, 'starting');
  assert.equal(sent.length, 0);
});

test('a widget waiting for the desktop session stops waiting once it is turned off', async () => {
  let there = false;
  const { runs, widget } = fake(true, undefined, async () => (there ? null : 'no desktop yet'));
  await widget.sync(true);
  await widget.sync(false);
  there = true;
  await wait(40);
  assert.equal(runs.length, 0);
  assert.equal(widget.status.state, 'off');
});

test('a widget that found another one there is started again, in case that one was left behind and has gone', async () => {
  const { runs, widget, sent } = fake();
  await widget.sync(true);
  runs[0].exit(0, '');
  await wait(90);
  assert.equal(runs.length, 2);
  runs[1].ready();
  assert.equal(widget.status.state, 'running');
  // One that really stays is left alone after a few tries.
  const other = fake();
  await other.widget.sync(true);
  for (let i = 0; i < 5; i++) {
    other.runs[i].exit(0, '');
    await wait(80);
  }
  assert.equal(other.runs.length, 5);
  assert.equal(other.widget.status.state, 'running');
  assert.equal(sent.length + other.sent.length, 0);
});

const linuxOnly = { skip: process.platform !== 'linux' };
test('the display comes from systemd for a service, and from its own environment otherwise', linuxOnly, async () => {
  const up = () => true;
  const told = 'PATH=/usr/bin\nDISPLAY=:1\nWAYLAND_DISPLAY=wayland-0\nXAUTHORITY=/run/user/1000/.auth.NEW\n';
  // Started at boot, with no display.
  const boot: NodeJS.ProcessEnv = { INVOCATION_ID: 'x' };
  assert.equal(await desktopSession(boot, async () => 'PATH=/usr/bin\n', up), false);
  assert.equal(await desktopSession(boot, async () => told, up), true);
  assert.deepEqual([boot.DISPLAY, boot.WAYLAND_DISPLAY, boot.XAUTHORITY], [':1', 'wayland-0', '/run/user/1000/.auth.NEW']);
  // Signed out and in again: what it was started with is out of date.
  const again: NodeJS.ProcessEnv = { INVOCATION_ID: 'x', DISPLAY: ':0', XAUTHORITY: '/run/user/1000/.auth.OLD', PATH: '/bin' };
  assert.equal(await desktopSession(again, async () => told, up), true);
  assert.deepEqual([again.DISPLAY, again.XAUTHORITY, again.PATH], [':1', '/run/user/1000/.auth.NEW', '/bin']);
  // Signed out, with the variables left behind.
  assert.equal(await desktopSession(again, async () => told, () => false), false);
  // Started from a terminal: its display stands, and no one is asked.
  const own: NodeJS.ProcessEnv = { DISPLAY: ':7' };
  assert.equal(await desktopSession(own, () => assert.fail('asked'), up), true);
  assert.equal(own.DISPLAY, ':7');
});

// ---- when a pointer over the folded widget opens it (web/src/components/widget/rest.ts) ----

/** A pointer whose moves and clock the test drives. */
function pointer(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 1000;
  let opened = 0;
  const rest = new Rest(() => opened++, () => now);
  const pass = (ms: number) => {
    for (let i = 0; i < ms; i++) {
      now++;
      t.mock.timers.tick(1);
    }
  };
  return { rest, pass, opened: () => opened };
}

test('a pointer that comes to the widget opens it at once, still or still slowing down', (t) => {
  const p = pointer(t);
  assert.equal(p.rest.over(10, 10), true);
  p.rest.sure();
  p.pass(REST_MS - 1);
  assert.equal(p.opened(), 0);
  p.pass(1);
  assert.equal(p.opened(), 1);
  // Slowing down, never quite still: no need to wait for that.
  for (const x of [10, 22, 31, 37, 41, 44, 46, 47]) {
    p.rest.over(x, 10);
    p.pass(12);
  }
  assert.equal(p.opened(), 2);
});

test('a pointer that passes over the widget does not open it', (t) => {
  const p = pointer(t);
  for (let y = 0; y < 150; y += 15) {
    p.rest.over(10, y);
    p.pass(10);
  }
  p.rest.cancel();
  p.pass(500);
  assert.equal(p.opened(), 0);
  // Staying over it for long, it means it, however fast it moves.
  for (let i = 0; i * 10 <= SURE_MS + 20; i++) {
    p.rest.over(i % 2 ? 10 : 50, 10);
    p.pass(10);
  }
  assert.equal(p.opened(), 1);
});

test('a first mouse event alone, which X can make up, does not open the widget', (t) => {
  const p = pointer(t);
  p.rest.over(10, 10);
  p.pass(1000);
  p.rest.over(10, 10);
  p.pass(1000);
  assert.equal(p.opened(), 0);
  assert.equal(p.rest.here, false);
  // It moves on: it is there.
  p.rest.over(11, 10);
  p.pass(1);
  assert.equal(p.opened(), 1);
  // Confirmed only after it has left: too late.
  p.rest.over(10, 10);
  p.rest.cancel();
  p.rest.sure();
  p.pass(1000);
  assert.equal(p.opened(), 1);
});

test('on Windows the widget steps aside for a full-screen app, not for a maximized window', () => {
  const screen = { left: 0, top: 0, right: 2560, bottom: 1440 };
  const POPUP = 0x80000000 | 0;
  const WINDOW = 0x00cf0000;
  // A borderless game, or a browser playing a video full-screen.
  assert.equal(fillsScreen({ rect: screen, screen, style: POPUP, maximized: false }), true);
  // Maximized, a window reaches a little past the screen it is on when no taskbar takes room there.
  assert.equal(fillsScreen({ rect: { left: -8, top: -8, right: 2568, bottom: 1448 }, screen, style: WINDOW, maximized: true }), false);
  assert.equal(fillsScreen({ rect: { left: -8, top: -8, right: 2568, bottom: 1400 }, screen, style: WINDOW, maximized: true }), false);
  // On the screen beside it, or in a window.
  assert.equal(fillsScreen({ rect: { left: 2560, top: 0, right: 5120, bottom: 1440 }, screen, style: POPUP, maximized: false }), false);
  assert.equal(fillsScreen({ rect: { left: 100, top: 100, right: 1380, bottom: 820 }, screen, style: WINDOW, maximized: false }), false);
});

test('the widget wanders a pixel at a time and never far, resting on no row for long', () => {
  const rows = new Map<number, number>();
  const columns = new Set<number>();
  const n = 4000;
  for (let i = 0; i < n; i++) {
    const a = orbit(i, REACH_OLED);
    const b = orbit(i + 1, REACH_OLED);
    assert.ok(Math.abs(a.y) <= REACH_OLED && a.x >= 0 && a.x <= REACH_IN, `step ${i}`);
    assert.ok(Math.abs(a.y - b.y) <= 1 && Math.abs(a.x - b.x) <= 1, `step ${i}`);
    rows.set(a.y, (rows.get(a.y) ?? 0) + 1);
    columns.add(a.x);
  }
  assert.equal(rows.size, 2 * REACH_OLED + 1);
  assert.equal(columns.size, REACH_IN + 1);
  assert.ok(Math.max(...rows.values()) <= (n / (2 * REACH_OLED)) * 1.1);
});

// ---- clicks that never reach the widget's page whole (web/src/components/widget/press.ts) ----

test('a click the page saw whole is no missing click, nor are drags begun elsewhere', () => {
  const p = new Presses();
  // Pressed on the widget, moved a little, let go.
  p.pressed();
  assert.equal(p.moved(1, true), false);
  assert.equal(p.released(true, true), false);
  // Moving about with no button down.
  assert.equal(p.moved(0, true), false);
  // Pressed beside the widget (inside its window) and dragged onto it.
  p.pressed();
  assert.equal(p.moved(1, false), false);
  assert.equal(p.moved(1, true), false);
  assert.equal(p.released(true, true), false);
  // Held with another button, then the main one as well: the browser says nothing of the second press.
  p.pressed();
  assert.equal(p.moved(2, true), false);
  assert.equal(p.moved(3, true), false);
  assert.equal(p.released(false, true), false);
  // Another button let go on the widget, or the main one off it.
  assert.equal(p.released(false, true), false);
  assert.equal(p.released(true, false), false);
});

test('a press the page never saw is found once, by the button held over the widget or let go on it', () => {
  const p = new Presses();
  // The pointer comes and moves about over the widget, then the button goes down and no press reaches the page.
  assert.equal(p.moved(0, true), false);
  assert.equal(p.moved(1, false), false, 'held, but not over the widget');
  assert.equal(p.moved(1, true), true);
  assert.equal(p.moved(1, true), false, 'told once');
  assert.equal(p.released(true, true), false, 'its release is the same press');
  // Only the release arrives.
  assert.equal(p.released(true, true), true);
  // A release that went missing too: the next move with no button down ends that press.
  assert.equal(p.moved(1, true), true);
  assert.equal(p.moved(0, true), false);
  assert.equal(p.moved(1, true), true);
});

test('a button that comes in held with the pointer is no missing press', () => {
  // Pressed, then GNOME took the mouse and the button came up there: X says it is still down when the pointer comes
  // back, and lets it go a moment later.
  const p = new Presses();
  p.pressed();
  p.left();
  assert.equal(p.moved(1, true), false);
  assert.equal(p.released(true, true), false);
  // The same, with nothing of the press seen at all.
  const q = new Presses();
  q.moved(0, true);
  q.left();
  assert.equal(q.moved(1, true), false);
  assert.equal(q.released(true, true), false);
  // Once it has moved there with no button down, a press it missed counts again.
  assert.equal(q.moved(0, true), false);
  assert.equal(q.moved(1, true), true);
});
