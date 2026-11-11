// Clauto's own window: the web UI in a BrowserWindow, with its size remembered. Used by desktop/main.js (a window
// of its own, started by `clauto open`; one at a time, see its single-instance lock) and by Clauto's desktop app (app/).
import { app, BrowserWindow, nativeTheme, shell } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';

/**
 * On Wayland, a background process (the server answering the widget's Open button, or a CLI/launcher without a
 * focused surface) has no activation token, or only a `_TIME0` token that Mutter refuses. Register a startup
 * notification ID with the compositor via `gtk_shell1.notify_launch` before `requestSingleInstanceLock()` forwards
 * `XDG_ACTIVATION_TOKEN` to the running window, so Mutter raises and focuses the existing window in place.
 */
export function ensureActivationToken() {
  if (process.platform !== 'linux') return Promise.resolve();
  const cur = process.env.XDG_ACTIVATION_TOKEN || process.env.DESKTOP_STARTUP_ID || '';
  const runtime = process.env.XDG_RUNTIME_DIR;
  const display = process.env.WAYLAND_DISPLAY || 'wayland-0';
  if (!runtime) return Promise.resolve();

  const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n >>> 0, 0);
    return b;
  };
  const str = (s) => {
    const raw = Buffer.from(s + '\0', 'utf8');
    const pad = (4 - (raw.length & 3)) & 3;
    return Buffer.concat([u32(raw.length), raw, Buffer.alloc(pad)]);
  };
  const msg = (obj, op, ...parts) => {
    const body = Buffer.concat(parts);
    const hdr = Buffer.alloc(8);
    hdr.writeUInt32LE(obj, 0);
    hdr.writeUInt32LE(((body.length + 8) << 16) | op, 4);
    return Buffer.concat([hdr, body]);
  };

  return new Promise((resolve) => {
    const token = cur && !cur.endsWith('_TIME0') ? cur : `clauto-${process.pid}-${Date.now()}`;
    const sock = net.createConnection(join(runtime, display));
    const done = (ok) => {
      clearTimeout(timer);
      sock.destroy();
      if (ok) {
        process.env.XDG_ACTIVATION_TOKEN = token;
        process.env.DESKTOP_STARTUP_ID = token;
      }
      resolve();
    };
    const timer = setTimeout(() => done(false), 200);
    sock.on('error', () => done(false));
    sock.on('connect', () => {
      sock.write(Buffer.concat([msg(1, 1, u32(2)), msg(1, 0, u32(3))]));
    });
    let buf = Buffer.alloc(0);
    let shellName = 0;
    let shellVer = 0;
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 8) {
        const obj = buf.readUInt32LE(0);
        const word = buf.readUInt32LE(4);
        const size = word >>> 16;
        const op = word & 0xffff;
        if ( size < 8 || buf.length < size) break;
        const payload = buf.subarray(8, size);
        buf = buf.subarray(size);
        if (obj === 2 && op === 0) {
          const name = payload.readUInt32LE(0);
          const slen = payload.readUInt32LE(4);
          const iface = payload.subarray(8, 8 + slen - 1).toString('utf8');
          const pad = (4 - (slen & 3)) & 3;
          const ver = payload.readUInt32LE(8 + slen + pad);
          if (iface === 'gtk_shell1' && ver >= 3) {
            shellName = name;
            shellVer = Math.min(ver, 3);
          }
        } else if (obj === 3 && op === 0) {
          if (!shellName) return done(false);
          sock.write(
            Buffer.concat([
              msg(2, 0, u32(shellName), str('gtk_shell1'), u32(shellVer), u32(4)),
              msg(4, 3, str(token)),
              msg(1, 0, u32(5)),
            ]),
          );
        } else if (obj === 5 && op === 0) {
          sock.write(msg(1, 0, u32(6)));
        } else if (obj === 6 && op === 0) {
          return done(true);
        }
      }
    });
  });
}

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
    return w;
  }

  return { ensure, show, get: () => (win && !win.isDestroyed() ? win : null) };
}
