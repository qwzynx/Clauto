// The desktop widget on a real Windows desktop: the cursor is moved and the buttons are pressed as a hand would, with
// other windows around it. Run by .github/workflows/release.yml, as none of this can be tried on another system:
//
//   npm ci && npm run build && npm ci --prefix desktop && node desktop/test/windows.mjs
//
// It starts a Clauto of its own (port 4797, a data folder of its own). Leave the mouse alone while it runs.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.log('Only on Windows.');
  process.exit(0);
}
const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, '..');
const require = createRequire(join(desktop, 'package.json'));
const electron = require('electron');
const koffi = require('koffi');
const PORT = 4797;
const CDP = 9397;
const dir = mkdtempSync(join(tmpdir(), 'clauto-widget-test-'));
const shots = process.env.SHOTS ?? join(dir, 'shots');
mkdirSync(shots, { recursive: true });

const user32 = koffi.load('user32.dll');
koffi.struct('POINT', { x: 'int32', y: 'int32' });
koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
const SetProcessDpiAwarenessContext = user32.func('int __stdcall SetProcessDpiAwarenessContext(intptr c)');
const SetCursorPos = user32.func('int __stdcall SetCursorPos(int x, int y)');
const mouse_event = user32.func('void __stdcall mouse_event(uint32 flags, int32 dx, int32 dy, uint32 data, uintptr extra)');
const FindWindowW = user32.func('intptr __stdcall FindWindowW(str16 cls, str16 title)');
const IsWindowVisible = user32.func('int __stdcall IsWindowVisible(intptr h)');
const GetWindow = user32.func('intptr __stdcall GetWindow(intptr h, uint32 c)');
const GetWindowLongW = user32.func('int32 __stdcall GetWindowLongW(intptr h, int i)');
const GetWindowRect = user32.func('int __stdcall GetWindowRect(intptr h, _Out_ RECT *r)');
koffi.struct('CURSORINFO', { cbSize: 'uint32', flags: 'uint32', hCursor: 'intptr', x: 'int32', y: 'int32' });
const GetCursorInfo = user32.func('int __stdcall GetCursorInfo(_Inout_ CURSORINFO *info)');
const SystemParametersInfoW = user32.func('int __stdcall SystemParametersInfoW(uint32 action, uint32 param, _Inout_ uint8 *value, uint32 save)');
const GetForegroundWindow = user32.func('intptr __stdcall GetForegroundWindow()');
// Per monitor, as Electron is: its rectangles and the cursor's are then in the same pixels.
SetProcessDpiAwarenessContext(-4);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, ok, ms = 5000) {
  const t0 = Date.now();
  for (;;) {
    const v = await ok();
    if (v) return Date.now() - t0;
    if (Date.now() - t0 > ms) throw new Error(`Not within ${ms} ms: ${what}`);
    await sleep(15);
  }
}
let at = [300, 300];
/** Move the cursor there in steps, as a hand does. */
async function glide(x, y, ms = 80) {
  const n = Math.max(1, Math.round(ms / 10));
  const [x0, y0] = at;
  for (let i = 1; i <= n; i++) {
    SetCursorPos(Math.round(x0 + ((x - x0) * i) / n), Math.round(y0 + ((y - y0) * i) / n));
    await sleep(10);
  }
  at = [x, y];
}
async function click() {
  mouse_event(0x0002, 0, 0, 0, 0);
  await sleep(30);
  mouse_event(0x0004, 0, 0, 0, 0);
}
function shot(name) {
  const file = join(shots, `${name}.png`);
  const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Left,$b.Top,0,0,$i.Size); $i.Save('${file}')`;
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', timeout: 30_000 });
  } catch {
    // a picture to look at, no more
  }
}

const running = [];
const clean = { ...process.env, USERPROFILE: dir, HOME: dir, APPDATA: join(dir, 'a'), LOCALAPPDATA: join(dir, 'l'), CLAUTO_DATA_DIR: join(dir, 'data') };
delete clean.ELECTRON_RUN_AS_NODE;
function start(cmd, args, env = clean) {
  const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.text = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (p.text += d));
  running.push(p);
  return p;
}
/** The cursor as Windows has it: 1 shown, 0 turned off, 2 suppressed (touch, or no mouse), and which picture. */
function cursorInfo() {
  const info = { cbSize: 24, flags: 0, hCursor: 0, x: 0, y: 0 };
  GetCursorInfo(info);
  return info;
}
function cursor() {
  const { flags, hCursor, x, y } = cursorInfo();
  return `cursor ${flags}, picture ${hCursor}, at ${x},${y}`;
}
/**
 * A computer without a mouse, such as the workflow's, has no cursor for a game to hide. With Mouse Keys on, Windows
 * shows one. Until the test ends: nothing is written to the settings. Returns what puts it back.
 */
async function needCursor() {
  if (!(cursorInfo().flags & 2)) return () => {};
  const size = 28;
  const before = Buffer.alloc(size);
  before.writeUInt32LE(size, 0);
  SystemParametersInfoW(0x0036, size, before, 0);
  const on = Buffer.from(before);
  on.writeUInt32LE(before.readUInt32LE(4) | 1 | 2, 4);
  SystemParametersInfoW(0x0037, size, on, 0);
  for (let i = 0; i < 20 && cursorInfo().flags & 2; i++) {
    mouse_event(0x0001, i % 2 ? 3 : -3, 0, 0, 0);
    await sleep(100);
  }
  return () => SystemParametersInfoW(0x0037, size, before, 0);
}
/** Another app's window (window.mjs), in front once this resolves. */
let windows = 0;
async function other(kind, opts = {}) {
  const p = start(electron, [join(here, 'window.mjs'), `--kind=${kind}`, `--data=${join(dir, `w${++windows}`)}`, ...Object.entries(opts).map(([k, v]) => `--${k}=${v}`)]);
  await until(`the ${kind} window shows`, () => p.text.includes('shown'), 20_000);
  p.hwnd = FindWindowW(null, `clauto test ${kind}`);
  p.presses = () => p.text.split('press').length - 1;
  p.close = async () => {
    execFileSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
    await sleep(300);
  };
  // Windows lets a program in the background come forward only when it is clicked.
  const r = {};
  GetWindowRect(p.hwnd, r);
  await glide(Math.round((r.left + r.right) / 2), Math.round((r.top + r.bottom) / 2));
  await click();
  await until(`the ${kind} window is in front`, () => GetForegroundWindow() === p.hwnd && p.presses() > 0);
  return p;
}

/** The widget's page, over Chromium's debugging port. */
async function connect() {
  let t;
  await until('the widget page is there', async () => {
    try {
      t = (await (await fetch(`http://127.0.0.1:${CDP}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('widget'));
    } catch {}
    return t;
  }, 60_000);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    waiting.get(d.id)?.(d.result?.result?.value);
    waiting.delete(d.id);
  };
  return (expression) => new Promise((r) => (waiting.set(++id, r), ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))));
}

const results = [];
async function check(name, fn) {
  try {
    const note = await fn();
    results.push([true, name, note]);
    console.log(`ok    ${name}${note ? ` (${note})` : ''}`);
  } catch (e) {
    results.push([false, name]);
    console.log(`FAIL  ${name}: ${e.message}`);
    shot(`fail-${results.length}`);
  }
  for (const p of running.filter((x) => x.close && x.exitCode === null)) await p.close().catch(() => {});
  await glide(300, 300);
  await sleep(1200);
}

let failed = true;
let putBack = () => {};
try {
  putBack = await needCursor();
  console.log(cursor());
  // Someone else's always-on-top window that was there first.
  const first = start(electron, [join(here, 'window.mjs'), '--kind=top', '--title=first', `--data=${join(dir, 'first')}`, '--at=40,40,200,120']);
  await until('the first window shows', () => first.text.includes('shown'), 60_000);
  const firstHwnd = FindWindowW(null, 'clauto test first');

  const server = start(process.execPath, [join(desktop, '../server/src/cli.ts'), 'serve', '--port', String(PORT)]);
  await until('Clauto answers', async () => (await fetch(`http://127.0.0.1:${PORT}/api/state`).catch(() => null))?.ok, 60_000).catch((e) => {
    throw new Error(`${e.message}\n${server.text}`);
  });
  const data = join(dir, 'widget');
  const widget = start(electron, [desktop, `--remote-debugging-port=${CDP}`, `--clauto-url=http://localhost:${PORT}/#/widget`, `--clauto-parent=${process.pid}`, `--clauto-data=${data}`]);
  await until('the widget is ready', () => widget.text.includes('clauto-widget: ready'), 60_000);
  const ev = await connect();
  await until('it is placed', () => ev(`!!document.querySelector('.wg-box') && !document.querySelector('.wg-hidden')`));
  await sleep(2500);

  const hwnd = FindWindowW(null, 'Clauto widget');
  const visible = () => IsWindowVisible(hwnd) !== 0;
  const mode = () => ev(`(document.querySelector('.wg-in:not(.wg-ghost)').className.match(/wg-m-(\\w+)/) || [])[1]`);
  const is = (m, ms) => until(`it is ${m}`, async () => (await mode()) === m, ms);
  const box = JSON.parse(await ev(`(() => { const c = document.querySelector('.wg-box').getBoundingClientRect(); const s = devicePixelRatio; return JSON.stringify([(screenX + c.x + c.width / 2) * s, (screenY + c.y + c.height / 2) * s]); })()`)).map(Math.round);
  const there = (ms) => glide(box[0], box[1], ms);
  const away = () => glide(300, 300);
  /** Every always-on-top window is above it: the one right under it in the order is an ordinary one. */
  const lowest = () => {
    const next = GetWindow(hwnd, 2);
    return !next || (GetWindowLongW(next, -20) & 8) === 0;
  };
  const above = (other) => {
    for (let h = GetWindow(hwnd, 3), n = 0; h && n < 5000; h = GetWindow(h, 3), n++) if (h === other) return true;
    return false;
  };
  console.log(`widget window ${hwnd}, the widget's middle ${box}`);
  assert.ok(hwnd && visible());
  shot('folded');

  await check('it opens when pointed at and folds when left', async () => {
    await there();
    const opened = await is('hover', 1500);
    shot('hover');
    await away();
    const folded = await is('folded', 1500);
    console.log(`      ${cursor()}`);
    return `${opened} ms after the cursor stopped, folded ${folded} ms after it left`;
  });
  await check('it opens ten times out of ten', async () => {
    for (let i = 0; i < 10; i++) {
      await glide(box[0] - 6 + i, box[1] - 20 + i * 4, 20 + i * 15);
      await is('hover', 1500);
      await away();
      await is('folded', 1500);
    }
  });
  await check('a click opens it and it folds soon after the cursor leaves', async () => {
    await there();
    await is('hover', 1500);
    await click();
    await is('minimal', 1000);
    shot('opened');
    await away();
    const ms = await is('folded', 2500);
    assert.ok(ms > 300 && ms < 1500, `folded after ${ms} ms`);
    return `${ms} ms`;
  });
  await check('windows that were always on top before it stay above it', async () => {
    await until('it is the lowest of them', lowest);
    assert.ok(above(firstHwnd));
  });
  await check('an app that goes on top later is above it, and gets the click', async () => {
    const app = await other('top', { at: `${box[0] - 300},${box[1] - 150},320,300` });
    assert.ok(above(app.hwnd));
    const before = app.presses();
    await there();
    await sleep(600);
    assert.equal(await mode(), 'folded', cursor());
    await click();
    await until('the app gets the click', () => app.presses() === before + 1);
  });
  await check('it steps aside for a full-screen app and comes back after it', async () => {
    const app = await other('full');
    const gone = await until('it is gone', () => !visible(), 3000);
    shot('full-screen');
    const before = app.presses();
    await there();
    await sleep(400);
    await click();
    await until('the app gets the click', () => app.presses() === before + 1);
    await app.close();
    const back = await until('it is back', visible, 5000);
    await away();
    await there();
    await is('hover', 2000);
    return `gone after ${gone} ms, back after ${back} ms`;
  });
  await check('it stays for a maximized window', async () => {
    await other('max');
    await sleep(1500);
    assert.ok(visible());
    await there();
    await is('hover', 1500);
    shot('maximized');
  });
  for (const how of ['none', 'off'])
    await check(`a game that hides the cursor (${how}) never opens it`, async () => {
      const app = await other('plain', { cursor: how, at: '0,0,1024,700' });
      const before = app.presses();
      await there();
      await sleep(1000);
      const now = cursor();
      assert.ok(!(cursorInfo().flags & 2), `this computer shows no cursor to hide: ${now}`);
      assert.equal(await mode(), 'folded', now);
      await click();
      await until('the game gets the click', () => app.presses() === before + 1);
      return now;
    });
  await check('it still answers after all that', async () => {
    await there();
    await is('hover', 1500);
  });
  let log = '';
  try {
    log = readFileSync(join(data, 'widget.log'), 'utf8');
  } catch {}
  console.log(log ? `widget.log:\n${log}` : 'widget.log is empty');
  await check('it asked Windows about the other windows', () => assert.ok(!/step aside|can't be read/.test(log), log));
  failed = results.some(([ok]) => !ok);
  console.log(`${results.filter(([ok]) => ok).length} of ${results.length} passed`);
} catch (e) {
  console.log(`FAIL  ${e.stack}`);
  shot('stopped');
} finally {
  putBack();
  for (const p of running) if (p.exitCode === null) spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(1500);
}
process.exit(failed ? 1 : 0);
