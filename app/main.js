// Clauto's desktop app. It runs the Clauto server (server/src/cli.ts, bundled by build.mjs) in a utility process
// and keeps it running, shows Clauto in its own window and the desktop widget (desktop/widget.js) as another, and
// stays in the tray when its window is closed, so phones and the widget keep reaching the server.
// The server asks for the windows over the utility process's message port (server/src/shell.ts).
import { app, BrowserWindow, Menu, Tray, dialog, nativeImage, nativeTheme, session, shell, utilityProcess } from 'electron';
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hideWidget, showWidget } from '../desktop/widget.js';
import { oldService, setStartsAtLogin, startAtLoginByDefault, startsAtLogin } from './startup.js';

const here = dirname(fileURLToPath(import.meta.url));
/** Run from the repository (`npm start` in app/) rather than installed. */
const dev = !app.isPackaged;
/** Clauto's files, where the server looks for the web UI and package.json (CLAUTO_ROOT: see repoRoot in server/src/service.ts). */
const root = dev ? join(here, '../..') : process.resourcesPath;
const serverScript = dev ? join(here, 'server.mjs') : join(process.resourcesPath, 'server/server.mjs');
/**
 * A development copy uses its own port and data folder, so it never meets an installed Clauto or the one
 * `npm run dev` runs. Installed, it is the same Clauto as `clauto serve`: port 4711 and the usual data folder.
 */
const port = Number(process.env.CLAUTO_PORT ?? (dev ? 4713 : 4711));
const dataDir = process.env.CLAUTO_DATA_DIR ?? (dev ? join(root, '.clauto-dev/app') : null);
const origin = `http://localhost:${port}`;
/** Started at login: stay in the tray until asked for the window. */
const hidden = process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAtLogin;

/** The server crashing this many times within RESTART_WINDOW_MS stops the restarts. */
const MAX_RESTARTS = 5;
const RESTART_WINDOW_MS = 60_000;
const UP_TIMEOUT_MS = 30_000;
const LOG_MAX = 1024 * 1024;

app.setName('Clauto');
if (dev) app.setPath('userData', join(dataDir, 'electron'));
// Windows shows notifications under this name; electron-builder registers the same id for the installed app.
if (process.platform === 'win32') app.setAppUserModelId(dev ? process.execPath : 'com.clauto.app');
if (!app.requestSingleInstanceLock()) app.exit(0);

function log(text) {
  if (dev) process.stdout.write(text);
  try {
    const file = join(app.getPath('userData'), 'server.log');
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {}
    if (size > LOG_MAX) writeFileSync(file, '');
    appendFileSync(file, text);
  } catch {
    // nowhere to keep it
  }
}

const sameOrigin = (to) => {
  try {
    return new URL(to).origin === origin;
  } catch {
    return false;
  }
};

/** Whether a Clauto server answers on the port. */
async function up() {
  try {
    return (await fetch(`http://127.0.0.1:${port}/api/auth/status`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The server

let server = null;
let quitting = false;
let crashes = [];

/** The bundled server's command line (server/src/cli.ts) with `args`, as a utility process that logs to server.log. */
function runServer(args, name) {
  const env = { ...process.env, CLAUTO_ROOT: root };
  if (dataDir) env.CLAUTO_DATA_DIR = dataDir;
  delete env.ELECTRON_RUN_AS_NODE;
  const child = utilityProcess.fork(serverScript, args, { cwd: root, env, stdio: 'pipe', serviceName: name });
  child.stdout?.on('data', (d) => log(d.toString()));
  child.stderr?.on('data', (d) => log(d.toString()));
  return child;
}

/**
 * The installed app replaces the background service `clauto install` set up: it removes the service and stops the
 * server it runs (`clauto uninstall-service`), so that it runs the server itself, and starts with the computer instead.
 */
async function takeOver() {
  const file = oldService();
  if (dev || !file) return;
  log(`[app] taking over from the background service in ${file}\n`);
  const child = runServer(['uninstall-service'], 'Clauto setup');
  await Promise.race([new Promise((r) => child.once('exit', r)), sleep(30_000).then(() => child.kill())]);
  const end = Date.now() + 10_000;
  while ((await up()) && Date.now() < end) await sleep(250);
}

function startServer() {
  const child = runServer(['serve', '--port', String(port)], 'Clauto server');
  server = child;
  child.on('message', fromServer);
  child.on('exit', (code) => {
    if (server === child) server = null;
    hideWidget();
    if (quitting) return;
    log(`[app] the server exited with code ${code}\n`);
    // Exit code 0 is a restart it asked for (an update); anything else is a crash, restarted unless it keeps crashing.
    if (code !== 0) {
      const now = Date.now();
      crashes = [...crashes.filter((t) => now - t < RESTART_WINDOW_MS), now];
      if (crashes.length >= MAX_RESTARTS) {
        dialog.showErrorBox('Clauto stopped', `The Clauto server keeps stopping (exit code ${code}). Its log is in:\n${join(app.getPath('userData'), 'server.log')}`);
        return;
      }
    }
    setTimeout(() => !quitting && startServer(), code === 0 ? 0 : 1000);
  });
}

/** What the server asks for (ToShell in server/src/shell.ts). */
function fromServer(m) {
  if (m?.type === 'show') showWindow();
  else if (m?.type === 'widget' && m.on && sameOrigin(m.url)) showWidget(m.url, { ready: () => server?.postMessage({ type: 'widget-ready' }), open: showWindow });
  else if (m?.type === 'widget' && !m.on) hideWidget();
}

// Clauto's window

let win = null;
const boundsFile = () => join(app.getPath('userData'), 'window.json');

function savedBounds() {
  try {
    const b = JSON.parse(readFileSync(boundsFile(), 'utf8'));
    return { width: b.width, height: b.height, x: b.x, y: b.y, maximized: b.maximized === true };
  } catch {
    return { width: 1280, height: 860, maximized: false };
  }
}
function saveBounds() {
  if (!win || win.isDestroyed()) return;
  try {
    writeFileSync(boundsFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch {
    // the size just isn't remembered
  }
}

function createWindow(show) {
  const { maximized, ...bounds } = savedBounds();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 360,
    minHeight: 480,
    title: 'Clauto',
    icon: icon(256),
    show: false,
    // The page's own background (theme-color in web/index.html), so nothing flashes white before it draws.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111110' : '#f5f5f2',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  if (!dev && process.platform !== 'darwin') win.removeMenu();
  if (maximized) win.maximize();
  win.once('ready-to-show', () => show && win.show());
  // Closing it leaves Clauto running in the tray; quitting is in the tray's menu.
  win.on('close', (e) => {
    saveBounds();
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  win.on('closed', () => (win = null));

  const wc = win.webContents;
  // Only Clauto's own pages in the window; everything else opens in the browser.
  wc.on('will-navigate', (e, to) => {
    if (sameOrigin(to)) return;
    e.preventDefault();
    if (/^https?:/.test(to)) void shell.openExternal(to);
  });
  wc.setWindowOpenHandler(({ url: to }) => {
    if (/^https?:/.test(to)) void shell.openExternal(to);
    return { action: 'deny' };
  });
  // The server not answering yet, or restarting: try again until it does.
  wc.on('did-fail-load', (_e, code, _desc, _url, mainFrame) => {
    if (mainFrame && code !== -3) setTimeout(() => win?.loadURL(`${origin}/`), 1000);
  });
  void win.loadURL(`${origin}/`);
}

function showWindow() {
  if (!win) return createWindow(true);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// The tray

let tray = null;
const iconFile = () => join(root, 'web/dist/icon-192.png');
/** Clauto's icon at `size` logical pixels, sharp on high-density screens too. */
function icon(size) {
  const full = nativeImage.createFromPath(iconFile());
  if (full.isEmpty()) return full;
  const out = nativeImage.createEmpty();
  for (const scale of [1, 2]) out.addRepresentation({ scaleFactor: scale, buffer: full.resize({ width: size * scale, height: size * scale, quality: 'best' }).toPNG() });
  return out;
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open Clauto', click: showWindow },
    { type: 'separator' },
    {
      label: 'Start at login',
      type: 'checkbox',
      checked: startsAtLogin(),
      click: (item) => {
        setStartsAtLogin(item.checked);
        tray.setContextMenu(trayMenu());
      },
    },
    { type: 'separator' },
    { label: 'Quit Clauto', click: () => app.quit() },
  ]);
}

function createTray() {
  tray = new Tray(icon(16));
  tray.setToolTip(dev ? 'Clauto (development)' : 'Clauto');
  tray.setContextMenu(trayMenu());
  // macOS opens the menu on a click; elsewhere a click opens the window.
  if (process.platform !== 'darwin') tray.on('click', showWindow);
}

// The app

app.on('second-instance', showWindow);
app.on('activate', showWindow);
// Closing the last window keeps the app, and the server, running.
app.on('window-all-closed', () => {});

// Quitting stops the server the way Ctrl+C would, so connected phones hear that it is going (see `serve` in
// server/src/cli.ts); one that doesn't stop in time is ended.
app.on('before-quit', (e) => {
  quitting = true;
  const child = server;
  if (!child) return;
  e.preventDefault();
  server = null;
  const timer = setTimeout(() => child.kill(), 3000);
  child.once('exit', () => {
    clearTimeout(timer);
    app.quit();
  });
  child.postMessage({ type: 'quit' });
});

app.whenReady().then(async () => {
  // Notifications for Clauto's own pages; nothing else (camera, location and the like) for anyone.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, done, details) =>
    done(sameOrigin(details.requestingUrl) && (perm === 'notifications' || perm === 'clipboard-sanitized-write')),
  );
  // Every start loads the build the server serves now: nothing kept from before an update, in the cache or an
  // offline copy, can stand in for it.
  await Promise.all([
    session.defaultSession.clearCache(),
    session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }),
  ]).catch(() => {});
  await takeOver();
  startAtLoginByDefault(join(app.getPath('userData'), 'startup.json'));
  createTray();
  // A Clauto still running on the port (`clauto serve` in a terminal) is used as it is, with its own widget.
  if (await up()) log(`[app] using the Clauto server already running on port ${port}\n`);
  else {
    startServer();
    const end = Date.now() + UP_TIMEOUT_MS;
    while (!(await up()) && Date.now() < end && server) await sleep(250);
  }
  createWindow(!hidden);
});
