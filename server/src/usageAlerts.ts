// Usage alerts (Settings → Notifications → Usage alerts): a limit resetting, a reset coming up, usage passing a level.
// They go out like every other notification (notify.ts): the desktop, the phone's live status, and ntfy or a webhook.
//
// A usage reading forgets a 5-hour window once it resets (it reads 0% with no reset time until the next message), so
// the reset can't be seen in the reading itself: the reset time last seen is remembered (in the meta table, so a
// restart neither repeats nor loses an alert), and the reset is told when the clock passes it. Nothing changes in the
// readings at that moment either, so this checks on its own timer.
import type { Db } from './db.ts';
import type { NoticeMore } from './notify.ts';
import { PROVIDER_INFO, type Provider, type Settings, type WindowState } from '../../shared/types.ts';
import { systemClock, when, type Clock } from './ntfyStatus.ts';

export interface UsageReading {
  provider: Provider;
  window: WindowState;
  week: WindowState;
  /** Hit the provider's own limit: when it lifts. */
  limitedUntil: number | null;
}

export type UsageEvent = 'reset' | 'soon' | 'level' | 'start' | 'slip';

/** What a usage alert adds to a notice: its own emoji, priority and event name (see urlNotify.ts). */
export interface UsageMore extends NoticeMore {
  emoji: string;
  priority: number;
  event: UsageEvent;
  tags: string[];
}

type Span = 'window' | 'week';

/** One window of one provider, as last seen. */
interface Track {
  resetsAt: number | null;
  /** Its usage when last read: what a reset message says it ended at. */
  pct: number | null;
  /** The levels already told for this window. */
  told: number[];
  /** The "resets soon" reminder was due (told, or skipped because too much was used). */
  soon: boolean;
  /** At the provider's own limit when last read. */
  limited: boolean;
}

const META = 'usageAlertTracks';
/** Two readings of one reset time can be a few minutes apart. */
const SAME_RESET_MS = 10 * 60_000;
/** A reset longer ago than this (Clauto was off then) is no longer news. */
const STALE_MS = 15 * 60_000;
const TICK_MS = 30_000;

/** "14 min", "1 h 20 min", "6 h". */
export function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h >= 10 || !m ? `${Math.round(min / 60)} h` : `${h} h ${m} min`;
}

const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v)}%`);

export interface UsageAlertDeps {
  db: Db;
  settings: () => Settings;
  /** The providers you added, read now. */
  read: () => UsageReading[];
  send: (title: string, body: string, more: UsageMore) => void;
  now?: () => number;
  clock?: (now: number) => Clock;
}

export class UsageAlerts {
  private d: Required<UsageAlertDeps>;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(d: UsageAlertDeps) {
    this.d = { now: Date.now, clock: systemClock, ...d };
  }

  start() {
    this.check();
    this.timer = setInterval(() => this.check(), TICK_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Compares the readings with what was seen last and sends what is due. Never throws. */
  check() {
    try {
      this.run();
    } catch (e) {
      console.error('[usage alerts]', e);
    }
  }

  private run() {
    const s = this.d.settings();
    const now = this.d.now();
    const c = this.d.clock(now);
    const before = this.d.db.getMeta<Record<string, Track>>(META, {});
    const tracks: Record<string, Track> = {};
    const out: { title: string; body: string; more: UsageMore }[] = [];
    for (const r of this.d.read()) {
      for (const span of ['window', 'week'] as const) {
        const key = `${r.provider}:${span}`;
        const { track, sent } = this.step(r, span, before[key], s, now, c);
        tracks[key] = track;
        // Turned off, an alert is still marked as told, so turning them on later doesn't bring old ones.
        if (s.notifications.usage) out.push(...sent);
      }
    }
    if (JSON.stringify(tracks) !== JSON.stringify(before)) this.d.db.setMeta(META, tracks);
    for (const n of out) this.d.send(n.title, n.body, n.more);
  }

  private step(r: UsageReading, span: Span, prev: Track | undefined, s: Settings, now: number, c: Clock) {
    const a = s.usageAlerts;
    const w = r[span];
    const reading = w.resetsAt !== null && w.resetsAt > now ? w.resetsAt : null;
    const used = w.usedPct;
    const levels = span === 'window' ? a.windowAt : a.weekAt;
    const lead = span === 'window' ? a.windowSoonMin * 60_000 : a.weekSoonHours * 3600_000;
    const [min, max] = span === 'window' ? [a.windowMinPct, a.windowMaxPct] : [a.weekMinPct, a.weekMaxPct];
    const inRange = (v: number) => v >= min && v <= max;
    const sent: { title: string; body: string; more: UsageMore }[] = [];
    // Seen for the first time, or a different window than the one remembered: what's past is not news.
    const seed = (): Track => ({
      resetsAt: reading,
      pct: used,
      told: used === null ? [] : levels.filter((l) => used >= l),
      soon: reading !== null && lead > 0 && reading - now <= lead,
      limited: !!r.limitedUntil,
    });

    // The reading still puts the reset a little later than remembered: the same window, not over yet.
    const same = reading !== null && prev?.resetsAt != null && Math.abs(reading - prev.resetsAt) < SAME_RESET_MS;
    let t: Track;
    if (!prev) t = seed();
    else if (prev.resetsAt !== null && now >= prev.resetsAt && !same) {
      // A reset is told by what the window ended at; a limit lifting is news however much was used.
      const ended = prev.pct ?? 0;
      const told = prev.limited ? ended >= min : inRange(ended);
      if ((span === 'window' ? a.windowReset : a.weekReset) && now - prev.resetsAt < STALE_MS && told) sent.push(this.reset(r, span, prev, c));
      // With no new window in the reading yet, its percentage is the old window's: not a level passed again.
      t = { resetsAt: reading, pct: used, told: reading === null && used !== null ? levels.filter((l) => used >= l) : [], soon: false, limited: !!r.limitedUntil };
    } else if (reading !== null && prev.resetsAt !== null && !same) t = seed();
    else t = { ...prev, told: [...prev.told], resetsAt: reading ?? prev.resetsAt };

    if (used !== null) {
      // Usage that fell well back (a window with no reset time to go by) has the levels again.
      t.told = t.told.filter((l) => used >= l / 2 && levels.includes(l));
      const passed = levels.filter((l) => used >= l && !t.told.includes(l));
      // Told only with the usage inside the range; either way they are marked, so they don't come later.
      if (passed.length && inRange(used)) sent.push(this.level(r, span, Math.max(...passed), used, reading, c, now));
      t.told.push(...passed);
    }
    if (reading !== null && lead > 0 && reading - now <= lead && !t.soon) {
      t.soon = true;
      if (inRange(used ?? 0)) sent.push(this.soon(r, span, used, reading, c, now));
    }
    t.pct = used ?? t.pct;
    t.limited = !!r.limitedUntil;
    t.told.sort((x, y) => x - y);
    return { track: t, sent };
  }

  private names(r: UsageReading, span: Span) {
    const name = PROVIDER_INFO[r.provider].short;
    const win = span === 'week' ? 'week' : PROVIDER_INFO[r.provider].windowName.toLowerCase();
    return { name, win };
  }

  /** The other span's line, for context. */
  private other(r: UsageReading, span: Span, c: Clock) {
    const o = span === 'window' ? r.week : r.window;
    const label = span === 'window' ? 'Week' : PROVIDER_INFO[r.provider].windowName;
    return `${label} ${pct(o.usedPct)}${o.resetsAt && o.resetsAt > c.now ? ` · resets ${when(o.resetsAt, c)}` : ''}`;
  }

  private reset(r: UsageReading, span: Span, prev: Track, c: Clock) {
    const { name, win } = this.names(r, span);
    const title = prev.limited ? `${name} is back: its ${win} reset` : `${name}'s ${win} reset`;
    const ended = prev.pct === null ? '' : ` It ended at ${pct(prev.pct)}.`;
    const body = prev.limited ? `The limit is lifted.${ended}` : span === 'window' ? `A fresh window starts with the next message.${ended}` : `A fresh week starts now.${ended}`;
    return { title, body, more: { emoji: 'arrows_counterclockwise', priority: prev.limited ? 4 : 3, event: 'reset' as const, tags: [name], path: '/', lines: [body, this.other(r, span, c)] } };
  }

  private soon(r: UsageReading, span: Span, used: number | null, at: number, c: Clock, now: number) {
    const { name, win } = this.names(r, span);
    const title = `${name}'s ${win} resets in ${duration(at - now)}`;
    const body = used === null ? `At ${when(at, c)}.` : `${pct(used)} used, ${pct(Math.max(0, 100 - used))} left to use before ${when(at, c)}.`;
    return { title, body, more: { emoji: 'alarm_clock', priority: 3, event: 'soon' as const, tags: [name], path: '/', lines: [body, this.other(r, span, c)] } };
  }

  private level(r: UsageReading, span: Span, level: number, used: number, at: number | null, c: Clock, now: number) {
    const { name, win } = this.names(r, span);
    const title = level >= 100 ? `${name} used all of its ${win}` : `${name} is at ${pct(used)} of its ${win}`;
    const body = at ? `It resets ${when(at, c)}, in ${duration(at - now)}.` : `Passed ${level}%.`;
    return {
      title,
      body,
      more: { emoji: level >= 90 ? 'red_circle' : 'chart_with_upwards_trend', priority: level >= 90 ? 4 : 3, event: 'level' as const, tags: [name], path: '/', lines: [body, this.other(r, span, c)] },
    };
  }
}
