import type { AppState, BoardEvent, PushEvent, RunSummary, ShipJob } from '../../../shared/types.ts';

export interface Toast {
  id: number;
  level: 'info' | 'warn' | 'error';
  title: string;
  body: string;
}

export interface LogLine {
  line: string;
  kind: 'text' | 'tool' | 'info' | 'error';
}

/** Global reactive state, fed by the server's event stream. */
export const app = $state({
  state: null as AppState | null,
  connected: false,
  auth: { needed: false, pinSet: true },
  toasts: [] as Toast[],
  logs: {} as Record<number, LogLine[]>,
  finished: {} as Record<number, RunSummary>,
  lastBoardEvent: null as BoardEvent | null,
  /** Latest merge-and-push job per project. */
  ship: {} as Record<number, ShipJob>,
  now: Date.now(),
});

let toastId = 0;
export function toast(level: Toast['level'], title: string, body = '') {
  const id = ++toastId;
  app.toasts.push({ id, level, title, body });
  setTimeout(() => dismiss(id), level === 'error' ? 9000 : 5000);
}
export function dismiss(id: number) {
  const i = app.toasts.findIndex((t) => t.id === id);
  if (i >= 0) app.toasts.splice(i, 1);
}

function browserNotify(title: string, body: string) {
  try {
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification(title, { body, icon: '/icon-192.png' });
  } catch {
    // unsupported
  }
}

let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;

export function connect() {
  source?.close();
  source = new EventSource('/api/events');
  source.onopen = () => (app.connected = true);
  source.onmessage = (msg) => {
    const e = JSON.parse(msg.data) as PushEvent;
    switch (e.type) {
      case 'state':
        app.state = app.state ? { ...app.state, ...e.data } : (e.data as AppState);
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
        break;
      case 'ship':
        app.ship[e.job.projectId] = e.job;
        break;
      case 'toast':
        toast(e.level, e.title, e.body);
        if (e.level !== 'info') browserNotify(e.title, e.body);
        break;
    }
  };
  source.onerror = () => {
    app.connected = false;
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

setInterval(() => (app.now = Date.now()), 1000);
