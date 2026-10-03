import type { AppState, BoardEvent, Preview, PushEvent, RunSummary, ShipJob } from '../../../shared/types.ts';
import { PREF, readPref, writePref } from './prefs.svelte.ts';

export interface Toast {
  id: number;
  level: 'info' | 'warn' | 'error';
  title: string;
  body: string;
  /** Total lifetime in ms (5s, errors 9s). */
  ttl: number;
  /** True while the pointer or focus is on it: the lifetime is on hold. */
  paused: boolean;
}

export interface LogLine {
  line: string;
  kind: 'text' | 'tool' | 'info' | 'error';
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
  finished: {} as Record<number, RunSummary>,
  lastBoardEvent: null as BoardEvent | null,
  /** Newest first: the last 10 from /api/history, then every live `board` event (max 30), projectName filled. */
  recentEvents: [] as BoardEvent[],
  /** Latest merge-and-push job per project. */
  ship: {} as Record<number, ShipJob>,
  now: Date.now(),
});

/** Cross-component UI state (frozen contract; see DESIGN.md §E). */
export const ui = $state({
  /** Run id the next prompt continues ("Follow up"), or null. */
  followUp: null as number | null,
  /** Bump to ask the composer to focus itself: ui.focusComposer++ */
  focusComposer: 0,
  paletteOpen: false,
  shortcutsOpen: false,
  /** The status popover (desktop) / sheet (phone). */
  statusOpen: false,
  /** The prompt run shown in the composer's output, if any. */
  activeRunId: null as number | null,
  /** Whether the dashboard's Now panel is on screen (the top bar shows status when it isn't). */
  nowVisible: true,
  /** Sidebar expanded on ≥1280 (persisted). Use toggleSidebar(). */
  sidebar: readPref<boolean>(PREF.sidebar, true),
});

/** In-flight mutations from lib/actions.ts (re-exported there as `pending`). */
export const pending = $state({
  autopilot: null as null | 'start' | 'pause' | 'pause-after' | 'stop',
  usage: false,
  /** run id → a stop request is in flight */
  runs: {} as Record<number, boolean>,
  /** project id → an enable/pause request is in flight */
  projects: {} as Record<number, boolean>,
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

export function toggleSidebar(open = !ui.sidebar) {
  ui.sidebar = open;
  writePref(PREF.sidebar, open);
}

// ---- toasts ----------------------------------------------------------------

let toastId = 0;
const timers = new Map<number, { timer: ReturnType<typeof setTimeout> | null; remaining: number; startedAt: number }>();

export function toast(level: Toast['level'], title: string, body = '') {
  const id = ++toastId;
  const ttl = level === 'error' ? 9000 : 5000;
  app.toasts.push({ id, level, title, body, ttl, paused: false });
  timers.set(id, { timer: setTimeout(() => dismiss(id), ttl), remaining: ttl, startedAt: Date.now() });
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
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification(title, { body, icon: '/icon-192.png' });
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

export function connect() {
  source?.close();
  if (!app.connected) linkDown();
  source = new EventSource('/api/events');
  source.onopen = () => {
    app.connected = true;
    linkUp();
  };
  source.onmessage = (msg) => {
    app.lastMessageAt = Date.now();
    if (app.link !== 'live') linkUp();
    const e = JSON.parse(msg.data) as PushEvent;
    switch (e.type) {
      case 'state':
        app.state = app.state ? { ...app.state, ...e.data } : (e.data as AppState);
        seedEvents();
        break;
      case 'run-log':
        (app.logs[e.runId] ??= []).push({ line: e.line, kind: e.kind });
        if (app.logs[e.runId].length > 2000) app.logs[e.runId].splice(0, 500);
        break;
      case 'run-done':
        app.finished[e.run.id] = e.run;
        break;
      case 'board':
        app.lastBoardEvent = e.event;
        mergeEvents([e.event]);
        break;
      case 'ship':
        app.ship[e.job.projectId] = e.job;
        break;
      case 'preview':
        setPreview(e.projectId, e.preview);
        break;
      case 'toast':
        toast(e.level, e.title, e.body);
        if (e.level !== 'info') browserNotify(e.title, e.body);
        break;
    }
  };
  source.onerror = () => {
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
}

/** Reconnect right away (OfflineBanner "Retry now"). */
export function reconnect() {
  if (retry) clearTimeout(retry);
  connect();
}

setInterval(() => (app.now = Date.now()), 1000);
