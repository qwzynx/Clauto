// Clauto's desktop widget: a frameless, see-through window down one side of the screen, always on top.
// It shows the web UI's #/widget page from the Clauto server on this computer, which starts and stops
// this app (server/src/widget.ts) and passes it --clauto-url, --clauto-parent and --clauto-data.
import { app, BrowserWindow, ipcMain, powerMonitor, screen, session, shell } from 'electron';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const url = arg('clauto-url') ?? 'http://localhost:4711/#/widget';
const origin = new URL(url).origin;
const parent = Number(arg('clauto-parent'));
const data = arg('clauto-data');
const here = dirname(fileURLToPath(import.meta.url));

/** What the server waits for to call the widget running (READY in server/src/widget.ts). */
const READY = 'clauto-widget: ready';
/**
 * The window is a see-through strip down one side of the screen, as tall as the screen and wide enough
 * for the open panel. The page draws the widget in it and the mouse goes through everywhere else, so
 * opening, closing and sliding along the edge never move or resize the window.
 */
const STRIP = 340;
/** Over full-screen apps and games too; reasserted every few seconds against windows that claim the top later. */
const LEVEL = 'screen-saver';
const KEEP_ON_TOP_MS = 2000;
const linux = process.platform === 'linux';
/** How often the mouse's place is checked against the widget, to bring the mouse back to a widget that lost it (see rearm). */
const CURSOR_MS = 250;
const REARM_GAP_MS = 2000;
/** The page says it is alive every second; checked every WATCH_MS, a page quiet for STUCK_MS is reloaded if stuck. */
const WATCH_MS = 10_000;
const STUCK_MS = 30_000;
/** Drawing no frame this long while it says it is alive, the page is reloaded; not more often than REDRAW_GAP_MS. */
const FRAMES_MS = 20_000;
const REDRAW_GAP_MS = 2 * 60_000;
/** What the page reported going wrong, kept next to its saved place to find out later why it stopped. */
const LOG_MAX = 256 * 1024;

app.setName('Clauto widget');
// Windows: Chromium stops drawing a window it takes to be covered by others, and its guess goes wrong for a
// see-through window that lets the mouse through: the widget kept running but its picture froze, and with no
// frames its animations and drags never moved. It is always on top, so it is never covered: draw it always.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// Its own profile and saved place next to Clauto's data, so a development copy never meets the installed one.
if (data) {
  mkdirSync(data, { recursive: true });
  app.setPath('userData', data);
}
if (!app.requestSingleInstanceLock()) app.exit(0);

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const placeFile = () => join(app.getPath('userData'), 'widget.json');

/** Which side of which screen it is docked to, and how far down (a share of the screen's height, so it survives a resolution change). */
let place = { edge: 'right', ratio: 0.6, display: null };
try {
  const saved = JSON.parse(readFileSync(placeFile(), 'utf8'));
  place = {
    edge: saved.edge === 'left' ? 'left' : 'right',
    ratio: Number.isFinite(saved.ratio) ? clamp(saved.ratio, 0, 1) : place.ratio,
    display: saved.display ?? null,
  };
} catch {
  // first start: the right side, a little below the middle
}
function save() {
  try {
    writeFileSync(placeFile(), JSON.stringify(place));
  } catch {
    // the place just isn't remembered
  }
}

let win = null;
/** Being dragged around loose, away from the edge: left alone until it is let go. */
let loose = false;

function display() {
  return screen.getAllDisplays().find((d) => d.id === place.display) ?? screen.getPrimaryDisplay();
}

/** The strip along the edge it is docked to. */
function bounds() {
  const a = display().workArea;
  return { x: place.edge === 'left' ? a.x : a.x + a.width - STRIP, y: a.y, width: STRIP, height: a.height };
}

const layout = () => ({ edge: place.edge, ratio: place.ratio, platform: process.platform });
function apply() {
  if (!win) return;
  loose = false;
  win.setBounds(bounds());
  win.webContents.send('widget:layout', layout());
}
function onTop() {
  if (!win || win.isDestroyed() || loose) return;
  win.setAlwaysOnTop(true, LEVEL);
  win.moveTop();
}

const sameOrigin = (to) => {
  try {
    return new URL(to).origin === origin;
  } catch {
    return false;
  }
};

/** Whether the mouse goes through to what is under the window right now. */
let ignoring = true;
/** Whether the mouse reaches the page here or goes through to what is under it. */
function interactive(on) {
  if (!win) return;
  ignoring = !on;
  // Linux can't forward the mouse while ignoring it; there the page sets the window's shape instead.
  if (!linux) win.setIgnoreMouseEvents(!on, { forward: true });
}

/**
 * While the mouse goes through, the page still sees it move only because Electron watches the mouse with a
 * system hook (on Windows), and Windows drops such a hook without a word when this app is slow to answer it
 * once (a busy moment, the computer waking up). The page would never see the mouse again: no hover, no click,
 * no drag, stuck showing whatever it showed. So when the mouse comes over the widget while it still goes
 * through, the hook is set again: turning the passing-through off and on puts in a new one.
 */
let region = null;
let over = false;
let rearmedAt = 0;
function rearm() {
  if (!win || win.isDestroyed() || linux || loose) return;
  const b = win.getBounds();
  const p = screen.getCursorScreenPoint();
  const x = p.x - b.x;
  const y = p.y - b.y;
  const now = region ? x >= region.x && y >= region.y && x < region.x + region.width && y < region.y + region.height : false;
  const entered = now && !over;
  over = now;
  if (!now || !ignoring) return;
  if (!entered && Date.now() - rearmedAt < REARM_GAP_MS) return;
  rearmedAt = Date.now();
  win.setIgnoreMouseEvents(false);
  win.setIgnoreMouseEvents(true, { forward: true });
}

function log(line) {
  try {
    const file = join(app.getPath('userData'), 'widget.log');
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {}
    if (size > LOG_MAX) writeFileSync(file, '');
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // nowhere to keep it
  }
}

/**
 * A page that hangs, or whose script broke, shows the same numbers forever and answers no click; so does one
 * whose frames stopped (its script runs on, but nothing on screen moves). It says every second that it is alive,
 * whether it is hidden, and when it last drew a frame (widget:alive); once it has, a long silence or no frames
 * reload it. Only while someone is at the computer: with the screen locked or off, frames stop on purpose.
 */
let aliveAt = 0;
let beat = { hidden: false, frameAt: 0 };
let watching = false;
let checking = false;
let reloadedAt = 0;
function reload(why) {
  if (!win || win.isDestroyed()) return;
  log(`reloading: ${why}`);
  watching = false;
  reloadedAt = Date.now();
  // Not loadURL: the same address with its #/widget is only a jump within the page, and nothing would reload.
  win.webContents.reload();
}
async function watch() {
  if (!win || win.isDestroyed() || !watching || checking) return;
  const now = Date.now();
  const present = powerMonitor.getSystemIdleState(60) === 'active';
  // Shown on the screen but drawing nothing (or taken for hidden): at most every couple of minutes, in case reloading doesn't help.
  if (now - aliveAt < STUCK_MS) {
    if (present && now - reloadedAt > REDRAW_GAP_MS && (beat.hidden || (beat.frameAt && now - beat.frameAt > FRAMES_MS)))
      reload(beat.hidden ? 'the page took itself for hidden' : `no frame drawn for ${Math.round((now - beat.frameAt) / 1000)}s`);
    return;
  }
  checking = true;
  try {
    const wc = win.webContents;
    const hidden = await Promise.race([wc.executeJavaScript('document.hidden', true), new Promise((r) => setTimeout(() => r('hung'), 5000))]);
    if (hidden === 'hung') {
      log('the page stopped answering');
      // Gone, it is loaded again (render-process-gone).
      wc.forcefullyCrashRenderer();
    } else if (hidden !== true) reload('the page stopped drawing');
    // A hidden page stops its clock on purpose; the widget is never hidden while someone uses the computer.
    else if (present && now - reloadedAt > REDRAW_GAP_MS) reload('the page took itself for hidden');
  } catch (e) {
    reload(`the page couldn't be checked: ${e?.message ?? e}`);
  } finally {
    checking = false;
  }
}

function create() {
  win = new BrowserWindow({
    ...bounds(),
    title: 'Clauto widget',
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    // Never takes the focus, so clicking it doesn't pull you out of a game or what you are typing in.
    focusable: false,
    // Kept out of Alt+Tab on Windows.
    ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    acceptFirstMouse: true,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // The countdowns keep ticking while another app has focus.
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, LEVEL);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  interactive(false);
  win.once('ready-to-show', () => {
    win.showInactive();
    console.log(READY);
  });

  const wc = win.webContents;
  // Only Clauto's own page; links elsewhere go nowhere, and Clauto's own open in the browser.
  wc.on('will-navigate', (e, to) => {
    if (!sameOrigin(to)) e.preventDefault();
  });
  wc.setWindowOpenHandler(({ url: to }) => {
    if (sameOrigin(to)) void shell.openExternal(to);
    return { action: 'deny' };
  });
  // The server restarting (an update, a crash): try again until it answers.
  wc.on('did-fail-load', (_e, code, _desc, _url, mainFrame) => {
    if (mainFrame && code !== -3) setTimeout(() => win?.loadURL(url), 3000);
  });
  wc.on('render-process-gone', (_e, d) => {
    log(`the page's process ended: ${d?.reason ?? 'unknown'}`);
    watching = false;
    setTimeout(() => win?.loadURL(url), 1000);
  });
  wc.on('unresponsive', () => {
    log('the page is not responding');
    wc.forcefullyCrashRenderer();
  });
  wc.on('console-message', (e) => {
    if (e.level === 'error') log(`page error: ${e.message}${e.sourceId ? ` (${e.sourceId}:${e.lineNumber})` : ''}`);
  });
  // A page that reloads starts with the mouse going through again, and is watched once it says it is alive.
  wc.on('did-start-loading', () => {
    interactive(false);
    watching = false;
    beat = { hidden: false, frameAt: 0 };
    region = null;
  });
  win.on('closed', () => (win = null));
  void win.loadURL(url);
}

// Calls from the page (preload.cjs), answered only for Clauto's own page.
const handle = (channel, fn) =>
  ipcMain.handle(channel, (e, ...args) => {
    if (!win || e.sender !== win.webContents || !sameOrigin(e.senderFrame?.url ?? '')) return null;
    return fn(...args);
  });
handle('widget:layout', layout);
handle('widget:interactive', (on) => interactive(on === true));
handle('widget:alive', (b) => {
  aliveAt = Date.now();
  watching = true;
  beat = { hidden: b?.hidden === true, frameAt: Number.isFinite(b?.frameAt) ? b.frameAt : 0 };
});
// The part of the strip the mouse reaches, in window coordinates: on Linux the window's shape, elsewhere where
// the mouse is watched for (rearm).
handle('widget:region', (r) => {
  if (!r || ![r.x, r.y, r.width, r.height].every(Number.isFinite)) return;
  if (!linux) {
    region = { x: r.x, y: r.y, width: r.width, height: r.height };
    return;
  }
  const b = win.getBounds();
  const x = clamp(Math.floor(r.x), 0, b.width);
  const y = clamp(Math.floor(r.y), 0, b.height);
  win.setShape([{ x, y, width: clamp(Math.ceil(r.width), 1, b.width - x), height: clamp(Math.ceil(r.height), 1, b.height - y) }]);
});
// Slid along the edge: remember how far down.
handle('widget:place', (ratio) => {
  if (!Number.isFinite(ratio)) return;
  place.ratio = clamp(ratio, 0, 1);
  save();
});
// Dragged away from the edge: the window follows the pointer. A fixed size, so crossing screens with another scale can't stretch it.
handle('widget:move', (x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  loose = true;
  const b = win.getBounds();
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height });
});
// Let go at (x, y), the circle's centre on the screen: join the nearer side of the screen under it, at that height.
handle('widget:dock', (x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const d = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) });
  const a = d.workArea;
  place = { edge: x < a.x + a.width / 2 ? 'left' : 'right', ratio: clamp((y - a.y) / a.height, 0, 1), display: d.id };
  save();
  loose = false;
  const b = bounds();
  win.setBounds(b);
  onTop();
  return { ...layout(), x: b.x, y: b.y };
});
handle('widget:open', () => shell.openExternal(`${origin}/`));

app.whenReady().then(async () => {
  app.dock?.hide();
  // The page needs nothing: no camera, notifications or the like.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, done) => done(false));
  // Every start loads the build the server serves now: nothing kept from before an update, in the browser's
  // cache or an offline copy, can stand in for it.
  await Promise.all([
    session.defaultSession.clearCache(),
    session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }),
  ]).catch(() => {});
  create();
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, apply);
  setInterval(onTop, KEEP_ON_TOP_MS);
  setInterval(rearm, CURSOR_MS);
  setInterval(() => void watch(), WATCH_MS);
  // The graphics process restarting, or the computer waking, can leave a see-through window showing an old
  // picture: draw the page afresh.
  app.on('child-process-gone', (_e, d) => {
    if (d.type === 'GPU') reload(`the graphics process ended: ${d.reason}`);
  });
  powerMonitor.on('resume', () => reload('the computer woke up'));
});
app.on('window-all-closed', () => app.quit());

// The server stops this app when it exits, but a crash on Windows leaves children running: go once it is gone.
if (parent > 0) {
  setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch (e) {
      if (e.code === 'ESRCH') app.quit();
    }
  }, 10_000);
}
