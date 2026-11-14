// The in-app terminal's API. Output streams down as server-sent events; keystrokes and resizes go up as
// ordinary JSON POSTs. Every request therefore passes the same host check, CSRF check and sign-in as the rest
// of the API (app.ts), and on top of that the terminal's own gate (access.ts) on every single call.
import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Db } from '../db.ts';
import type { Hub } from '../hub.ts';
import type { Notifier } from '../notify.ts';
import { TerminalGate, type Asker, type Verdict } from './access.ts';
import { TermSessions, unsupported, type Viewer } from './session.ts';
import type { TerminalAccess, TerminalOverview } from '../../../shared/types.ts';

/** Larger pastes are sent in pieces by the browser. */
const MAX_INPUT = 64 * 1024;
/** A stream this far behind (a stalled connection) is closed; the browser reconnects and gets the whole screen again. */
const MAX_UNSENT = 2 * 1024 * 1024;
const ENABLED_KEY = 'terminalRemote';

export interface TerminalDeps {
  db: Db;
  hub: Hub;
  notifier: Notifier;
  /** Who is asking, as the rest of the API decides it. */
  asker: (c: Context) => Asker;
  gate?: TerminalGate;
  sessions?: TermSessions;
  /** Why this computer can't run the terminal, or null. Tests pretend either way. */
  unsupported?: () => string | null;
}

const publicAccess = (v: Verdict): TerminalAccess => (v.ok ? { ok: true, local: v.local, device: v.device } : { ok: false, local: false, code: v.code, reason: v.reason });

export function terminalRoutes(app: Hono, d: TerminalDeps) {
  const gate = d.gate ?? new TerminalGate();
  const sessions = d.sessions ?? new TermSessions();
  const why = d.unsupported ?? unsupported;
  const enabled = () => d.db.getMeta<boolean>(ENABLED_KEY, false) === true;
  const verdict = (c: Context, on = enabled()) => gate.check(d.asker(c), on, why());
  const refuse = (c: Context, v: Extract<Verdict, { ok: false }>) => c.json({ error: v.reason, code: v.code }, 403);

  sessions.onChange = () => d.hub.send({ type: 'terminals', sessions: sessions.list() });

  app.get('/api/terminal', async (c) => {
    const v = await verdict(c);
    return c.json({ access: publicAccess(v), enabled: enabled(), sessions: v.ok ? sessions.list() : [] } satisfies TerminalOverview);
  });

  // Turning it on needs a device that could then use it; turning it off works from anywhere you are signed in.
  app.put('/api/terminal/enabled', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { enabled?: unknown };
    if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400);
    if (body.enabled) {
      const v = await verdict(c, true);
      if (!v.ok) return refuse(c, v);
    }
    d.db.setMeta(ENABLED_KEY, body.enabled);
    let ended = 0;
    if (!body.enabled) {
      // Off means off: shells opened from other devices end now. One opened on this computer keeps running.
      for (const s of sessions.list()) {
        if (s.openedBy !== 'this computer' && !s.exited) {
          sessions.get(s.id)?.close();
          ended++;
        }
      }
    }
    return c.json({ enabled: body.enabled, ended });
  });

  app.post('/api/terminal/sessions', async (c) => {
    const v = await verdict(c);
    if (!v.ok) return refuse(c, v);
    const body = (await c.req.json()) as { projectId?: unknown; cols?: unknown; rows?: unknown };
    const p = d.db.getProject(Number(body.projectId));
    if (!p) return c.json({ error: 'Project not found' }, 404);
    if (!p.dir) return c.json({ error: 'This project has no folder' }, 400);
    let opened;
    try {
      opened = sessions.open({ projectId: p.id, dir: p.dir, cols: Number(body.cols), rows: Number(body.rows), openedBy: v.device });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
    if (opened.created) {
      console.log(`[terminal] opened for ${p.name} (${p.dir}) on ${v.device}${v.login ? ` (${v.login})` : ''}`);
      if (!v.local) d.notifier.security(`Terminal opened on ${v.device}`, `A shell in ${p.name} is running on this computer, opened from ${v.device}. End it in Settings → Access.`, { project: p.name, path: "/settings" });
    }
    return c.json({ session: opened.session.info(), created: opened.created });
  });

  /** The session the URL names, once the asker may use it. */
  async function session(c: Context) {
    const v = await verdict(c);
    if (!v.ok) return { error: refuse(c, v) };
    const s = sessions.get(c.req.param('id') ?? '');
    if (!s) return { error: c.json({ error: 'This terminal has ended.', code: 'gone' }, 404) };
    return { s, v };
  }

  app.post('/api/terminal/sessions/:id/input', async (c) => {
    const r = await session(c);
    if (r.error) return r.error;
    const { data } = (await c.req.json()) as { data?: unknown };
    if (typeof data !== 'string') return c.json({ error: 'data must be text' }, 400);
    if (data.length > MAX_INPUT) return c.json({ error: 'Send at most 64 KB at a time' }, 413);
    if (r.s.exited) return c.json({ error: 'This terminal has ended.', code: 'gone' }, 410);
    r.s.write(data);
    return c.json({ ok: true });
  });

  app.post('/api/terminal/sessions/:id/resize', async (c) => {
    const r = await session(c);
    if (r.error) return r.error;
    const { cols, rows } = (await c.req.json()) as { cols?: unknown; rows?: unknown };
    if (!Number.isFinite(Number(cols)) || !Number.isFinite(Number(rows))) return c.json({ error: 'cols and rows must be numbers' }, 400);
    r.s.resize(Number(cols), Number(rows));
    return c.json({ cols: r.s.cols, rows: r.s.rows });
  });

  app.delete('/api/terminal/sessions/:id', async (c) => {
    const r = await session(c);
    if (r.error) return r.error;
    r.s.close();
    return c.json({ ok: true });
  });

  app.get('/api/terminal/sessions/:id/stream', async (c) => {
    // A GET isn't covered by the CSRF check. A page on another site can't read this response anyway, but it
    // shouldn't even get to hold a stream open.
    const site = c.req.header('sec-fetch-site');
    if (site && site !== 'same-origin' && site !== 'none') return c.json({ error: 'Cross-site request refused' }, 403);
    const r = await session(c);
    if (r.error) return r.error;
    const s = r.s;
    c.header('Cache-Control', 'no-store');
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      let unsent = 0;
      let done = false;
      const send = (event: string, payload: unknown) => {
        if (done) return;
        const data = JSON.stringify(payload);
        unsent += data.length;
        if (unsent > MAX_UNSENT) {
          finish();
          return;
        }
        void stream.writeSSE({ event, data }).then(() => (unsent -= data.length), finish);
      };
      let release = () => {};
      const ended = new Promise<void>((res) => (release = res));
      const finish = () => {
        if (done) return;
        done = true;
        release();
      };
      const viewer: Viewer = {
        snapshot: (screen, cols, rows) => send('snapshot', { screen, cols, rows }),
        output: (data) => send('out', data),
        exit: (code) => {
          send('exit', { code });
          // Give the last event a moment to leave before the stream closes.
          setTimeout(finish, 50);
        },
      };
      const detach = s.attach(viewer);
      sessions.onChange?.();
      const ping = setInterval(() => void stream.writeSSE({ event: 'ping', data: '' }).catch(finish), 20_000);
      stream.onAbort(finish);
      try {
        await ended;
      } finally {
        clearInterval(ping);
        detach();
        sessions.onChange?.();
      }
    });
  });

  return { sessions, gate, close: () => sessions.closeAll() };
}
