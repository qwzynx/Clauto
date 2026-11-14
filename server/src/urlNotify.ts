// Notifications sent to a URL: ntfy (https://ntfy.sh, or one running on this computer) or any webhook that takes JSON.
// The address and token are kept in the database's meta table, not in Settings, because Settings goes to every page.
import type { Db } from './db.ts';
import type { LiveStatus, UrlNotifyFormat, UrlNotifyPatch, UrlNotifyView } from '../../shared/types.ts';
import { statusText, systemClock } from './ntfyStatus.ts';
import { URL_NOTIFY_FORMATS } from '../../shared/types.ts';

/** What happened, as every channel gets it (see Notifier in notify.ts). */
export interface Notice {
  kind: 'blocked' | 'testing' | 'done' | 'limits' | 'errors' | 'info' | 'usage' | 'security' | 'test';
  title: string;
  /** One line, as the in-app toast shows it. */
  body: string;
  /** Lines for a channel with room for them; `body` when there are none. */
  lines?: string[];
  /** The project it is about: a tag on ntfy, so the body needn't start with it. */
  project?: string | null;
  /** The page in Clauto a tap opens ("/projects/3"). */
  path?: string;
  /** In place of the kind's own: an ntfy emoji shortcode, a priority (1 … 5), more tags. */
  emoji?: string;
  priority?: number;
  tags?: string[];
  /** What happened within the kind, for a webhook ("reset", "soon", "level" for usage alerts). */
  event?: string;
}

interface Stored {
  on: boolean;
  url: string | null;
  token: string | null;
  format: UrlNotifyFormat;
  linkBase: string;
  /** Keep the live status (usage and autopilot) as one ntfy notification, replaced as it changes. */
  status: boolean;
}

/** The live status notification's ntfy sequence ID: each one replaces the one before. */
export const STATUS_SEQ = 'clauto-status';

const META = 'urlNotify';
const EMPTY: Stored = { on: false, url: null, token: null, format: 'ntfy', linkBase: '', status: false };

/** ntfy priority (1 min … 5 max): a card that needs you and errors buzz harder, small news stays quiet. */
const PRIORITY: Record<Notice['kind'], number> = { blocked: 4, errors: 4, security: 4, limits: 3, testing: 3, done: 3, test: 3, usage: 3, info: 2 };
/** ntfy shows these emoji shortcodes in front of the title. */
const EMOJI: Record<Notice['kind'], string> = {
  blocked: 'no_entry',
  testing: 'test_tube',
  done: 'white_check_mark',
  limits: 'hourglass_flowing_sand',
  errors: 'warning',
  security: 'lock',
  info: 'information_source',
  usage: 'bar_chart',
  test: 'bell',
};
/** What the "Open" button says, by where it goes. */
const OPEN_LABEL: Partial<Record<Notice['kind'], string>> = { blocked: 'Open card', testing: 'Review', done: 'Open project' };

/** ntfy's message limit is 4096 bytes; anything longer turns into an attachment. Stay well under it. */
const MAX_BODY = 1500;
const MAX_TITLE = 200;
const TIMEOUT_MS = 10_000;
/** Waits before each retry of a send that failed for a reason that may pass (network, 429, 5xx). */
const RETRY_MS = [3_000, 15_000];

const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** "http://localhost:8090/clauto" → the server to publish to and the topic. A topic is ntfy's last path segment. */
export function splitNtfy(url: string): { server: string; topic: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const parts = u.pathname.split('/').filter(Boolean);
  const topic = parts.pop();
  if (!topic || !/^[-_A-Za-z0-9]{1,64}$/.test(topic)) return null;
  return { server: `${u.origin}${parts.length ? `/${parts.join('/')}` : ''}/`, topic };
}

/** Checks a URL someone typed: http(s), no credentials in it, and for ntfy a topic at the end. Returns the problem, or null. */
export function urlProblem(url: string, format: UrlNotifyFormat): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'That is not a full address. It starts with http:// or https://.';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The address must start with http:// or https://.';
  if (u.username || u.password) return 'Put the password in Access token instead of in the address.';
  if (format === 'ntfy' && !splitNtfy(url)) return 'An ntfy address ends with the topic, like http://localhost:8090/clauto. Topics use letters, digits, - and _.';
  return null;
}

/** "http://localhost:8090/clauto" → "http://localhost:8090/cl…to": enough to recognise, not enough to subscribe. */
function hint(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/$/, '');
    const last = path.split('/').pop() ?? '';
    const head = path.slice(0, path.length - last.length);
    const masked = last.length <= 4 ? '…' : `${last.slice(0, 2)}…${last.slice(-2)}`;
    return `${u.origin}${head}${masked}`;
  } catch {
    return '…';
  }
}

export interface UrlNotifyDeps {
  /** Sends the request: the global fetch, a stand-in in the tests. */
  fetch?: typeof fetch;
  /** Where a phone reaches Clauto ("https://pc.tail1234.ts.net", or "http://100.x.y.z:4711"), for taps; null when nowhere. */
  secureUrl?: () => Promise<string | null>;
  /** The last send's outcome changed: the app shows it in Settings. */
  onChange?: () => void;
  /** Waits between retries (shortened in the tests). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Sends each notification to the address set in Settings → Notifications, one after another, in the background. A
 * send that fails never reaches autopilot or the other notifications: it is retried twice and then shown in Settings.
 */
export class UrlNotifier {
  private db: Db;
  private d: Required<Omit<UrlNotifyDeps, 'onChange'>> & Pick<UrlNotifyDeps, 'onChange'>;
  private queue: Promise<unknown> = Promise.resolve();
  private last: UrlNotifyView['last'] = null;
  /** Why the live status didn't go out last time, null once it does. */
  private statusError: string | null = null;
  /** The secure address, looked up at most every 10 minutes: the lookup runs the Tailscale CLI. */
  private secure: { at: number; url: string | null } | null = null;

  constructor(db: Db, deps: UrlNotifyDeps = {}) {
    this.db = db;
    this.d = {
      fetch: deps.fetch ?? ((...a) => fetch(...a)),
      secureUrl: deps.secureUrl ?? (async () => null),
      sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms).unref?.())),
      now: deps.now ?? Date.now,
      onChange: deps.onChange,
    };
    this.last = this.db.getMeta<UrlNotifyView['last']>(`${META}Last`, null);
    // Settings shows where taps go before the first send.
    const s = this.stored();
    if (s.url && !s.linkBase) void this.linkBase(s).then(() => this.d.onChange?.(), () => {});
  }

  private stored(): Stored {
    return { ...EMPTY, ...this.db.getMeta<Partial<Stored>>(META, {}) };
  }

  view(): UrlNotifyView {
    const s = this.stored();
    return {
      on: s.on && !!s.url,
      format: s.format,
      target: s.url ? hint(s.url) : null,
      hasToken: !!s.token,
      linkBase: s.linkBase,
      linkUsed: s.linkBase || this.secure?.url || null,
      last: this.last,
      status: this.statusOn(),
      statusError: this.statusOn() ? this.statusError : null,
    };
  }

  /** Applies a change from Settings. Throws an Error with a message for the user when something is wrong. */
  set(p: UrlNotifyPatch): UrlNotifyView {
    const s = this.stored();
    const next: Stored = { ...s };
    if (p.format !== undefined) {
      if (!URL_NOTIFY_FORMATS.includes(p.format)) throw new Error(`format must be one of ${URL_NOTIFY_FORMATS.join(', ')}`);
      next.format = p.format;
    }
    if (p.url !== undefined) next.url = p.url?.trim() || null;
    if (p.token !== undefined) next.token = p.token?.trim() || null;
    if (p.linkBase !== undefined) {
      const base = p.linkBase.trim().replace(/\/+$/, '');
      if (base) {
        let u: URL | null = null;
        try {
          u = new URL(base);
        } catch {
          // reported below
        }
        if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) throw new Error('The address taps open must start with http:// or https://.');
      }
      next.linkBase = base;
    }
    if (next.url) {
      const problem = urlProblem(next.url, next.format);
      if (problem) throw new Error(problem);
    }
    if (p.on !== undefined) {
      if (p.on && !next.url) throw new Error('Add the address first.');
      next.on = p.on;
    }
    if (p.status !== undefined) {
      if (p.status && (!next.url || next.format !== 'ntfy')) throw new Error('The live status needs an ntfy address.');
      next.status = p.status;
    }
    // A new address starts with a clean slate: the last error was about the old one.
    if (next.url !== s.url) this.setLast(null);
    if (!next.url) next.on = false;
    if (!next.url || next.format !== 'ntfy') next.status = false;
    // The status leaves the old place: taken off the phone there, before the next one goes to the new place.
    const wasOn = s.status && !!s.url && s.format === 'ntfy';
    const moved = next.url !== s.url || next.token !== s.token;
    if (wasOn && (!next.status || moved)) this.clearStatus(s);
    if (!next.status) this.statusError = null;
    this.db.setMeta(META, next);
    if (next.url && !next.linkBase && !this.secure) void this.linkBase(next).then(() => this.d.onChange?.(), () => {});
    return this.view();
  }

  /** Sends it if the channel is on. Never throws, never waits for the network. */
  send(n: Notice) {
    const s = this.stored();
    if (!s.on || !s.url) return;
    this.queue = this.queue.then(() => this.deliver(s, n)).catch(() => {});
  }

  /** A test notification, sent now even with the channel off, answering how it went. */
  async test(): Promise<{ ok: boolean; error: string | null }> {
    const s = this.stored();
    if (!s.url) return { ok: false, error: 'Add the address first.' };
    const tap = await this.linkBase(s);
    const n: Notice = {
      kind: 'test',
      title: 'Clauto can reach you here',
      body: 'Cards that are ready or blocked, limits and errors arrive like this.',
      lines: ['Cards that are ready or blocked, limits and errors arrive like this.', tap ? 'Tap to open Clauto.' : 'Set up Phone app in Clauto to have taps open it.'],
      path: '/settings',
    };
    const run = this.queue.then(() => this.deliver(s, n, false));
    this.queue = run.catch(() => {});
    return run;
  }

  /** The live status goes to ntfy: an ntfy address is set and its switch is on (whether or not events are). */
  statusOn(): boolean {
    const s = this.stored();
    return s.status && !!s.url && s.format === 'ntfy';
  }

  /** The address is on ntfy.sh, whose free plan limits messages per day. */
  onNtfySh(): boolean {
    const u = this.stored().url;
    try {
      return !!u && new URL(u).hostname.endsWith('ntfy.sh');
    } catch {
      return false;
    }
  }

  /** Sends the live status, replacing the one before on the phone. One try: the next update supersedes it. */
  sendStatus(status: LiveStatus): Promise<void> {
    const s = this.stored();
    if (!(s.status && s.url && s.format === 'ntfy')) return Promise.resolve();
    const run = this.queue.then(async () => {
      const base = await this.linkBase(s);
      const t = statusText(status, systemClock(this.d.now()));
      const { server, topic } = splitNtfy(s.url!)!;
      const body: Record<string, unknown> = {
        topic,
        sequence_id: STATUS_SEQ,
        title: t.title,
        message: t.message,
        // Low: shown without a sound or a buzz, whatever changed. The events come as notifications of their own.
        priority: 2,
        tags: [status.offline ? 'zzz' : 'bar_chart'],
      };
      if (base) {
        body.click = `${base}/#/`;
        body.icon = `${base}/icon-192.png`;
        // The phone calls Clauto itself (over the tailnet, where it needs no PIN), then the next status redraws it.
        body.actions = [
          ...t.actions.map((a) => ({ action: 'http', label: a.label, url: `${base}/api/autopilot`, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: a.action }) })),
          { action: 'view', label: 'Open', url: `${base}/#/` },
        ];
      }
      const error = await this.post(s, server, body);
      if (error !== this.statusError) {
        this.statusError = error;
        this.d.onChange?.();
      }
    });
    this.queue = run.catch(() => {});
    return this.queue as Promise<void>;
  }

  /** Takes the live status off the phone (ntfy deletes by sequence ID). */
  private clearStatus(s: Stored) {
    const target = s.url && splitNtfy(s.url);
    if (!target) return;
    const headers: Record<string, string> = {};
    if (s.token) headers.authorization = `Bearer ${s.token}`;
    const url = `${target.server}${target.topic}/${STATUS_SEQ}`;
    this.queue = this.queue.then(() => this.d.fetch(url, { method: 'DELETE', headers, signal: AbortSignal.timeout(TIMEOUT_MS) }).then((r) => r.body?.cancel())).catch(() => {});
  }

  /** One POST: null when it went through, otherwise why not. */
  private async post(s: Stored, url: string, body: unknown): Promise<string | null> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (s.token) headers.authorization = `Bearer ${s.token}`;
    try {
      const res = await this.d.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const said = await res.text().then((t) => readError(t), () => '');
      return `${res.status === 401 || res.status === 403 ? 'Not allowed' : `HTTP ${res.status}`}${said ? `: ${said}` : ''}`;
    } catch (e) {
      return describe(e);
    }
  }

  /** Settles once everything queued so far has been tried (for the tests and for shutdown). */
  flush() {
    return this.queue;
  }

  private setLast(last: UrlNotifyView['last']) {
    this.last = last;
    this.db.setMeta(`${META}Last`, last);
    this.d.onChange?.();
  }

  private async linkBase(s: Stored): Promise<string | null> {
    if (s.linkBase) return s.linkBase;
    // An address found is kept 10 minutes; none found is looked for again after a minute.
    if (!this.secure || this.d.now() - this.secure.at > (this.secure.url ? 10 * 60_000 : 60_000)) {
      const url = await this.d.secureUrl().catch(() => null);
      this.secure = { at: this.d.now(), url };
    }
    return this.secure.url;
  }

  /** The request for one notice, in the stored format. */
  async request(s: Stored, n: Notice): Promise<{ url: string; init: RequestInit }> {
    const base = await this.linkBase(s);
    // Clauto's pages live after the # ("/#/projects/3").
    const link = base ? `${base}/#${n.path ?? '/'}` : null;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (s.token) headers.authorization = `Bearer ${s.token}`;
    const text = cut((n.lines?.length ? n.lines : [n.body]).filter(Boolean).join('\n'), MAX_BODY);
    if (s.format === 'json') {
      const body = {
        source: 'clauto',
        kind: n.kind,
        ...(n.event ? { event: n.event } : {}),
        priority: n.priority ?? PRIORITY[n.kind],
        title: cut(n.title, MAX_TITLE),
        body: n.body,
        text,
        project: n.project ?? null,
        url: link,
        at: this.d.now(),
      };
      return { url: s.url!, init: { method: 'POST', headers, body: JSON.stringify(body) } };
    }
    // ntfy's JSON publish: the topic goes in the body, so titles with any characters arrive as written.
    const { server, topic } = splitNtfy(s.url!)!;
    const tags = [n.emoji ?? EMOJI[n.kind], ...(n.project ? [n.project] : []), ...(n.tags ?? [])];
    const body: Record<string, unknown> = {
      topic,
      title: cut(n.title, MAX_TITLE),
      // ntfy needs some text; an event that is all title repeats nothing.
      message: text || ' ',
      priority: n.priority ?? PRIORITY[n.kind],
      tags,
    };
    if (link) {
      body.click = link;
      body.icon = `${base}/icon-192.png`;
      body.actions = [{ action: 'view', label: OPEN_LABEL[n.kind] ?? 'Open Clauto', url: link, clear: true }];
    }
    return { url: server, init: { method: 'POST', headers, body: JSON.stringify(body) } };
  }

  private async deliver(s: Stored, n: Notice, retries = true): Promise<{ ok: boolean; error: string | null }> {
    const req = await this.request(s, n);
    let error: string | null = null;
    for (let attempt = 0; ; attempt++) {
      let retry = false;
      try {
        const res = await this.d.fetch(req.url, { ...req.init, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.ok) {
          error = null;
          await res.body?.cancel().catch(() => {});
          break;
        }
        const said = await res.text().then((t) => readError(t), () => '');
        error = `${res.status === 401 || res.status === 403 ? 'Not allowed' : `HTTP ${res.status}`}${said ? `: ${said}` : ''}${res.status === 401 || res.status === 403 ? '. Check the access token.' : ''}`;
        retry = res.status === 429 || res.status >= 500;
      } catch (e) {
        error = describe(e);
        retry = true;
      }
      if (!retry || attempt >= RETRY_MS.length || !retries) break;
      await this.d.sleep(RETRY_MS[attempt]);
    }
    const result = { ok: !error, error };
    this.setLast({ at: this.d.now(), ok: result.ok, title: cut(n.title, 120), error });
    return result;
  }
}

/** A failed request in words. */
function describe(e: unknown): string {
  const err = e as Error & { cause?: { code?: string } };
  const code = err.cause?.code;
  return err.name === 'TimeoutError' ? 'No answer within 10 seconds' : code === 'ECONNREFUSED' ? 'Nothing is listening at that address' : code === 'ENOTFOUND' ? 'That host name is unknown' : err.message;
}

/** ntfy answers errors as {"error": "..."}; anything else is shown as its first line. */
function readError(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: unknown };
    if (typeof j.error === 'string') return cut(j.error, 160);
  } catch {
    // not JSON
  }
  return cut(text.split('\n')[0]?.trim() ?? '', 160);
}
