import type { AppState, BoardEvent, Preview, Provider, PushEvent, RefineJob, RunSummary, ShipJob, TerminalSession } from '../../../shared/types.ts';
import { a11y } from './a11y.svelte.ts';

/** One button on a toast ("Undo"). The toast closes once it has run. */
export interface ToastAction {
  label: string;
  run: () => void | Promise<void>;
}

export interface Toast {
  id: number;
  level: 'info' | 'warn' | 'error';
  title: string;
  body: string;
  action?: ToastAction;
  /** Total lifetime in ms (5s, errors 9s; longer or 0 = until closed, per Settings › Accessibility). */
  ttl: number;
  /** True while the pointer or focus is on it: the lifetime is on hold. */
  paused: boolean;
}

export interface LogLine {
  line: string;
  kind: 'text' | 'tool' | 'info' | 'error';
  /** When a streamed line arrived (ms); lines read back from a stored log have none. */
  at?: number;
}

export type Link = 'live' | 'reconnecting' | 'offline';

/** Global reactive state, fed by the server's event stream. */
export const app = $state({
  state: null as AppState | null,
  /** The event stream is open right now (raw; the UI should read `link`). */
  connected: false,
  /** Debounced connection health: 'reconnecting' after 1.5s without a stream, 'offline' after 15s. */
  link: 'live' as Link,
  /** When the last stream message arrived (ms), null before the first. */
  lastMessageAt: null as number | null,
  auth: { needed: false, pinSet: true },
  toasts: [] as Toast[],
  logs: {} as Record<number, LogLine[]>,
  /** How many of a run's oldest lines were trimmed off app.logs[id]: line i of that array is line logBase[id] + i of the run. */
  logBase: {} as Record<number, number>,
  finished: {} as Record<number, RunSummary>,
  lastBoardEvent: null as BoardEvent | null,
  /** Newest first: the last 10 from /api/history, then every live `board` event (max 30), projectName filled. */
  recentEvents: [] as BoardEvent[],
  /** Latest merge-and-push job per project. */
  ship: {} as Record<number, ShipJob>,
  /** Latest follow-up prompt on a card branch, per project. */
  refine: {} as Record<number, RefineJob>,
  /** Shells the in-app terminal is running, as last pushed; null until the server says (see lib/terminal.svelte.ts). */
  terminals: null as TerminalSession[] | null,
  now: Date.now(),
  /** The start of the current minute: changes once a minute. Screens that derive "today" or a period from the time read this, so they do not recompute every second. */
  minute: Math.floor(Date.now() / 60000) * 60000,
  /** How many runs have finished since the page opened (app.finished is capped, so its size stops changing). Refetch on it. */
  runsDone: 0,
});

// Clauto's own desktop window is opened at /?win=app. Remember that for this tab (a reload keeps it) and take the
// parameter off the address; the event stream tells the server, which then raises this window instead of opening another.
const APP_WIN_KEY = 'clauto.win';
let appWindow = false;
try {
  if (new URLSearchParams(location.search).get('win') === 'app') {
    try {
      sessionStorage.setItem(APP_WIN_KEY, '1');
    } catch {
      // storage blocked: the marker lasts until this page is reloaded
    }
    appWindow = true;
    const url = new URL(location.href);
    url.searchParams.delete('win');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  } else appWindow = sessionStorage.getItem(APP_WIN_KEY) === '1';
} catch {
  // no sessionStorage or location: not the app window
}

/** Cross-component UI state (frozen contract; see DESIGN.md §E). */
export const ui = $state({
  /** Run id the next prompt continues ("Follow up"), or null. */
  followUp: null as number | null,
  /** Bump to ask the composer to focus itself: ui.focusComposer++ */
  focusComposer: 0,
  /** The floating prompt window: open, and folded down to its title bar. */
  composerOpen: false,
  composerMin: false,
  paletteOpen: false,
  shortcutsOpen: false,
  /** The status popover (desktop) / sheet (phone). */
  statusOpen: false,
  /** The prompt run shown in the composer's output, if any. */
  activeRunId: null as number | null,
  /** Whether the dashboard's Now panel is on screen (the top bar shows status when it isn't). */
  nowVisible: true,
});

/** In-flight mutations from lib/actions.ts (re-exported there as `pending`). */
export const pending = $state({
  autopilot: null as null | 'start' | 'pause' | 'pause-after' | 'stop',
  usage: false,
  /** run id → a stop request is in flight */
  runs: {} as Record<number, boolean>,
  /** project id → an enable/pause request is in flight */
  projects: {} as Record<number, boolean>,
  widget: false,
});

/** Called on every change to a project's tried card (lib/preview.ts opens its tab from here). */
export const previewWatchers = new Set<(projectId: number, preview: Preview | null) => void>();

export function setPreview(projectId: number, preview: Preview | null) {
  if (app.state) {
    const rest = (app.state.previews ?? []).filter((p) => p.projectId !== projectId);
    app.state.previews = preview ? [...rest, preview] : rest;
  }
  for (const fn of previewWatchers) fn(projectId, preview);
}


// ---- toasts ----------------------------------------------------------------

let toastId = 0;
const timers = new Map<number, { timer: ReturnType<typeof setTimeout> | null; remaining: number; startedAt: number }>();
const TOAST_MAX = 50;

export function toast(level: Toast['level'], title: string, body = '', opts: { action?: ToastAction } = {}) {
  const id = ++toastId;
  // Settings › Accessibility › Notifications: normal, 2.5x longer, or until closed (ttl 0: no timer at all).
  // A toast with a button stays a little longer: there is something to reach and decide.
  const base = level === 'error' ? 9000 : opts.action ? 8000 : 5000;
  const ttl = a11y.notifyTime === 'sticky' ? 0 : a11y.notifyTime === 'long' ? base * 2.5 : base;
  app.toasts.push({ id, level, title, body, action: opts.action, ttl, paused: false });
  if (ttl) timers.set(id, { timer: setTimeout(() => dismiss(id), ttl), remaining: ttl, startedAt: Date.now() });
  // Only a few show at a time: drop the oldest ones that would have closed by themselves, then the oldest of all.
  while (app.toasts.length > TOAST_MAX) {
    const old = app.toasts.find((t) => t.id !== id && t.ttl > 0) ?? app.toasts.find((t) => t.id !== id);
    if (!old) break;
    dismiss(old.id);
  }
  return id;
}
export function dismiss(id: number) {
  const t = timers.get(id);
  if (t?.timer) clearTimeout(t.timer);
  timers.delete(id);
  const i = app.toasts.findIndex((t) => t.id === id);
  if (i >= 0) app.toasts.splice(i, 1);
}
/** Hold a toast's lifetime while it is hovered or focused. */
export function pauseToast(id: number) {
  const t = timers.get(id);
  const item = app.toasts.find((x) => x.id === id);
  if (!t || !item || item.paused) return;
  if (t.timer) clearTimeout(t.timer);
  t.timer = null;
  t.remaining = Math.max(800, t.remaining - (Date.now() - t.startedAt));
  item.paused = true;
}
export function resumeToast(id: number) {
  const t = timers.get(id);
  const item = app.toasts.find((x) => x.id === id);
  if (!t || !item || !item.paused) return;
  item.paused = false;
  t.startedAt = Date.now();
  t.timer = setTimeout(() => dismiss(id), t.remaining);
}

function browserNotify(title: string, body: string) {
  try {
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(title, { body, icon: '/icon-192.png' });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    }
  } catch {
    // unsupported
  }
}

// ---- connection health -----------------------------------------------------

let downSince: number | null = null;
let linkTimer: ReturnType<typeof setTimeout> | null = null;

function checkLink() {
  if (linkTimer) clearTimeout(linkTimer);
  linkTimer = null;
  if (downSince === null) return;
  const t = Date.now() - downSince;
  if (t >= 15000) {
    app.link = 'offline';
    return;
  }
  if (t >= 1500) app.link = 'reconnecting';
  linkTimer = setTimeout(checkLink, (t < 1500 ? 1500 : 15000) - t);
}
function linkDown() {
  if (downSince === null) downSince = Date.now();
  checkLink();
}
function linkUp() {
  downSince = null;
  if (linkTimer) clearTimeout(linkTimer);
  linkTimer = null;
  app.link = 'live';
}

// ---- run logs ---------------------------------------------------------------

const LOG_MAX = 2000;
const LOG_TRIM = 500;
/** Live logs kept for this many finished runs (the stored log is one fetch away), and this many in all. */
const KEEP_LOGS = 20;
const KEEP_LOG_BUFFERS = 40;
const KEEP_FINISHED = 200;
const finishedOrder: number[] = [];

function pushLog(runId: number, line: LogLine) {
  const lines = (app.logs[runId] ??= []);
  lines.push(line);
  if (lines.length > LOG_MAX) {
    lines.splice(0, LOG_TRIM);
    app.logBase[runId] = (app.logBase[runId] ?? 0) + LOG_TRIM;
  }
}

function finishRun(run: RunSummary) {
  app.finished[run.id] = run;
  const seen = finishedOrder.indexOf(run.id);
  if (seen >= 0) finishedOrder.splice(seen, 1);
  finishedOrder.push(run.id);
  // A long session would otherwise keep every log it ever streamed.
  for (const id of finishedOrder.slice(0, Math.max(0, finishedOrder.length - KEEP_LOGS))) {
    delete app.logs[id];
    delete app.logBase[id];
  }
  for (const id of finishedOrder.splice(0, Math.max(0, finishedOrder.length - KEEP_FINISHED))) delete app.finished[id];
  const buffers = Object.keys(app.logs).map(Number).sort((a, b) => a - b);
  for (const id of buffers.slice(0, Math.max(0, buffers.length - KEEP_LOG_BUFFERS))) {
    if (id === ui.activeRunId) continue;
    delete app.logs[id];
    delete app.logBase[id];
  }
}

// ---- recent board events ---------------------------------------------------

function withProject(e: BoardEvent): BoardEvent {
  if (e.projectName) return e;
  const p = app.state?.projects.find((p) => p.id === e.projectId);
  return p ? { ...e, projectName: p.name } : e;
}
function mergeEvents(incoming: BoardEvent[]) {
  const seen = new Set<number>();
  app.recentEvents = [...incoming, ...app.recentEvents]
    .filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)))
    .sort((a, b) => b.ts - a.ts || b.id - a.id)
    .slice(0, 30)
    .map(withProject);
}
let seeded = false;
function seedEvents() {
  if (seeded) return;
  seeded = true;
  fetch('/api/history?limit=10', { credentials: 'same-origin' })
    .then((r) => (r.ok ? (r.json() as Promise<BoardEvent[]>) : []))
    .then((list) => mergeEvents(Array.isArray(list) ? list : []))
    .catch(() => {
      seeded = false; // try again with the next state
    });
}

// ---- the event stream ------------------------------------------------------

let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;

/**
 * The server pings every 25s. A stream silent for much longer is dead without having said so (the computer
 * slept, the network changed): the page would keep showing what it last heard. Open it again.
 */
const QUIET_MS = 70_000;
let quiet: ReturnType<typeof setTimeout> | null = null;
function heard() {
  if (quiet) clearTimeout(quiet);
  quiet = setTimeout(() => {
    quiet = null;
    app.connected = false;
    connect();
  }, QUIET_MS);
}

export function connect(): () => void {
  source?.close();
  if (!app.connected) linkDown();
  source = new EventSource(appWindow ? '/api/events?win=app' : '/api/events');
  heard();
  source.onopen = () => {
    app.connected = true;
    linkUp();
    heard();
  };
  source.addEventListener('ping', heard);
  source.onmessage = (msg) => {
    heard();
    app.lastMessageAt = Date.now();
    if (app.link !== 'live') linkUp();
    let e: PushEvent;
    try {
      e = JSON.parse(msg.data) as PushEvent;
    } catch {
      return; // a malformed frame must not stop the stream's handler
    }
    switch (e.type) {
      case 'state':
        // Only the parts that changed arrive: set those on the state we have, so the others keep their identity and
        // nothing that reads them runs again. The first message is the whole state.
        if (!app.state) app.state = e.data as AppState;
        else {
          const cur = app.state as unknown as Record<string, unknown>;
          for (const [k, v] of Object.entries(e.data)) cur[k] = v;
        }
        seedEvents();
        break;
      case 'run-log':
        pushLog(e.runId, { line: e.line, kind: e.kind, at: Date.now() });
        break;
      case 'run-done':
        finishRun(e.run);
        app.runsDone++;
        break;
      case 'board':
        app.lastBoardEvent = e.event;
        mergeEvents([e.event]);
        break;
      case 'ship':
        app.ship[e.job.projectId] = e.job;
        break;
      case 'refine':
        app.refine[e.job.projectId] = e.job;
        break;
      case 'preview':
        setPreview(e.projectId, e.preview);
        break;
      case 'terminals':
        app.terminals = e.sessions;
        break;
      case 'toast':
        toast(e.level, e.title, e.body);
        if (e.level !== 'info') browserNotify(e.title, e.body);
        break;
    }
  };
  source.onerror = () => {
    if (quiet) clearTimeout(quiet);
    quiet = null;
    app.connected = false;
    linkDown();
    source?.close();
    // The stream fails with 401 when a PIN is needed; probe that before retrying.
    fetch('/api/auth/status')
      .then((r) => r.json())
      .then((s) => {
        if (!s.authed) app.auth = { needed: true, pinSet: s.pinSet };
        else {
          if (retry) clearTimeout(retry);
          retry = setTimeout(connect, 2000);
        }
      })
      .catch(() => {
        if (retry) clearTimeout(retry);
        retry = setTimeout(connect, 3000);
      });
  };
  return disconnect;
}

/** Close the stream and stop every timer that would open it again. */
function disconnect() {
  source?.close();
  source = null;
  for (const t of [retry, quiet, linkTimer]) if (t) clearTimeout(t);
  retry = quiet = linkTimer = null;
}

/** Reconnect right away (OfflineBanner "Retry now"). */
export function reconnect() {
  if (retry) clearTimeout(retry);
  connect();
}

// The clock ticks once a second for "2m ago" labels. A hidden tab doesn't need that: stop, and catch up when it is shown again.
let clock: ReturnType<typeof setInterval> | null = null;
function tick() {
  const t = Date.now();
  app.now = t;
  const m = Math.floor(t / 60000) * 60000;
  if (m !== app.minute) app.minute = m;
}
function startClock() {
  if (clock || document.hidden) return;
  clock = setInterval(tick, 1000);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (clock) clearInterval(clock);
    clock = null;
  } else {
    tick();
    startClock();
  }
});
startClock();

/** The providers added in Settings: the only ones the UI lists, checks or offers. */
/**
 * Simple mode (Settings → General): Clauto without autopilot. Its screens and controls are hidden, and cards run only
 * when you run them yourself from their board.
 */
export function simple(): boolean {
  return !!app.state?.settings.simpleMode;
}

export function providers(): Provider[] {
  return app.state?.settings.providers ?? ['claude'];
}
