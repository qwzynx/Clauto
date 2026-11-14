import type { LiveStatus } from '../../shared/types.ts';
import type { WebPush } from './webpush.ts';

/** Where the status goes: Web Push to the phones that turned it on, or an ntfy topic (ntfyStatus.ts). */
export interface LiveSink {
  /** Nothing is built or sent while this is 0. */
  readonly count: number;
  send(status: LiveStatus, opts: { ttl: number; topic: string; urgency: 'normal' }, sub?: Parameters<WebPush['send']>[2]): Promise<void>;
}

/** Always replaced in place on the phone (the notification's tag), and on the push service while undelivered (its topic). */
const TOPIC = 'clauto-status';
/** A phone that is off this long gets the next update instead of a stale one. */
const TTL_S = 300;
/** Clauto stopping is news for as long as it stays stopped. */
const OFFLINE_TTL_S = 24 * 3600;
/** How long an alert stays on top of the status. */
const ALERT_MS = 10 * 60_000;

/** What the server builds; the notifier adds the alert. */
export type LiveBase = Omit<LiveStatus, 'alert'>;

export interface LiveOptions {
  /** With nothing changed, still send this often, so the countdowns stay right to the minute. */
  refreshMs: number;
  /** Changes closer together than this go out together (a function: worked out at each send). */
  minGapMs: number | (() => number);
  /** How long to wait after a change for the ones that come with it. */
  settleMs: number;
}

const DEFAULTS: LiveOptions = { refreshMs: 60_000, minGapMs: 5_000, settleMs: 1_500 };

/** What the notification shows apart from the countdowns: a change here is sent at once, the rest on the minute. */
function shown(s: LiveStatus): string {
  const ap = s.autopilot;
  return JSON.stringify([
    s.avg === null ? null : Math.round(s.avg),
    s.providers.map((p) => [p.provider, round(p.window.usedPct), p.window.resetsAt, round(p.week.usedPct), p.week.resetsAt, p.limitedUntil, p.error]),
    ap.mode, ap.reason, ap.nextWakeAt, ap.queued, ap.next, ap.task && [ap.task.title, ap.task.project, ap.task.step, ap.task.pick],
    s.alert?.at ?? null,
  ]);
}
const round = (v: number | null) => (v === null ? null : Math.round(v));

/**
 * The phone's live status notification: one notification, replaced as things change. Sent when what it shows
 * changes (a little after, so a burst of changes is one update) and every minute regardless, for the countdowns.
 * Nothing is built or sent while no device has turned it on.
 */
export class LiveNotifier {
  private push: LiveSink;
  private build: () => LiveBase;
  private now: () => number;
  private latest: LiveStatus['alert'] = null;
  private o: LiveOptions;
  private lastAt = 0;
  private lastShown = '';
  private settle: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private sending: Promise<void> = Promise.resolve();

  constructor(push: LiveSink, build: () => LiveBase, now: () => number = Date.now, o: Partial<LiveOptions> = {}) {
    this.push = push;
    this.build = build;
    this.now = now;
    this.o = { ...DEFAULTS, ...o };
  }

  /** Something changed: send it soon if it shows. */
  poke() {
    if (this.settle || !this.push.count) return;
    this.settle = setTimeout(() => {
      this.settle = null;
      this.check(false);
    }, this.o.settleMs);
    this.settle.unref?.();
  }

  /**
   * Something happened that is switched on in Settings → Notifications: shown on top of the status at once, and the
   * phone buzzes for it (see sw.js). It drops off by itself after 10 minutes.
   */
  alert(kind: string, title: string, body: string) {
    const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
    this.latest = { kind, title: cut(title, 120), body: cut(body, 200), at: this.now() };
    this.check(true);
  }

  /** The status with the alert, while it is recent. */
  private status(): LiveStatus {
    const alert = this.latest && this.now() - this.latest.at < ALERT_MS ? this.latest : null;
    return { ...this.build(), alert };
  }

  /** Looks every few seconds whether the minute's update is due. */
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(false), Math.min(this.o.refreshMs, 15_000));
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.settle) clearTimeout(this.settle);
    this.timer = this.settle = null;
  }

  /** Sends now when what shows changed or the refresh is due (or `force`), keeping changes `minGapMs` apart. */
  check(force: boolean) {
    if (!this.push.count) return;
    const status = this.status();
    const key = shown(status);
    const since = this.now() - this.lastAt;
    const changed = key !== this.lastShown;
    if (!force && !changed && since < this.o.refreshMs) return;
    const gap = typeof this.o.minGapMs === 'function' ? this.o.minGapMs() : this.o.minGapMs;
    if (!force && since < gap) {
      // Too soon after the last one: send when the gap is over, with whatever is current then.
      if (!this.settle) {
        this.settle = setTimeout(() => {
          this.settle = null;
          this.check(false);
        }, gap - since);
        this.settle.unref?.();
      }
      return;
    }
    this.lastAt = this.now();
    this.lastShown = key;
    this.sending = this.sending.then(() => this.push.send(status, { ttl: TTL_S, topic: TOPIC, urgency: 'normal' }));
  }

  /** The status right now, to one new device at once (the others are up to date). */
  welcome(sub: Parameters<WebPush['send']>[2]) {
    this.sending = this.sending.then(() => this.push.send(this.status(), { ttl: TTL_S, topic: TOPIC, urgency: 'normal' }, sub));
    return this.sending;
  }

  /** As Clauto shuts down: the last status, marked offline, so the phone doesn't show it as current. */
  goodbye(): Promise<void> {
    if (!this.push.count) return Promise.resolve();
    this.stop();
    this.sending = this.sending.then(() => this.push.send({ ...this.status(), alert: null, offline: true }, { ttl: OFFLINE_TTL_S, topic: TOPIC, urgency: 'normal' }));
    return this.sending;
  }

  /** Settles once what was sent so far has been tried (for the tests). */
  flush() {
    return this.sending;
  }
}
