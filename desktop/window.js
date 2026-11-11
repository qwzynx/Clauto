// Clauto's own window: the web UI in a BrowserWindow, with its size remembered. Used by desktop/main.js (a window
// of its own, started by `clauto open`; one at a time, see its single-instance lock) and by Clauto's desktop app (app/).
import { app, BrowserWindow, nativeTheme, shell } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const linux = process.platform === 'linux';

/**
 * Clauto's window for the page at `url` (which has the `?win=app` marker the page reports itself by) on `origin`.
 * `hideOnClose`: closing hides it (the desktop app stays in the tray) instead of closing it. `isQuitting`: whether
 * the app is going away, when closing must close. `icon`: the window's icon (a nativeImage or a path).
 * Returns `ensure(show)`: the window, made if there is none yet (shown when `show`; one already there is left as
 * it is); `show()`: ensure it and bring it to the front; `get()`: the window, or null.
 */
export function mainWindow({ origin, url, icon, dev = false, hideOnClose = false, isQuitting = () => false }) {
  let win = null;
  const boundsFile = () => join(app.getPath('userData'), 'window.json');

  const sameOrigin = (to) => {
    try {
      return new URL(to).origin === origin;
    } catch {
      return false;
    }
  };
  const external = (to) => {
    if (/^https?:/.test(to)) void shell.openExternal(to);
  };

  function savedBounds() {
    try {
      const b = JSON.parse(readFileSync(boundsFile(), 'utf8'));
      return { width: b.width, height: b.height, x: b.x, y: b.y, maximized: b.maximized === true };
    } catch {
      return { width: 1280, height: 860, maximized: false };
    }
  }
  function saveBounds(w) {
    if (w.isDestroyed()) return;
    try {
      writeFileSync(boundsFile(), JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() }));
    } catch {
      // the size just isn't remembered
    }
  }

  function create(show) {
    const { maximized, ...bounds } = savedBounds();
    const w = new BrowserWindow({
      ...bounds,
      minWidth: 360,
      minHeight: 480,
      title: 'Clauto',
      icon,
      show: false,
      // The page's own background (theme-color in web/index.html), so nothing flashes white before it draws.
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#111110' : '#f5f5f2',
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
    });
    win = w;
    if (!dev && process.platform !== 'darwin') w.removeMenu();
    if (maximized) w.maximize();
    w.once('ready-to-show', () => show && w.show());
    w.on('close', (e) => {
      saveBounds(w);
      if (!hideOnClose || isQuitting()) return;
      e.preventDefault();
      w.hide();
    });
    w.on('closed', () => {
      if (win === w) win = null;
    });

    const wc = w.webContents;
    // Only Clauto's own pages in the window; everything else opens in the browser.
    wc.on('will-navigate', (e, to) => {
      if (sameOrigin(to)) return;
      e.preventDefault();
      external(to);
    });
    wc.setWindowOpenHandler(({ url: to }) => {
      if (sameOrigin(to)) void w.loadURL(to);
      else external(to);
      return { action: 'deny' };
    });
    // The server not answering yet, or restarting: try again until it does, at the address that failed.
    wc.on('did-fail-load', (_e, code, _desc, failed, mainFrame) => {
      if (mainFrame && code !== -3) setTimeout(() => !w.isDestroyed() && void w.loadURL(failed || url), 1000);
    });
    void w.loadURL(url);
    return w;
  }

  function ensure(show = false) {
    if (win && !win.isDestroyed()) return win;
    return create(show);
  }

  function show() {
    const w = ensure(true);
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    // Best effort: a Wayland or X11 window can't raise itself without an activation token from whoever asked
    // for it. A window that has just been mapped normally gets the focus; one that stays behind is unmapped
    // and mapped again once, which many desktops treat as a request to show it.
    if (linux)
      setTimeout(() => {
        if (!w.isDestroyed() && !w.isFocused()) {
          w.hide();
          w.show();
        }
      }, 250);
    return w;
  }

  return { ensure, show, get: () => (win && !win.isDestroyed() ? win : null) };
}
