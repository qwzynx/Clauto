import type { Db } from '../db.ts';
import type { ProviderId, UsageState, WindowState } from '../../../shared/types.ts';
import type { RateInfo } from '../providers/types.ts';

export const WINDOW_MS = 5 * 3600_000;
export const WEEK_MS = 7 * 24 * 3600_000;

type Kind = 'window' | 'week';

interface Acc {
  resetsAt: number | null;
  startPct: number | null;
  units: number;
}

interface Meta {
  window: WindowState;
  week: WindowState;
  source: 'server' | 'local' | 'none';
  updatedAt: number | null;
  rateLimitedUntil: number | null;
  weeklyCapHit: boolean;
  /** Learned conversion from cost units to % of each limit. */
  ratio: Record<Kind, number | null>;
  learned: Record<Kind, number>;
  acc: Record<Kind, Acc>;
  /** Clauto's own accounting, used when the CLI doesn't report limits (Antigravity). */
  local: { windowStart: number | null; windowUnits: number; weekStart: number | null; weekUnits: number };
}

/** Starting guesses (percent per cost unit) until real data arrives. */
const PRIOR_RATIO: Record<ProviderId, Record<Kind, number>> = {
  claude: { window: 2.5, week: 0.25 },
  antigravity: { window: 20, week: 2 },
};

function fresh(): Meta {
  return {
    window: { usedPct: null, resetsAt: null },
    week: { usedPct: null, resetsAt: null },
    source: 'none',
    updatedAt: null,
    rateLimitedUntil: null,
    weeklyCapHit: false,
    ratio: { window: null, week: null },
    learned: { window: 0, week: 0 },
    acc: { window: { resetsAt: null, startPct: null, units: 0 }, week: { resetsAt: null, startPct: null, units: 0 } },
    local: { windowStart: null, windowUnits: 0, weekStart: null, weekUnits: 0 },
  };
}

export class UsageTracker {
  private db: Db;
  now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  private load(p: ProviderId): Meta {
    const m = this.db.getMeta<Meta | null>(`usage:${p}`, null);
    return m ? { ...fresh(), ...m } : fresh();
  }

  private save(p: ProviderId, m: Meta) {
    this.db.setMeta(`usage:${p}`, m);
  }

  /**
   * Current view, with windows that have passed their reset time rolled over to 0%.
   * The weekly limit resets on a fixed schedule, so its next reset stays known; a
   * 5-hour window only starts with the next message, so its reset is unknown until then.
   */
  state(p: ProviderId): UsageState {
    const m = this.load(p);
    const now = this.now();
    const roll = (w: WindowState, kind: Kind): WindowState => {
      if (w.resetsAt === null || w.resetsAt > now) return w;
      return { usedPct: 0, resetsAt: kind === 'week' ? w.resetsAt + (Math.floor((now - w.resetsAt) / WEEK_MS) + 1) * WEEK_MS : null };
    };
    if (m.source === 'local') this.rollLocal(m);
    const window = m.source === 'local' ? this.localWindow(p, m, 'window') : roll(m.window, 'window');
    const week = m.source === 'local' ? this.localWindow(p, m, 'week') : roll(m.week, 'week');
    // The current % is exact with server data; "calibrated" refers to converting run costs into %.
    const calibrated = m.learned.window > 0 || m.learned.week > 0;
    return {
      provider: p,
      window,
      week,
      source: m.source,
      calibrated,
      updatedAt: m.updatedAt,
      rateLimitedUntil: m.rateLimitedUntil && m.rateLimitedUntil > now ? m.rateLimitedUntil : null,
      weeklyCapHit: m.weeklyCapHit,
    };
  }

  ratio(p: ProviderId, kind: Kind): { value: number; learned: boolean } {
    const r = this.load(p).ratio[kind];
    return r ? { value: r, learned: true } : { value: PRIOR_RATIO[p][kind], learned: false };
  }

  unitsToPct(p: ProviderId, units: number): { window: number; week: number; calibrated: boolean } {
    const w = this.ratio(p, 'window');
    const k = this.ratio(p, 'week');
    return { window: units * w.value, week: units * k.value, calibrated: w.learned || k.learned };
  }

  /**
   * Record a finished run. Returns the run's usage in % of the window and week.
   * With server data (Claude) the % comes from the provider and the unit→% ratio
   * is learned from how utilization moves between runs.
   */
  recordRun(p: ProviderId, units: number, rate: RateInfo | null): { window: number; week: number } {
    const m = this.load(p);
    const now = this.now();
    this.rollLocal(m);
    if (m.local.windowStart === null) m.local.windowStart = now;
    if (m.local.weekStart === null) m.local.weekStart = now;
    m.local.windowUnits += units;
    m.local.weekUnits += units;

    if (rate && (rate.windowPct !== null || rate.weekPct !== null)) {
      m.source = 'server';
      this.learn(m, 'window', rate.windowPct, rate.windowResetsAt, units, 2);
      this.learn(m, 'week', rate.weekPct, rate.weekResetsAt, units, 1);
      if (rate.windowPct !== null) m.window = { usedPct: rate.windowPct, resetsAt: rate.windowResetsAt };
      if (rate.weekPct !== null) m.week = { usedPct: rate.weekPct, resetsAt: rate.weekResetsAt };
      if (rate.status === 'allowed') m.rateLimitedUntil = null;
    } else if (m.source !== 'server') {
      m.source = 'local';
    }
    m.updatedAt = now;
    this.save(p, m);
    const s = this.state(p);
    this.snapshot(p, s);
    const r = this.unitsToPct(p, units);
    return { window: r.window, week: r.week };
  }

  /** Apply a rate-limit report that arrived without a run (e.g. a probe or a rejection). */
  applyRate(p: ProviderId, rate: RateInfo) {
    const m = this.load(p);
    m.source = 'server';
    if (rate.windowPct !== null) m.window = { usedPct: rate.windowPct, resetsAt: rate.windowResetsAt };
    if (rate.weekPct !== null) m.week = { usedPct: rate.weekPct, resetsAt: rate.weekResetsAt };
    if (rate.status === 'rejected') {
      const resets = [rate.windowResetsAt, rate.weekResetsAt].filter((x): x is number => !!x && x > this.now());
      m.rateLimitedUntil = resets.length ? Math.min(...resets) : null;
    }
    m.updatedAt = this.now();
    this.save(p, m);
    this.snapshot(p, this.state(p));
  }

  markRateLimited(p: ProviderId, until: number | null) {
    const m = this.load(p);
    const now = this.now();
    // Unknown reset: wait for the weekly reset if the week is used up, else for the 5-hour window; or check back later.
    const st = this.state(p);
    const future = (t: number | null) => (t !== null && t > now ? t : null);
    const weekFull = st.week.usedPct !== null && st.week.usedPct >= 100;
    m.rateLimitedUntil = until ?? (weekFull ? future(st.week.resetsAt) : null) ?? future(st.window.resetsAt);
    if (m.source === 'local') {
      // Hitting the limit tells us what 100% of the window is in units.
      if (m.local.windowUnits > 0) {
        m.ratio.window = 100 / m.local.windowUnits;
        m.learned.window++;
      }
      m.rateLimitedUntil = until ?? (m.local.windowStart ? m.local.windowStart + WINDOW_MS : null);
    }
    m.updatedAt = now;
    this.save(p, m);
  }

  clearRateLimited(p: ProviderId) {
    const m = this.load(p);
    m.rateLimitedUntil = null;
    this.save(p, m);
  }

  /** The user types in what the provider's own usage screen shows. */
  calibrate(p: ProviderId, windowPct: number | null, weekPct: number | null) {
    const m = this.load(p);
    this.rollLocal(m);
    if (windowPct !== null && m.local.windowUnits > 0 && windowPct > 0) {
      m.ratio.window = windowPct / m.local.windowUnits;
      m.learned.window++;
    }
    if (weekPct !== null && m.local.weekUnits > 0 && weekPct > 0) {
      m.ratio.week = weekPct / m.local.weekUnits;
      m.learned.week++;
    }
    if (m.source !== 'server') {
      m.source = 'local';
      if (windowPct !== null && m.local.windowStart === null) m.local.windowStart = this.now();
      if (weekPct !== null && m.local.weekStart === null) m.local.weekStart = this.now();
    } else {
      if (windowPct !== null) m.window.usedPct = windowPct;
      if (weekPct !== null) m.week.usedPct = weekPct;
    }
    m.updatedAt = this.now();
    this.save(p, m);
  }

  setWeeklyCapHit(p: ProviderId, hit: boolean) {
    const m = this.load(p);
    m.weeklyCapHit = hit;
    this.save(p, m);
  }

  private learn(m: Meta, kind: Kind, pct: number | null, resetsAt: number | null, units: number, minDelta: number) {
    if (pct === null) return;
    const acc = m.acc[kind];
    if (acc.resetsAt !== resetsAt || acc.startPct === null || pct < acc.startPct) {
      m.acc[kind] = { resetsAt, startPct: pct, units: 0 };
      return;
    }
    acc.units += units;
    const delta = pct - acc.startPct;
    if (delta >= minDelta && acc.units > 0) {
      let obs = delta / acc.units;
      const prev = m.ratio[kind];
      // Usage from outside Clauto inflates single observations; clamp and smooth.
      if (prev) obs = Math.min(Math.max(obs, prev / 5), prev * 5);
      m.ratio[kind] = prev ? prev * 0.7 + obs * 0.3 : obs;
      m.learned[kind]++;
      m.acc[kind] = { resetsAt, startPct: pct, units: 0 };
    }
  }

  private rollLocal(m: Meta) {
    const now = this.now();
    if (m.local.windowStart !== null && now - m.local.windowStart >= WINDOW_MS) {
      m.local.windowStart = null;
      m.local.windowUnits = 0;
    }
    if (m.local.weekStart !== null && now - m.local.weekStart >= WEEK_MS) {
      m.local.weekStart = null;
      m.local.weekUnits = 0;
    }
  }

  private localWindow(p: ProviderId, m: Meta, kind: Kind): WindowState {
    const start = kind === 'window' ? m.local.windowStart : m.local.weekStart;
    const units = kind === 'window' ? m.local.windowUnits : m.local.weekUnits;
    if (start === null) return { usedPct: 0, resetsAt: null };
    const ratio = m.ratio[kind] ?? PRIOR_RATIO[p][kind];
    return { usedPct: Math.min(100, Math.round(units * ratio * 10) / 10), resetsAt: start + (kind === 'window' ? WINDOW_MS : WEEK_MS) };
  }

  private snapshot(p: ProviderId, s: UsageState) {
    this.db.sql
      .prepare(
        'INSERT INTO usage_snapshots (ts, provider, window_pct, window_resets, week_pct, week_resets, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(this.now(), p, s.window.usedPct, s.window.resetsAt, s.week.usedPct, s.week.resetsAt, s.source);
  }
}
