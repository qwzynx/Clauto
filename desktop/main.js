// Clauto's desktop widget: one small frameless window, always on top, docked to the side of a screen.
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
/** Folded: just the circle, with room for its shadow. Open: the panel, as tall as the page asks. */
const SIZE = 56;
const WIDE = 304;
const MAX_HEIGHT = 640;
/** Gap to the edge of the screen. */
const MARGIN = 4;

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
let open = false;
let height = SIZE;

function area() {
  return (screen.getAllDisplays().find((d) => d.id === place.display) ?? screen.getPrimaryDisplay()).workArea;
}

/** Where the window goes: against its edge, the circle where it was docked, the open panel kept on the screen. */
function bounds() {
  const a = area();
  const width = open ? WIDE : SIZE;
  const h = open ? clamp(height, SIZE, Math.min(MAX_HEIGHT, a.height - 2 * MARGIN)) : SIZE;
  const x = place.edge === 'left' ? a.x + MARGIN : a.x + a.width - width - MARGIN;
  const top = a.y + place.ratio * a.height - SIZE / 2;
  const y = clamp(top, a.y + MARGIN, a.y + a.height - h - MARGIN);
  return { x: Math.round(x), y: Math.round(y), width, height: Math.round(h) };
}

const apply = () => win?.setBounds(bounds());
const sameOrigin = (to) => {
  try {
    return new URL(to).origin === origin;
  } catch {
    return false;
  }
};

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
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Showing never takes the focus from what the person is doing.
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
  win.on('closed', () => (win = null));
  void win.loadURL(url);
}

// Calls from the page (preload.cjs), answered only for Clauto's own page.
const handle = (channel, fn) =>
  ipcMain.handle(channel, (e, ...args) => {
    if (!win || e.sender !== win.webContents || !sameOrigin(e.senderFrame?.url ?? '')) return null;
    return fn(...args);
  });
handle('widget:expand', (h) => {
  open = true;
  height = Number.isFinite(h) ? h : height;
  apply();
  return place.edge;
});
handle('widget:collapse', () => {
  open = false;
  apply();
  return place.edge;
});
// While dragging: the folded circle follows the pointer. A fixed size, so crossing screens with another scale can't stretch it.
handle('widget:move', (x, y) => {
  if (open || !Number.isFinite(x) || !Number.isFinite(y)) return place.edge;
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: SIZE, height: SIZE });
  return place.edge;
});
// Let go: snap to the nearer side of the screen it is over, and remember that.
handle('widget:dock', () => {
  const b = win.getBounds();
  const c = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  const d = screen.getDisplayNearestPoint(c);
  const a = d.workArea;
  place = { edge: c.x < a.x + a.width / 2 ? 'left' : 'right', ratio: clamp((c.y - a.y) / a.height, 0, 1), display: d.id };
  save();
  apply();
  return place.edge;
});
handle('widget:open', () => shell.openExternal(`${origin}/`));

app.whenReady().then(() => {
  app.dock?.hide();
  // The page needs nothing: no camera, notifications or the like.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, done) => done(false));
  create();
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, apply);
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
