// Clauto's desktop pieces on their own, which a Clauto server on this computer starts (server/src/widget.ts,
// server/src/appWindow.ts), passing --clauto-url, --clauto-data and, for the widget, --clauto-parent. By default
// it is the widget window (widget.js). With --clauto-mode=window it is Clauto's own window (window.js), one at
// a time: starting it again raises the one that is open. Clauto's desktop app (app/) shows the same windows itself.
import { app, nativeImage, session } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const windowMode = arg('clauto-mode') === 'window';
const url = arg('clauto-url') ?? (windowMode ? 'http://localhost:4711' : 'http://localhost:4711/#/widget');
const parent = Number(arg('clauto-parent'));
const data = arg('clauto-data');

/** What the server waits for to call the widget running (READY in server/src/widget.ts). */
const READY = 'clauto-widget: ready';

if (windowMode) {
  // The name and desktop file name are what a Wayland window's app id and an X11 window's class come from, so the
  // desktop matches the window to Clauto's launcher entry (StartupWMClass=clauto there). Before the app is ready.
  app.setName('Clauto');
  app.setDesktopName('clauto.desktop');
} else {
  app.setName('Clauto widget');
}
// Its own profile and saved place next to Clauto's data, so a development copy never meets the installed one, and
// the window's single-instance lock is not the widget's.
if (data) {
  mkdirSync(data, { recursive: true });
  app.setPath('userData', data);
}
if (windowMode) {
  const { ensureActivationToken } = await import('./window.js');
  await ensureActivationToken();
}
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
  process.exit(0);
}

/** Clauto's icon from the repository's web build, or an empty image (the window then has the system's default). */
function icon() {
  for (const file of ['../web/dist/icon-192.png', '../web/public/icon-512.png']) {
    const path = join(here, file);
    if (existsSync(path)) {
      const img = nativeImage.createFromPath(path);
      if (!img.isEmpty()) return img;
    }
  }
  return nativeImage.createEmpty();
}

// Every start loads the build the server serves now: nothing kept from before an update, in the browser's
// cache or an offline copy, can stand in for it.
const freshStart = () =>
  Promise.all([
    session.defaultSession.clearCache(),
    session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }),
  ]).catch(() => {});

if (windowMode) {
  // Not imported unless needed: widget.js sets process-wide Chromium switches as it loads.
  const { mainWindow } = await import('./window.js');
  const origin = new URL(url).origin;
  const window = mainWindow({ origin, url: `${origin}/?win=app`, icon: icon() });
  app.on('second-instance', () => window.show());
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    // Notifications for Clauto's own pages; nothing else (camera, location and the like) for anyone.
    session.defaultSession.setPermissionRequestHandler((_wc, perm, done, details) => {
      let own = false;
      try {
        own = new URL(details.requestingUrl).origin === origin;
      } catch {}
      done(own && (perm === 'notifications' || perm === 'clipboard-sanitized-write'));
    });
    await freshStart();
    window.ensure(true);
  });
} else {
  const { showWidget } = await import('./widget.js');
  app.whenReady().then(async () => {
    app.dock?.hide();
    // The page needs nothing: no camera, notifications or the like.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, done) => done(false));
    await freshStart();
    showWidget(url, { ready: () => console.log(READY) });
  });
  app.on('window-all-closed', () => app.quit());

  // The server stops this app when it exits, but a crash on Windows leaves children running: go once it is gone,
  // soon, as the next server's widget can't start while this one is still there.
  if (parent > 0) {
    setInterval(() => {
      try {
        process.kill(parent, 0);
      } catch (e) {
        if (e.code === 'ESRCH') app.quit();
      }
    }, 2000);
  }
}
