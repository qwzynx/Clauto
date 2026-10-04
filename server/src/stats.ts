import type { Db } from './db.ts';
import type { Estimate, Stats } from '../../shared/types.ts';

const WEEK_MS = 7 * 24 * 3600_000;

/** When this week began: the weekly limit's last reset when it is known, else Monday 00:00. */
export function startOfWeek(d = new Date(), resetsAt?: number | null): number {
  if (resetsAt != null) return d.getTime() - ((((d.getTime() - resetsAt) % WEEK_MS) + WEEK_MS) % WEEK_MS);
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // Monday
  return x.getTime();
}

function startOfDay(d = new Date()): number {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.getTime();
}

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** `windowRatio` converts cost units to % of the 5-hour window for the chart. */
export function computeStats(db: Db, windowRatio: number, weekResetsAt?: number | null): Stats {
  const q = db.sql;
  const weekStart = startOfWeek(new Date(), weekResetsAt);

  const tasksThisWeek = (
    q.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE state IN ('testing','done') AND updated_at >= ?`).get(weekStart) as { n: number }
  ).n;

  const avg = q
    .prepare(`SELECT AVG(usage_pct) AS a FROM (SELECT usage_pct FROM tasks WHERE state IN ('testing','done') AND usage_pct > 0 ORDER BY id DESC LIMIT 30)`)
    .get() as { a: number | null };

  const runs = q
    .prepare(`SELECT kind, estimate, cost_units FROM runs WHERE estimate IS NOT NULL AND cost_units > 0 AND status = 'done' ORDER BY id DESC LIMIT 60`)
    .all() as { kind: string; estimate: string; cost_units: number }[];
  // Compared in cost units, with today's unit→% ratio for both sides, so the ratio
  // Clauto knew when a run started doesn't blur how well the run's cost was predicted.
  const pairs = runs.map((r) => ({ kind: r.kind, e: (JSON.parse(r.estimate) as Estimate).units, actual: r.cost_units }));
  const hits = pairs.slice(0, 40).filter((r) => r.actual >= r.e.lo && r.actual <= r.e.hi).length;

  const runsToday = (q.prepare(`SELECT COUNT(*) AS n FROM runs WHERE started_at >= ? AND kind != 'probe'`).get(startOfDay()) as { n: number }).n;

  const since = Date.now() - 7 * 24 * 3600_000;
  const snapshots = q
    .prepare("SELECT ts, window_pct, week_pct FROM usage_snapshots WHERE provider = 'claude' AND ts >= ? ORDER BY ts")
    .all(since) as { ts: number; window_pct: number | null; week_pct: number | null }[];
  const step = Math.max(1, Math.ceil(snapshots.length / 300));
  const usageSeries = snapshots
    .filter((_, i) => i % step === 0 || i === snapshots.length - 1)
    .map((r) => ({ t: r.ts, window: r.window_pct, week: r.week_pct }));
  const codexSnapshots = q.prepare("SELECT ts, window_pct, week_pct FROM usage_snapshots WHERE provider = 'codex' AND ts >= ? ORDER BY ts").all(since) as { ts: number; window_pct: number | null; week_pct: number | null }[];
  const codexStep = Math.max(1, Math.ceil(codexSnapshots.length / 300));
  const codexUsageSeries = codexSnapshots.filter((_, i) => i % codexStep === 0 || i === codexSnapshots.length - 1).map((r) => ({ t: r.ts, window: r.window_pct, week: r.week_pct }));

  const days = 14;
  const firstDay = startOfDay(new Date(Date.now() - (days - 1) * 24 * 3600_000));
  const moves = q
    .prepare(`SELECT ts, to_lane FROM board_events WHERE actor = 'ai' AND ts >= ?`)
    .all(firstDay) as { ts: number; to_lane: string }[];
  const perDay = new Map<string, { testing: number; blocked: number; done: number }>();
  for (let i = 0; i < days; i++) perDay.set(dayKey(firstDay + i * 24 * 3600_000 + 3600_000), { testing: 0, blocked: 0, done: 0 });
  for (const m of moves) {
    const bucket = perDay.get(dayKey(m.ts));
    const lane = m.to_lane.toLowerCase();
    if (!bucket) continue;
    if (lane === 'testing') bucket.testing++;
    else if (lane === 'blocked') bucket.blocked++;
    else if (lane === 'done') bucket.done++;
  }

  return {
    tasksThisWeek,
    avgTaskPct: avg.a,
    estAccuracy: pairs.length >= 3 ? hits / Math.min(40, pairs.length) : null,
    runsToday,
    usageSeries,
    codexUsageSeries,
    estVsActual: pairs
      .map((r) => ({ est: r.e.mid * windowRatio, lo: r.e.lo * windowRatio, hi: r.e.hi * windowRatio, actual: r.actual * windowRatio, kind: r.kind }))
      .reverse(),
    tasksPerDay: [...perDay.entries()].map(([day, v]) => ({ day, ...v })),
  };
}
