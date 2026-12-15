// Clauto's desktop widget window: a frameless, see-through strip down one side of the screen, showing the web UI's
// #/widget page. It is above ordinary windows and under everything that wants to be above those: full-screen apps and
// games, and always-on-top windows. Used by desktop/main.js (the widget on its own, which a Clauto server starts and
// stops: server/src/widget.ts) and by Clauto's desktop app (app/), where it is one of the app's windows.
import { app, BrowserWindow, ipcMain, powerMonitor, screen, shell } from 'electron';
import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleOf, windowsDesktop } from './windows.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The window is a see-through strip down one side of the screen, as tall as the screen and wide enough
 * for the open panel. The page draws the widget in it and the mouse goes through everywhere else, so
 * opening, closing and sliding along the edge never move or resize the window.
 */
const STRIP = 340;
const linux = process.platform === 'linux';
const windows = process.platform === 'win32';
/**
 * Above ordinary windows and no higher: never raised again once it shows, so a window that asks to be on top later
 * is. On Windows it is also put under the ones that were there before it (see stepAside). The lowest of Electron's levels.
 */
const LEVEL = 'floating';
/**
 * Linux: the desktops whose window manager keeps a dock (a panel, such as the widget is one) above ordinary windows and
 * puts it under a full-screen one, whether that is an X11 window or a Wayland one, which an X11 window like this can't
 * see. "Always on top" must not be asked for as well: GNOME and Xfce then leave it above full-screen windows. Others,
 * the tiling ones most of all, give a dock a place of its own: there it is a toolbar that is always on top.
 */
const dock = linux && /gnome|unity|ubuntu|kde|xfce|cinnamon|mate|budgie|pantheon|lxqt|lxde|deepin/i.test(process.env.XDG_CURRENT_DESKTOP ?? '');
/** Windows: a screen a full-screen app left is free once it has been for this long (one can drop out of it for a moment). */
const FREE_MS = 500;
/** Under other always-on-top windows, looked after this often. */
const SINK_MS = 2000;
/** How often the cursor is looked up (see follow): often while it moves or is within NEAR_PX of the widget, seldom otherwise. */
const NEAR_MS = 30;
const FAR_MS = 120;
const NEAR_PX = 240;
/** Linux: moved within this long, the cursor did come to the widget (see noteCursor). */
const CAME_MS = 3 * FAR_MS;
/** The page says it is alive every second; checked every WATCH_MS, a page quiet for STUCK_MS is asked, and given HUNG_MS to answer. */
const WATCH_MS = 2000;
const STUCK_MS = 8000;
const HUNG_MS = 4000;
/** Drawing no frame this long while it says it is alive, the page is reloaded; not more often than REDRAW_GAP_MS. */
const FRAMES_MS = 12_000;
const REDRAW_GAP_MS = 60_000;
/** The same for a page that draws nothing while someone points at it, which is worth a reload sooner. */
const WAITING_GAP_MS = 10_000;
/** What the page reported going wrong, kept next to its saved place to find out later why it stopped. */
const LOG_MAX = 256 * 1024;
/**
 * Clicks that went missing on their way to the page (widget:missed): a second within MISSED_MS, and the window is made
 * anew, as turning the widget off and on did; not again for ANEW_GAP_MS, in case that doesn't help.
 */
const MISSED_MS = 2 * 60_000;
const ANEW_GAP_MS = 10 * 60_000;

// Windows: Chromium stops drawing a window it takes to be covered by others, and its guess goes wrong for a
// see-through window that lets the mouse through: the widget kept running but its picture froze, and with no
// frames its animations and drags never moved. It is always on top, so it is never covered: draw it always.
// Switches only count before the app is ready, so they are set as this module loads.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

/** The page it shows, and what to do once it shows and when it asks to open Clauto (see showWidget). */
let url = '';
let origin = '';
let onReady = () => {};
let onOpen = () => {};

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const placeFile = () => join(app.getPath('userData'), 'widget.json');

/** Which side of which screen it is docked to, and how far down (a share of the screen's height, so it survives a resolution change). */
let place = { edge: 'right', ratio: 0.6, display: null };
function load() {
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
  // A widget being dragged away from the edge stays where the pointer holds it; it docks when let go.
  if (!loose) win.setBounds(bounds());
  win.webContents.send('widget:layout', layout());
}
/** Linux: a 1x1 shape, so the strip passes every click through until the page says where the widget is (an empty shape would mean the whole window). */
function noShape() {
  if (linux && win && !win.isDestroyed()) win.setShape([{ x: 0, y: 0, width: 1, height: 1 }]);
}

/**
 * Windows: step aside for a full-screen app or game on this screen, and stay under other always-on-top windows
 * (windows.js). Hidden rather than only see-through: a game then has the screen to itself, with nothing for Windows
 * to draw over its picture, and neither a click nor a cursor that drifts to the edge can reach the widget.
 */
let os = null;
let aside = false;
let freeSince = 0;
let sunkAt = 0;
function stepAside() {
  if (!os || !win || win.isDestroyed() || loose || held) return;
  try {
    const hwnd = handleOf(win);
    const now = Date.now();
    if (os.covered(hwnd)) {
      freeSince = 0;
      if (aside) return;
      aside = true;
      inside = null;
      interactive(false);
      win.webContents.send('widget:cursor', null);
      win.hide();
      return;
    }
    if (aside) {
      freeSince ||= now;
      if (now - freeSince < FREE_MS) return;
      aside = false;
      // It drew nothing while it was hidden, on purpose: the watch starts over.
      aliveAt = now;
      beat = { hidden: false, frameAt: 0 };
      win.showInactive();
      sunkAt = 0;
    }
    if (now - sunkAt < SINK_MS) return;
    sunkAt = now;
    os.sink(hwnd);
  } catch (e) {
    log(`the other windows can't be read: ${e?.message ?? e}`);
    os = null;
    if (aside) win.showInactive();
    aside = false;
  }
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
  if (!win || win.isDestroyed()) return;
  ignoring = !on;
  // On Linux the window has the widget's shape instead, and the mouse goes through everywhere else by itself.
  if (!linux) win.setIgnoreMouseEvents(!on);
}

/**
 * Windows and macOS: where the cursor is, looked up here and told to the page while it is over the widget
 * (widget:cursor), and once more, as null, when it has left. The page then asks for the mouse (widget:interactive);
 * it is let go of here, so a busy or stuck page never keeps the mouse from what is under the strip.
 *
 * Electron can forward the mouse to a window that lets it through, but on Windows it does so with a system-wide
 * hook, which Windows drops without a word when this app is slow to answer it, and which a reloaded page can lose:
 * the widget then never saw the mouse again, and stood there frozen. Asking where the cursor is can't be lost.
 */
let region = null;
let inside = null;
/** A button is down on the widget: it keeps the mouse wherever the drag goes. */
let held = false;
let cursorTimer = null;
function follow() {
  clearTimeout(cursorTimer);
  stepAside();
  const moved = noteCursor();
  cursorTimer = setTimeout(follow, !linux && (lookForCursor() || moved) ? NEAR_MS : FAR_MS);
}
/**
 * Where the cursor is, and since when. On Linux that is only where this window's own mouse events last had it, which
 * is enough for what it is needed for there: telling whether such an event is true. Under Wayland, X only knows the
 * cursor while it is over an X11 window, and takes it to be where it left the last one. When the widget appears, or
 * takes another shape, at that place, X says the cursor entered it, and never that it left. A cursor that did come
 * has only just moved there (widget:came).
 */
let cursor = { x: NaN, y: NaN, since: 0 };
/** Look it up; whether it moved since the last time. */
function noteCursor() {
  const p = screen.getCursorScreenPoint();
  if (p.x === cursor.x && p.y === cursor.y) return false;
  cursor = { x: p.x, y: p.y, since: Date.now() };
  return true;
}
/** Whether the cursor is close enough to the widget to look again soon. */
function lookForCursor() {
  if (!win || win.isDestroyed() || !region || aside) return false;
  if (loose || held) return true;
  const b = win.getBounds();
  const x = cursor.x - b.x;
  const y = cursor.y - b.y;
  const off = Math.max(region.x - x, x - (region.x + region.width - 1), region.y - y, y - (region.y + region.height - 1));
  if (off <= 0 && !elsewhere()) {
    // Once the page has the mouse, it sees it move by itself.
    if (ignoring && !(inside && inside.x === x && inside.y === y)) win.webContents.send('widget:cursor', { x, y });
    inside = { x, y };
  } else if (inside || !ignoring) {
    inside = null;
    interactive(false);
    win.webContents.send('widget:cursor', null);
  }
  return off < NEAR_PX;
}

/**
 * Windows: the cursor is at the widget's place, but no one is pointing at the widget. A game that aims with the mouse
 * hides the cursor, which still drifts to the edges; and an always-on-top window may cover the widget there.
 */
function elsewhere() {
  try {
    return os?.elsewhere(handleOf(win)) ?? false;
  } catch {
    return false;
  }
}

let logged = { line: '', at: 0 };
function log(line) {
  // An error that comes back every second is worth one line a minute.
  if (line === logged.line && Date.now() - logged.at < 60_000) return;
  logged = { line, at: Date.now() };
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
let watchedAt = 0;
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
  // This clock itself stood still (the computer was busy or asleep), and the page with it: give it time to say so again.
  const late = now - watchedAt > 3 * WATCH_MS;
  watchedAt = now;
  if (late || aside) {
    aliveAt = now;
    if (beat.frameAt) beat.frameAt = now;
    return;
  }
  const present = powerMonitor.getSystemIdleState(60) === 'active';
  // Shown on the screen but drawing nothing (or taken for hidden): at most once a minute, in case reloading doesn't help.
  if (now - aliveAt < STUCK_MS) {
    if (present && now - reloadedAt > REDRAW_GAP_MS && (beat.hidden || (beat.frameAt && now - beat.frameAt > FRAMES_MS)))
      reload(beat.hidden ? 'the page took itself for hidden' : `no frame drawn for ${Math.round((now - beat.frameAt) / 1000)}s`);
    return;
  }
  checking = true;
  try {
    const wc = win.webContents;
    const hidden = await Promise.race([wc.executeJavaScript('document.hidden', true), new Promise((r) => setTimeout(() => r('hung'), HUNG_MS))]);
    if (hidden === 'hung') {
      log('the page stopped answering');
      // Before this clock's next turn, which would take the page that replaces it for the one that hung.
      watching = false;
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

/**
 * Whether anyone is at the computer, told to the page as it changes (widget:away) while it wants to know: with nobody
 * there it takes itself off an OLED screen. Electron knows how long the mouse and keyboard were left alone, except under Wayland,
 * where it only hears of X11 windows: GNOME is asked itself there, and elsewhere someone is taken to be there.
 */
const AWAY_MS = 3 * 60_000;
const AWAY_LOOK_MS = 1000;
/** GNOME is asked by starting a program: less often, and not before they could have been away long enough. */
const AWAY_ASK_MS = 2000;
const wayland = linux && !!process.env.WAYLAND_DISPLAY;
const gnome = wayland && /gnome|unity|ubuntu/i.test(process.env.XDG_CURRENT_DESKTOP ?? '');
let away = false;
let wanted = false;
let looking = false;
let askAgainAt = 0;
const idleMs = () => {
  if (!wayland) return powerMonitor.getSystemIdleTime() * 1000;
  if (!gnome) return 0;
  const args = ['call', '--session', '--dest', 'org.gnome.Mutter.IdleMonitor', '--object-path', '/org/gnome/Mutter/IdleMonitor/Core', '--method', 'org.gnome.Mutter.IdleMonitor.GetIdletime'];
  return new Promise((res) => execFile('gdbus', args, { timeout: 3000 }, (err, out) => res(err ? 0 : Number(/uint64 (\d+)/.exec(out)?.[1] ?? 0))));
};
async function lookForSomeone() {
  if (!wanted || looking || !win || win.isDestroyed() || Date.now() < askAgainAt) return;
  looking = true;
  try {
    const idle = await idleMs();
    const now = idle >= AWAY_MS;
    askAgainAt = wayland ? Date.now() + (now ? AWAY_ASK_MS : Math.max(AWAY_MS - idle, AWAY_ASK_MS)) : 0;
    if (now === away || !wanted) return;
    away = now;
    if (win && !win.isDestroyed()) win.webContents.send('widget:away', away);
  } finally {
    looking = false;
  }
}

/** The window's clocks (watch the page, look whether anyone is there; follow has its own), running only while there is a window. */
let timers = [];
function stopClocks() {
  for (const t of timers) clearInterval(t);
  timers = [];
  clearTimeout(cursorTimer);
}
function create() {
  win = new BrowserWindow({
    ...bounds(),
    title: 'Clauto widget',
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: !dock,
    skipTaskbar: true,
    // Never takes the focus, so clicking it doesn't pull you out of a game or what you are typing in. On Linux
    // (X11) a window made unfocusable from the start loses its always-on-top: it is made so once it shows.
    focusable: linux,
    // Kept out of Alt+Tab and the taskbar. On Linux skipTaskbar alone doesn't reach the window manager (it is asked
    // before the window is mapped), so GNOME listed the widget as a window of its own in Alt+Tab, the dash and the
    // overview; a toolbar or dock window is left out of those from the start.
    ...(dock ? { type: 'dock' } : windows || linux ? { type: 'toolbar' } : {}),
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
  if (!dock) win.setAlwaysOnTop(true, LEVEL);
  noShape();
  // macOS: on every desktop, but not over a full-screen app, which has one of its own.
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
  interactive(false);
  aside = false;
  sunkAt = 0;
  win.once('ready-to-show', () => {
    win.showInactive();
    if (linux) win.setFocusable(false);
    onReady();
  });

  const wc = win.webContents;
  // A window made anew (anew) leaves this one behind: what is said of it no longer counts.
  const w = win;
  const mine = () => win === w;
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
    if (mainFrame && code !== -3) setTimeout(() => mine() && win?.loadURL(url), 3000);
  });
  wc.on('render-process-gone', (_e, d) => {
    if (!mine()) return;
    log(`the page's process ended: ${d?.reason ?? 'unknown'}`);
    watching = false;
    // Until it is back there is no widget to point at, and nothing that would let go of the mouse.
    region = null;
    interactive(false);
    setTimeout(() => win?.loadURL(url), 1000);
  });
  wc.on('unresponsive', () => {
    if (!mine()) return;
    log('the page is not responding');
    watching = false;
    wc.forcefullyCrashRenderer();
  });
  wc.on('console-message', (e) => {
    if (e.level !== 'error' || !mine()) return;
    log(`page error: ${e.message}${e.sourceId ? ` (${e.sourceId}:${e.lineNumber})` : ''}`);
    // An error nothing caught can leave part of the page standing still while the rest runs on: start it afresh.
    if (/^Uncaught (?!\(in promise\))/.test(e.message) && Date.now() - reloadedAt > REDRAW_GAP_MS) reload('its script failed');
  });
  // A page that reloads starts with the mouse going through again, and is watched once it says it is alive.
  wc.on('did-start-loading', () => {
    if (!mine()) return;
    interactive(false);
    noShape();
    watching = false;
    beat = { hidden: false, frameAt: 0 };
    region = null;
    inside = null;
    held = false;
    wanted = false;
    away = false;
    // Carried around loose as it reloads, nothing would bring it back to the edge.
    if (loose) {
      loose = false;
      win?.setBounds(bounds());
    }
  });
  w.on('closed', () => {
    if (!mine()) return;
    win = null;
    stopClocks();
  });
  stopClocks();
  watchedAt = Date.now();
  timers = [setInterval(() => void watch(), WATCH_MS), setInterval(() => void lookForSomeone(), AWAY_LOOK_MS)];
  follow();
  void win.loadURL(url);
}

// Calls from the page (preload.cjs), answered only for Clauto's own page.
const handle = (channel, fn) =>
  ipcMain.handle(channel, (e, ...args) => {
    if (!win || e.sender !== win.webContents || !sameOrigin(e.senderFrame?.url ?? '')) return null;
    return fn(...args);
  });
handle('widget:layout', layout);
handle('widget:away', (on) => {
  wanted = on === true;
  if (!wanted) away = false;
  askAgainAt = 0;
  return away;
});
handle('widget:interactive', (on) => interactive(on === true));
// Whether the cursor has only just come to where it is (noteCursor).
handle('widget:came', () => {
  if (!linux) return true;
  noteCursor();
  return Date.now() - cursor.since < CAME_MS;
});
// A press on the widget, until it is let go.
handle('widget:hold', (on) => {
  held = on === true;
  if (held) interactive(true);
});
// A click that never reached the page whole (web/src/components/widget/press.ts). The page has already opened the
// widget; a window that keeps losing them is made anew.
let missedAt = 0;
let anewAt = 0;
handle('widget:missed', (why, lost) => {
  log(`a click went missing: ${String(why).slice(0, 200)}`);
  if (lost !== true) return;
  const now = Date.now();
  const again = now - missedAt < MISSED_MS;
  missedAt = now;
  if (!again || now - anewAt < ANEW_GAP_MS) return;
  anewAt = now;
  missedAt = 0;
  log('making the window anew: clicks keep going missing');
  // Once this call is answered: the page asking is in the window that goes.
  setTimeout(anew, 0);
});
handle('widget:alive', (b) => {
  aliveAt = Date.now();
  watching = true;
  beat = { hidden: b?.hidden === true, frameAt: Number.isFinite(b?.frameAt) ? b.frameAt : 0 };
  // Someone is pointing at it and nothing moves on the screen: no need to wait for the watch.
  if (b?.waiting === true && Date.now() - reloadedAt > WAITING_GAP_MS) reload('nothing was drawn while it was pointed at');
});
// The part of the strip the mouse reaches, in window coordinates: on Linux the window's shape, elsewhere where
// the cursor is looked for (follow).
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
// Let go at (x, y), the widget's middle on the screen: join the nearer side of the screen under it, at that height.
handle('widget:dock', (x, y) => {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const d = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) });
  const a = d.workArea;
  place = { edge: x < a.x + a.width / 2 ? 'left' : 'right', ratio: clamp((y - a.y) / a.height, 0, 1), display: d.id };
  save();
  loose = false;
  const b = bounds();
  win.setBounds(b);
  return { ...layout(), x: b.x, y: b.y };
});
handle('widget:open', () => onOpen());

let started = false;
/** Once, after the app is ready: follow the screens and watch the page. */
function setup() {
  if (started) return;
  started = true;
  load();
  if (windows) {
    windowsDesktop().then(
      (d) => (os = d),
      (e) => log(`it can't step aside for full-screen apps: ${String(e?.message ?? e).split('\n')[0]}`),
    );
  }
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, apply);
  // The graphics process restarting, or the computer waking, can leave a see-through window showing an old
  // picture: draw the page afresh.
  app.on('child-process-gone', (_e, d) => {
    if (d.type === 'GPU') reload(`the graphics process ended: ${d.reason}`);
  });
  powerMonitor.on('resume', () => reload('the computer woke up'));
  // Behind the lock screen nothing was drawn; what comes back may be an old picture.
  powerMonitor.on('unlock-screen', () => win?.webContents.invalidate());
}

/**
 * Show the widget with the page at `to` (once the app is ready). `ready`: called once its window shows.
 * `open`: what its "Open Clauto" does (by default, Clauto in the browser). Showing it again moves it to `to`.
 */
export function showWidget(to, { ready = () => {}, open } = {}) {
  setup();
  url = to;
  origin = new URL(to).origin;
  onReady = ready;
  onOpen = open ?? (() => void shell.openExternal(`${origin}/`));
  if (win) void win.loadURL(url);
  else create();
}

/**
 * A new window in place of this one, as turning the widget off and on gives: made before this one goes, as with no
 * window at all the app would quit.
 */
function anew() {
  const old = win;
  if (!old || old.isDestroyed()) return;
  loose = false;
  create();
  old.destroy();
}

export function hideWidget() {
  stopClocks();
  loose = false;
  win?.destroy();
  win = null;
}
