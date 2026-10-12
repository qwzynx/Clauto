// Clauto's desktop widget: a frameless, see-through window down one side of the screen, always on top.
// It shows the web UI's #/widget page from the Clauto server on this computer, which starts and stops
// this app (server/src/widget.ts) and passes it --clauto-url, --clauto-parent and --clauto-data.
import { app, BrowserWindow, ipcMain, screen, session, shell } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

app.setName('Clauto widget');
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

/** Whether the mouse reaches the page here or goes through to what is under it. */
function interactive(on) {
  if (!win) return;
  // Linux can't forward the mouse while ignoring it; there the page sets the window's shape instead.
  if (!linux) win.setIgnoreMouseEvents(!on, { forward: true });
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
  wc.on('render-process-gone', () => setTimeout(() => win?.loadURL(url), 1000));
  // A page that reloads starts with the mouse going through again.
  wc.on('did-start-loading', () => interactive(false));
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
// Linux: the part of the strip the mouse reaches, in window coordinates.
handle('widget:region', (r) => {
  if (!linux || !r || ![r.x, r.y, r.width, r.height].every(Number.isFinite)) return;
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
