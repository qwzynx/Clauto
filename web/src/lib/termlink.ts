// The browser's end of an in-app terminal (server/src/webterm). Output arrives as server-sent events; keystrokes
// go up as JSON POSTs, one at a time and in order, so the API's usual checks cover every byte typed.
import { api, ApiError } from './api.ts';
import type { TerminalSession } from '../../../shared/types.ts';

export type LinkStatus = 'connecting' | 'live' | 'reconnecting' | 'ended' | 'refused';

export interface LinkEvents {
  /** The whole screen: clear the terminal and draw this. */
  snapshot(screen: string, cols: number, rows: number): void;
  output(data: string): void;
  status(s: LinkStatus, detail?: { code?: number | null; reason?: string; refusal?: string }): void;
  session(s: TerminalSession): void;
}

/** Pastes go up in pieces this big; the server takes at most 64 KB per request. */
const PIECE = 16 * 1024;

/** Cut `text` to at most `n` UTF-16 units without splitting a character made of two. */
function cut(text: string, n: number): string {
  if (text.length <= n) return text;
  const c = text.charCodeAt(n - 1);
  return text.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}

export class TermLink {
  session: TerminalSession | null = null;
  private es: EventSource | null = null;
  private ev: LinkEvents;
  private queue = '';
  private sending = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private wanted: [number, number] | null = null;
  private closed = false;
  private ended = false;
  private onVisible = () => {
    // A phone that slept usually lost its stream without saying so: reconnect at once instead of waiting.
    if (document.visibilityState === 'visible' && !this.ended && !this.closed && this.es?.readyState !== EventSource.OPEN) this.reconnectNow();
  };

  constructor(ev: LinkEvents) {
    this.ev = ev;
    document.addEventListener('visibilitychange', this.onVisible);
  }

  /** Open the project's terminal (the running one, or a new shell) at this size, and start showing it. */
  async open(projectId: number, cols: number, rows: number): Promise<void> {
    this.ended = false;
    this.ev.status('connecting');
    try {
      const { session } = await api.post<{ session: TerminalSession; created: boolean }>('/terminal/sessions', { projectId, cols, rows });
      if (this.closed) return;
      this.session = session;
      this.ev.session(session);
      // A shell that was already running keeps its own size until someone resizes it: make it ours before its screen is sent.
      if (session.cols !== cols || session.rows !== rows) await api.post(`/terminal/sessions/${session.id}/resize`, { cols, rows }).catch(() => {});
      this.stream();
    } catch (e) {
      this.failed(e);
    }
  }

  private stream() {
    if (!this.session || this.closed) return;
    this.es?.close();
    const es = new EventSource(`/api/terminal/sessions/${encodeURIComponent(this.session.id)}/stream`);
    this.es = es;
    es.addEventListener('snapshot', (m) => {
      const { screen, cols, rows } = JSON.parse((m as MessageEvent).data) as { screen: string; cols: number; rows: number };
      this.retries = 0;
      this.ev.snapshot(screen, cols, rows);
      this.ev.status('live');
    });
    es.addEventListener('out', (m) => this.ev.output(JSON.parse((m as MessageEvent).data) as string));
    es.addEventListener('exit', (m) => {
      const { code } = JSON.parse((m as MessageEvent).data) as { code: number | null };
      this.finish(code);
    });
    es.onerror = () => {
      if (this.ended || this.closed) return;
      es.close();
      this.ev.status('reconnecting');
      // Back off a little each time, up to 8 seconds, and ask why when it keeps failing.
      const wait = Math.min(8000, 400 * 2 ** this.retries++);
      this.retry = setTimeout(() => void this.recover(), wait);
    };
  }

  /** The stream dropped: is the shell still there, and may this device still see it? */
  private async recover() {
    this.retry = null;
    if (!this.session || this.closed) return;
    try {
      const o = await api.get<{ access: { ok: boolean; reason?: string; code?: string }; sessions: TerminalSession[] }>('/terminal');
      if (!o.access.ok) return this.refused(o.access.reason ?? 'The terminal is closed on this device.', o.access.code);
      const s = o.sessions.find((x) => x.id === this.session!.id);
      if (!s || s.exited) return this.finish(null);
      this.stream();
    } catch {
      // Offline or Clauto restarting: keep trying.
      if (!this.closed) {
        this.ev.status('reconnecting');
        this.retry = setTimeout(() => void this.recover(), Math.min(8000, 400 * 2 ** this.retries++));
      }
    }
  }

  private reconnectNow() {
    if (this.retry) clearTimeout(this.retry);
    this.retries = 0;
    void this.recover();
  }

  /** Keystrokes, in the order typed. */
  send(data: string) {
    if (!this.session || this.ended || !data) return;
    this.queue += data;
    if (!this.sending) void this.pump();
  }

  private async pump() {
    this.sending = true;
    try {
      while (this.queue && this.session && !this.ended) {
        const piece = cut(this.queue, PIECE);
        this.queue = this.queue.slice(piece.length);
        try {
          await api.post(`/terminal/sessions/${this.session.id}/input`, { data: piece });
        } catch (e) {
          if (e instanceof ApiError && (e.status === 404 || e.status === 410)) return this.finish(null);
          if (e instanceof ApiError && e.status === 403) return this.refused(e.message);
          // The connection blinked: put it back and try again shortly, keeping the order.
          this.queue = piece + this.queue;
          await new Promise((r) => setTimeout(r, 600));
          if (this.closed) return;
        }
      }
    } finally {
      this.sending = false;
    }
  }

  /** The terminal on screen changed size. Sent once it settles. */
  resize(cols: number, rows: number) {
    this.wanted = [cols, rows];
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      const [c, r] = this.wanted!;
      if (!this.session || this.ended || (c === this.session.cols && r === this.session.rows)) return;
      this.session = { ...this.session, cols: c, rows: r };
      void api.post(`/terminal/sessions/${this.session.id}/resize`, { cols: c, rows: r }).catch(() => {});
    }, 90);
  }

  /** End the shell itself, for every device. */
  async end() {
    if (!this.session) return;
    await api.del(`/terminal/sessions/${this.session.id}`).catch(() => {});
  }

  /** Stop showing it here; the shell keeps running. */
  close() {
    this.closed = true;
    this.es?.close();
    if (this.retry) clearTimeout(this.retry);
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
  }

  private finish(code: number | null) {
    if (this.ended) return;
    this.ended = true;
    this.es?.close();
    if (this.retry) clearTimeout(this.retry);
    this.queue = '';
    this.ev.status('ended', { code });
  }

  private refused(reason: string, refusal?: string) {
    this.ended = true;
    this.es?.close();
    this.ev.status('refused', { reason, refusal });
  }

  private failed(e: unknown) {
    if (e instanceof ApiError && e.status === 403) return this.refused(e.message);
    this.ended = true;
    this.ev.status('ended', { reason: e instanceof Error ? e.message : String(e) });
  }
}
