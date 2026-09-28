import type { Db } from '../db.ts';
import type { Choice, Estimate, ProviderId, Range } from '../../../shared/types.ts';
import type { UsageTracker } from './limits.ts';

const EFFORT_IDX: Record<string, number> = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
const EFFORT_MULT = [1, 1.5, 2.2, 3, 4];
const BASE_UNITS: Record<ProviderId, number> = { claude: 0.02, antigravity: 0.012 };
const TASK_MULT = 20;
const MIN_SAMPLES = 10;

export function tier(model: string): number {
  const m = model.toLowerCase();
  if (/haiku/.test(m)) return 1;
  if (/opus|fable/.test(m)) return 5;
  if (/sonnet/.test(m)) return 3;
  if (/flash/.test(m)) return 0.3;
  if (/pro/.test(m)) return 2;
  if (/gpt-oss/.test(m)) return 0.1;
  return 3;
}

export interface Features {
  tokens: number;
  effort: number;
  tier: number;
  complexity: number;
  task: number;
}

export function features(prompt: string, choice: Choice, kind: 'prompt' | 'task'): Features {
  return {
    tokens: Math.ceil(prompt.length / 4),
    effort: EFFORT_IDX[choice.effort] ?? 1,
    tier: tier(choice.model),
    complexity: choice.complexity,
    task: kind === 'task' ? 1 : 0,
  };
}

function vec(f: Features): number[] {
  return [1, Math.log1p(f.tokens), f.effort / 4, Math.log(f.tier), f.complexity, f.task];
}

export function priorUnits(p: ProviderId, f: Features): Range {
  const mid =
    BASE_UNITS[p] *
    f.tier *
    EFFORT_MULT[f.effort] *
    (f.task ? TASK_MULT : 1) *
    Math.pow(1 + f.tokens / 1500, 0.35) *
    (0.6 + f.complexity);
  return { lo: mid * 0.5, mid, hi: mid * 2 };
}

/** Solve (XᵀX + λI) w = Xᵀy by Gaussian elimination. */
export function ridge(X: number[][], y: number[], lambda = 0.5): number[] {
  const d = X[0].length;
  const A = Array.from({ length: d }, (_, i) => Array.from({ length: d + 1 }, (_, j) => (j < d && i === j && i > 0 ? lambda : 0)));
  for (let r = 0; r < X.length; r++)
    for (let i = 0; i < d; i++) {
      for (let j = 0; j < d; j++) A[i][j] += X[r][i] * X[r][j];
      A[i][d] += X[r][i] * y[r];
    }
  for (let c = 0; c < d; c++) {
    let piv = c;
    for (let r = c + 1; r < d; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) A[c][c] = 1e-12;
    for (let r = 0; r < d; r++) {
      if (r === c) continue;
      const k = A[r][c] / A[c][c];
      for (let j = c; j <= d; j++) A[r][j] -= k * A[c][j];
    }
  }
  return A.map((row, i) => row[d] / row[i]);
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

interface Model {
  w: number[];
  q25: number;
  q75: number;
  n: number;
}

/**
 * Predicts a run's cost in units as a p25–p75 range: priors at first, then a
 * log-space ridge regression fitted on this machine's own finished runs.
 */
export class Estimator {
  private db: Db;
  private usage: UsageTracker;
  private cache = new Map<ProviderId, { model: Model | null; count: number }>();

  constructor(db: Db, usage: UsageTracker) {
    this.db = db;
    this.usage = usage;
  }

  invalidate() {
    this.cache.clear();
  }

  private fit(p: ProviderId): Model | null {
    const rows = this.db.sql
      .prepare(
        `SELECT features, cost_units FROM runs
         WHERE provider = ? AND status = 'done' AND cost_units > 0 AND features IS NOT NULL AND kind != 'probe'
         ORDER BY id DESC LIMIT 400`,
      )
      .all(p) as { features: string; cost_units: number }[];
    const count = rows.length;
    const cached = this.cache.get(p);
    if (cached && cached.count === count) return cached.model;
    let model: Model | null = null;
    if (count >= MIN_SAMPLES) {
      const X = rows.map((r) => vec(JSON.parse(r.features)));
      const y = rows.map((r) => Math.log(r.cost_units));
      const w = ridge(X, y);
      const res = X.map((x, i) => y[i] - x.reduce((s, v, j) => s + v * w[j], 0)).sort((a, b) => a - b);
      model = { w, q25: quantile(res, 0.25), q75: quantile(res, 0.75), n: count };
    }
    this.cache.set(p, { model, count });
    return model;
  }

  estimate(p: ProviderId, f: Features): Estimate {
    const model = this.fit(p);
    let units: Range;
    let basis: Estimate['basis'] = 'prior';
    if (model) {
      const z = vec(f).reduce((s, v, j) => s + v * model.w[j], 0);
      // Keep the band at least ±20% wide so it never claims false precision.
      const lo = Math.min(model.q25, -0.18);
      const hi = Math.max(model.q75, 0.18);
      units = { lo: Math.exp(z + lo), mid: Math.exp(z), hi: Math.exp(z + hi) };
      basis = 'model';
    } else {
      units = priorUnits(p, f);
    }
    const w = this.usage.ratio(p, 'window');
    const k = this.usage.ratio(p, 'week');
    const scale = (r: Range, m: number): Range => ({ lo: r.lo * m, mid: r.mid * m, hi: r.hi * m });
    return {
      units,
      window: scale(units, w.value),
      week: scale(units, k.value),
      basis,
      samples: model?.n ?? this.cache.get(p)?.count ?? 0,
      calibrated: w.learned || k.learned,
    };
  }
}
