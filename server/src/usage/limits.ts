import type { Db } from '../db.ts';
import type { Provider, UsageState, WindowState } from '../../../shared/types.ts';
import type { RateInfo, Tokens } from '../claude/types.ts';
import { metaKey } from '../providers.ts';

export const WINDOW_MS = 5 * 3600_000;
export const WEEK_MS = 7 * 24 * 3600_000;

type Kind = 'window' | 'week';

interface Acc {
  resetsAt: number | null;
  startPct: number | null;
  units: number;
  /** When the stretch started, for measuring everything spent on the machine since (see SpendSource). */
  since?: number | null;
}

/** One measured stretch: `units` were spent while the limit moved `delta` points. */
interface Obs {
  units: number;
  delta: number;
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
  obs: Record<Kind, Obs[]>;
  /** Bumped when the way ratios are learned changes, so ratios learned the old way are dropped. */
  v?: number;
  /** Clauto's own accounting, used when the CLI hasn't reported limits. */
  local: Spend;
  /** What API-billed runs spent (USD), kept apart from subscription use. */
  api?: Spend;
}

interface Spend {
  windowStart: number | null;
  windowUnits: number;
  weekStart: number | null;
  weekUnits: number;
}

/** With API billing: the spend (USD) that counts as 100% of each window. */
export interface ApiBudget {
  windowUsd: number;
  weekUsd: number;
}

/** Everything Claude Code spent on this machine, Clauto's runs and the user's own sessions alike (see LocalSpend). */
export interface SpendSource {
  readonly available: boolean;
  refresh(): Promise<void>;
  /** Units spent after `from`, up to and including `to`. */
  between(from: number, to: number): number;
}

/** API rate limits are per minute; after a 429 wait about this long. */
const API_BACKOFF_MS = 60_000;

/** Starting guesses (percent per cost unit) until real data arrives. Codex's and Antigravity's units are token units, whose % per unit is a guess of its own. */
const PRIOR_RATIO: Record<Provider, Record<Kind, number>> = {
  claude: { window: 2.5, week: 0.25 },
  codex: { window: 1.5, week: 0.15 },
  antigravity: { window: 1.5, week: 0.15 },
};

/**
 * What a Codex run spent in units shaped like list prices ($1.25 per MTok of input, $0.125 cached, $10 output),
 * so its runs can be compared with one another and the % they moved learned like Claude's cost units.
 * On a ChatGPT plan nothing is billed per run; with an OpenAI API key they are Clauto's estimate of the spend,
 * since Codex reports tokens but not what they cost.
 */
export const codexUnits = (t: Pick<Tokens, 'input' | 'cacheRead' | 'output'>) => (t.input * 1.25 + t.cacheRead * 0.125 + t.output * 10) / 1e6;
/** What an Antigravity run spent in token units ($1.25 per MTok of input, $0.125 cached, $10 output + thinking). */
export const antigravityUnits = (t: Pick<Tokens, 'input' | 'cacheRead' | 'output'> & { thinking?: number }) =>
  (t.input * 1.25 + t.cacheRead * 0.125 + (t.output + (t.thinking ?? 0)) * 10) / 1e6;
/** Plausible bounds, from a small plan (a few dollars per window) to the largest. */
const RATIO_BOUNDS: Record<Kind, [number, number]> = { window: [0.1, 60], week: [0.01, 10] };
/** A stretch is measured once enough was spent to move the limit about this many points. */
const OBS_POINTS = 3;
const MAX_OBS = 40;
/** Claude reports the same reset a few milliseconds apart from one reading to the next. */
const SAME_RESET_MS = 10 * 60_000;
const VERSION = 3;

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
    obs: { window: [], week: [] },
    v: VERSION,
    local: noSpend(),
    api: noSpend(),
  };
}

function noSpend(): Spend {
  return { windowStart: null, windowUnits: 0, weekStart: null, weekUnits: 0 };
}

export class UsageTracker {
  private db: Db;
  now: () => number;
  /** Non-null while runs bill an API key: usage is then exact spend against these budgets. */
  private budget: () => ApiBudget | null;
  private spend: SpendSource | null;
  readonly provider: Provider;

  constructor(db: Db, now: () => number = Date.now, budget: () => ApiBudget | null = () => null, spend: SpendSource | null = null, provider: Provider = 'claude') {
    this.db = db;
    this.now = now;
    this.budget = budget;
    this.spend = spend;
    this.provider = provider;
  }

  /** The machine's spend, when its transcripts can be read. */
  private meter(): SpendSource | null {
    return this.spend?.available ? this.spend : null;
  }

  /** Read new transcript lines, so the next reading is compared with everything spent up to it. */
  async refreshSpend() {
    try {
      await this.meter()?.refresh();
    } catch (e) {
      console.error('[usage] reading Claude Code transcripts:', e);
    }
  }

  private load(): Meta {
    const m = this.db.getMeta<Meta | null>(metaKey('usage', this.provider), null);
    if (!m) return fresh();
    if (m.v !== VERSION) {
      // Ratios learned before v3 blamed the user's own Claude Code sessions on Clauto's runs; start over.
      const f = fresh();
      return { ...f, ...m, ratio: f.ratio, learned: f.learned, acc: f.acc, obs: f.obs, v: VERSION };
    }
    return { ...fresh(), ...m };
  }

  private save(m: Meta) {
    this.db.setMeta(metaKey('usage', this.provider), m);
  }

  /**
   * Current view, with windows that have passed their reset time rolled over to 0%.
   * The weekly limit resets on a fixed schedule, so its next reset stays known; a
   * 5-hour window only starts with the next message, so its reset is unknown until then.
   */
  state(): UsageState {
    const m = this.load();
    const now = this.now();
    const b = this.budget();
    if (b) return this.apiState(m, b);
    const roll = (w: WindowState, kind: Kind): WindowState => {
      if (w.resetsAt === null || w.resetsAt > now) return w;
      return { usedPct: 0, resetsAt: kind === 'week' ? w.resetsAt + (Math.floor((now - w.resetsAt) / WEEK_MS) + 1) * WEEK_MS : null };
    };
    if (m.source === 'local') this.rollLocal(m);
    const window = m.source === 'local' ? this.localWindow(m, 'window') : roll(m.window, 'window');
    const week = m.source === 'local' ? this.localWindow(m, 'week') : roll(m.week, 'week');
    // The current % is exact with server data; "calibrated" refers to converting run costs into %.
    const calibrated = m.learned.window > 0 || m.learned.week > 0;
    return {
      window,
      week,
      source: m.source,
      calibrated,
      updatedAt: m.updatedAt,
      rateLimitedUntil: m.rateLimitedUntil && m.rateLimitedUntil > now ? m.rateLimitedUntil : null,
      weeklyCapHit: m.weeklyCapHit,
      spentUsd: null,
    };
  }

  private apiState(m: Meta, b: ApiBudget): UsageState {
    const now = this.now();
    const spend = this.rolled(m.api ?? noSpend());
    const win = (start: number | null, units: number, usd: number, span: number): WindowState =>
      start === null ? { usedPct: 0, resetsAt: null } : { usedPct: Math.round((units / usd) * 1000) / 10, resetsAt: start + span };
    return {
      window: win(spend.windowStart, spend.windowUnits, b.windowUsd, WINDOW_MS),
      week: win(spend.weekStart, spend.weekUnits, b.weekUsd, WEEK_MS),
      source: 'api',
      calibrated: true,
      updatedAt: m.updatedAt,
      rateLimitedUntil: m.rateLimitedUntil && m.rateLimitedUntil > now ? m.rateLimitedUntil : null,
      weeklyCapHit: m.weeklyCapHit,
      spentUsd: { window: spend.windowUnits, week: spend.weekUnits },
    };
  }

  ratio(kind: Kind): { value: number; learned: boolean } {
    // Cost units are USD at list price, which is exactly what an API key is billed.
    const b = this.budget();
    if (b) return { value: 100 / (kind === 'window' ? b.windowUsd : b.weekUsd), learned: true };
    const r = this.load().ratio[kind];
    return r ? { value: r, learned: true } : { value: PRIOR_RATIO[this.provider][kind], learned: false };
  }

  unitsToPct(units: number): { window: number; week: number; calibrated: boolean } {
    const w = this.ratio('window');
    const k = this.ratio('week');
    return { window: units * w.value, week: units * k.value, calibrated: w.learned || k.learned };
  }

  /**
   * Record a finished run. Returns the run's usage in % of the window and week.
   * With server data the % comes from Claude and the unit→% ratio
   * is learned from how utilization moves between runs.
   */
  recordRun(units: number, rate: RateInfo | null): { window: number; week: number } {
    const m = this.load();
    const now = this.now();
    if (this.budget()) {
      // Rate info under an API key describes no plan limits, so only the spend counts.
      const spend = this.rolled(m.api ?? noSpend());
      spend.windowStart ??= now;
      spend.weekStart ??= now;
      spend.windowUnits += units;
      spend.weekUnits += units;
      m.api = spend;
      if (rate?.status === 'allowed') m.rateLimitedUntil = null;
      m.updatedAt = now;
      this.save(m);
      this.snapshot(this.state());
      const r = this.unitsToPct(units);
      return { window: r.window, week: r.week };
    }
    this.rollLocal(m);
    if (m.local.windowStart === null) m.local.windowStart = now;
    if (m.local.weekStart === null) m.local.weekStart = now;
    m.local.windowUnits += units;
    m.local.weekUnits += units;

    if (rate && (rate.windowPct !== null || rate.weekPct !== null)) {
      m.source = 'server';
      // With the machine's spend readable, the usage polls do the learning: a run reports its reading
      // from somewhere inside the run, so it can't be lined up with what was spent before it.
      if (!this.meter()) {
        this.learn(m, 'window', rate.windowPct, rate.windowResetsAt, units);
        this.learn(m, 'week', rate.weekPct, rate.weekResetsAt, units);
      }
      if (rate.windowPct !== null) m.window = { usedPct: rate.windowPct, resetsAt: rate.windowResetsAt };
      if (rate.weekPct !== null) m.week = { usedPct: rate.weekPct, resetsAt: rate.weekResetsAt };
      if (rate.status === 'allowed') m.rateLimitedUntil = null;
    } else if (m.source !== 'server') {
      m.source = 'local';
    }
    m.updatedAt = now;
    this.save(m);
    const s = this.state();
    this.snapshot(s);
    const r = this.unitsToPct(units);
    return { window: r.window, week: r.week };
  }

  /** Apply a rate-limit report that arrived without a run (a usage check or a rejection). */
  applyRate(rate: RateInfo) {
    if (this.budget()) {
      if (rate.status === 'rejected') this.markRateLimited(null);
      return;
    }
    const m = this.load();
    const now = this.now();
    const changed = m.source !== 'server' || rate.windowPct !== m.window.usedPct || rate.weekPct !== m.week.usedPct;
    m.source = 'server';
    const meter = this.meter();
    if (meter) {
      this.measure(m, meter, 'window', rate.windowPct, rate.windowResetsAt, now);
      this.measure(m, meter, 'week', rate.weekPct, rate.weekResetsAt, now);
    }
    if (rate.windowPct !== null) m.window = { usedPct: rate.windowPct, resetsAt: rate.windowResetsAt };
    if (rate.weekPct !== null) m.week = { usedPct: rate.weekPct, resetsAt: rate.weekResetsAt };
    if (rate.status === 'rejected') {
      const future = (t: number | null): t is number => !!t && t > now;
      // Wait for the limit that is used up; if none reads 100%, for the nearest reset.
      const full = [
        [rate.windowPct, rate.windowResetsAt],
        [rate.weekPct, rate.weekResetsAt],
      ].flatMap(([p, t]) => (p !== null && p >= 100 && future(t) ? [t] : []));
      const resets = [rate.windowResetsAt, rate.weekResetsAt].filter(future);
      m.rateLimitedUntil = full.length ? Math.max(...full) : resets.length ? Math.min(...resets) : null;
    } else if (rate.status === 'allowed') {
      m.rateLimitedUntil = null;
    }
    m.updatedAt = now;
    this.save(m);
    if (changed) this.snapshot(this.state());
  }

  markRateLimited(until: number | null) {
    const m = this.load();
    const now = this.now();
    if (this.budget()) {
      m.rateLimitedUntil = until ?? now + API_BACKOFF_MS;
      m.updatedAt = now;
      this.save(m);
      return;
    }
    // Unknown reset: wait for the weekly reset if the week is used up, else for the 5-hour window; or check back later.
    const st = this.state();
    const future = (t: number | null) => (t !== null && t > now ? t : null);
    const weekFull = st.week.usedPct !== null && st.week.usedPct >= 100;
    m.rateLimitedUntil = until ?? (weekFull ? future(st.week.resetsAt) : null) ?? future(st.window.resetsAt);
    if (m.source === 'local') {
      // Hitting the limit tells us what 100% of the window is in units.
      if (m.local.windowUnits > 0) this.observe(m, 'window', { units: m.local.windowUnits, delta: 100 }, true);
      m.rateLimitedUntil = until ?? (m.local.windowStart ? m.local.windowStart + WINDOW_MS : null);
    }
    m.updatedAt = now;
    this.save(m);
  }

  clearRateLimited() {
    const m = this.load();
    m.rateLimitedUntil = null;
    this.save(m);
  }

  /** The user types in what Claude's own usage screen shows. */
  calibrate(windowPct: number | null, weekPct: number | null) {
    if (this.budget()) return;
    const m = this.load();
    this.rollLocal(m);
    // With live limits the typed % includes outside use too, so it's one more stretch rather than the answer.
    const exact = m.source !== 'server';
    if (windowPct !== null && m.local.windowUnits > 0 && windowPct > 0) this.observe(m, 'window', { units: m.local.windowUnits, delta: windowPct }, exact);
    if (weekPct !== null && m.local.weekUnits > 0 && weekPct > 0) this.observe(m, 'week', { units: m.local.weekUnits, delta: weekPct }, exact);
    if (m.source !== 'server') {
      m.source = 'local';
      if (windowPct !== null && m.local.windowStart === null) m.local.windowStart = this.now();
      if (weekPct !== null && m.local.weekStart === null) m.local.weekStart = this.now();
    } else {
      if (windowPct !== null) m.window.usedPct = windowPct;
      if (weekPct !== null) m.week.usedPct = weekPct;
    }
    m.updatedAt = this.now();
    this.save(m);
  }

  setWeeklyCapHit(hit: boolean) {
    const m = this.load();
    m.weeklyCapHit = hit;
    this.save(m);
  }

  /**
   * The limit moves with Clauto's runs plus anything else on the account (the
   * CLI, the app), so utilization moves can't simply be divided by Clauto's cost.
   * Stretches are closed by how much Clauto spent, never by how far the limit
   * moved, so a burst of outside use doesn't pick its own sample. Outside use
   * only ever inflates a stretch, so the ratio is a low quantile of them.
   * Used only when the machine's spend can't be read (see measure).
   */
  private learn(m: Meta, kind: Kind, pct: number | null, resetsAt: number | null, units: number) {
    if (pct === null) return;
    const acc = m.acc[kind];
    if (!sameReset(acc.resetsAt, resetsAt) || acc.startPct === null || pct < acc.startPct) {
      m.acc[kind] = { resetsAt, startPct: pct, units: 0 };
      return;
    }
    acc.units += units;
    const ratio = m.ratio[kind] ?? PRIOR_RATIO[this.provider][kind];
    if (acc.units * ratio >= OBS_POINTS) {
      this.observe(m, kind, { units: acc.units, delta: pct - acc.startPct });
      m.acc[kind] = { resetsAt, startPct: pct, units: 0 };
    }
  }

  /**
   * Like learn, but each stretch is compared with everything Claude Code spent on this machine,
   * the user's own sessions included, so only use from elsewhere (claude.ai, another computer)
   * still inflates it, and every usage poll can teach the ratio, not only Clauto's runs.
   */
  private measure(m: Meta, meter: SpendSource, kind: Kind, pct: number | null, resetsAt: number | null, now: number) {
    if (pct === null) return;
    const acc = m.acc[kind];
    if (!sameReset(acc.resetsAt, resetsAt) || acc.startPct === null || acc.since == null || pct < acc.startPct) {
      m.acc[kind] = { resetsAt, startPct: pct, units: 0, since: now };
      return;
    }
    acc.units = meter.between(acc.since, now);
    if (acc.units * (m.ratio[kind] ?? PRIOR_RATIO[this.provider][kind]) >= OBS_POINTS) {
      this.observe(m, kind, { units: acc.units, delta: pct - acc.startPct });
      m.acc[kind] = { resetsAt, startPct: pct, units: 0, since: now };
    }
  }

  /** `exact` observations (the user's own numbers, or hitting the limit) replace the history. */
  private observe(m: Meta, kind: Kind, o: Obs, exact = false) {
    m.obs[kind] = exact ? [o] : [...m.obs[kind], o].slice(-MAX_OBS);
    m.learned[kind]++;
    m.ratio.window = fitRatio(m.obs.window, 'window');
    // A week always holds at least a window's worth, so it can't cost more % per unit.
    const week = fitRatio(m.obs.week, 'week');
    m.ratio.week = week !== null && m.ratio.window !== null ? Math.min(week, m.ratio.window) : week;
  }

  /** A copy of `s` with windows that have run their course emptied. */
  private rolled(s: Spend): Spend {
    const now = this.now();
    const r = { ...s };
    if (r.windowStart !== null && now - r.windowStart >= WINDOW_MS) Object.assign(r, { windowStart: null, windowUnits: 0 });
    if (r.weekStart !== null && now - r.weekStart >= WEEK_MS) Object.assign(r, { weekStart: null, weekUnits: 0 });
    return r;
  }

  private rollLocal(m: Meta) {
    m.local = this.rolled(m.local);
  }

  private localWindow(m: Meta, kind: Kind): WindowState {
    const start = kind === 'window' ? m.local.windowStart : m.local.weekStart;
    const units = kind === 'window' ? m.local.windowUnits : m.local.weekUnits;
    if (start === null) return { usedPct: 0, resetsAt: null };
    const ratio = m.ratio[kind] ?? PRIOR_RATIO[this.provider][kind];
    return { usedPct: Math.min(100, Math.round(units * ratio * 10) / 10), resetsAt: start + (kind === 'window' ? WINDOW_MS : WEEK_MS) };
  }

  private snapshot(s: UsageState) {
    this.db.sql
      .prepare(
        'INSERT INTO usage_snapshots (ts, window_pct, window_resets, week_pct, week_resets, source, provider) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(this.now(), s.window.usedPct, s.window.resetsAt, s.week.usedPct, s.week.resetsAt, s.source, this.provider);
  }
}

/** Two readings belong to the same window when their resets agree to within a few minutes. */
function sameReset(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && Math.abs(a - b) < SAME_RESET_MS;
}

/** Unit-weighted 25th percentile of the observed ratios, within plausible bounds. */
export function fitRatio(obs: Obs[], kind: Kind): number | null {
  if (!obs.length) return null;
  // Utilization comes in whole points: a stretch that moved 0 still used up to about half a point.
  const pts = obs.map((o) => ({ r: Math.max(o.delta, 0.5) / o.units, w: o.units })).sort((a, b) => a.r - b.r);
  const total = pts.reduce((s, p) => s + p.w, 0);
  let acc = 0;
  let r = pts[pts.length - 1].r;
  for (const p of pts) {
    acc += p.w;
    if (acc >= total * 0.25) {
      r = p.r;
      break;
    }
  }
  const [lo, hi] = RATIO_BOUNDS[kind];
  return Math.min(hi, Math.max(lo, r));
}
