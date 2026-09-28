import type { Db } from './db.ts';
import type { Estimate, ProviderId, Stats } from '../../shared/types.ts';

export function startOfWeek(d = new Date()): number {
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

export function computeStats(db: Db): Stats {
  const q = db.sql;
  const weekStart = startOfWeek();

  const tasksThisWeek = (
    q.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE state IN ('testing','done') AND updated_at >= ?`).get(weekStart) as { n: number }
  ).n;

  const avg = q
    .prepare(`SELECT AVG(usage_pct) AS a FROM (SELECT usage_pct FROM tasks WHERE state IN ('testing','done') AND usage_pct > 0 ORDER BY id DESC LIMIT 30)`)
    .get() as { a: number | null };

  const runs = q
    .prepare(`SELECT kind, provider, estimate, actual_window FROM runs WHERE estimate IS NOT NULL AND actual_window IS NOT NULL AND status = 'done' ORDER BY id DESC LIMIT 60`)
    .all() as { kind: string; provider: ProviderId; estimate: string; actual_window: number }[];
  const pairs = runs
    .map((r) => ({ kind: r.kind, provider: r.provider, e: JSON.parse(r.estimate) as Estimate, actual: r.actual_window }))
    .filter((r) => r.e.window);
  const hits = pairs.slice(0, 40).filter((r) => r.actual >= r.e.window!.lo && r.actual <= r.e.window!.hi).length;

  const runsToday = (q.prepare(`SELECT COUNT(*) AS n FROM runs WHERE started_at >= ? AND kind != 'probe'`).get(startOfDay()) as { n: number }).n;

  const since = Date.now() - 7 * 24 * 3600_000;
  const usageSeries = (['claude', 'antigravity'] as ProviderId[]).map((provider) => {
    const rows = q
      .prepare('SELECT ts, window_pct, week_pct FROM usage_snapshots WHERE provider = ? AND ts >= ? ORDER BY ts')
      .all(provider, since) as { ts: number; window_pct: number | null; week_pct: number | null }[];
    const step = Math.max(1, Math.ceil(rows.length / 300));
    return {
      provider,
      points: rows.filter((_, i) => i % step === 0 || i === rows.length - 1).map((r) => ({ t: r.ts, window: r.window_pct, week: r.week_pct })),
    };
  });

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
    estVsActual: pairs.map((r) => ({ est: r.e.window!.mid, lo: r.e.window!.lo, hi: r.e.window!.hi, actual: r.actual, kind: r.kind, provider: r.provider })).reverse(),
    tasksPerDay: [...perDay.entries()].map(([day, v]) => ({ day, ...v })),
  };
}
