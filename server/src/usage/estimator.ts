import type { Db } from '../db.ts';
import type { Choice, Estimate, Range } from '../../../shared/types.ts';
import type { UsageTracker } from './limits.ts';

const EFFORT_IDX: Record<string, number> = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
const EFFORT_MULT = [1, 1.5, 2.2, 3, 4];
const BASE_UNITS = 0.02;
const TASK_MULT = 20;
/** How many past runs the fit looks at, and how fast old ones fade (half-life in runs). */
const HISTORY = 400;
const HALF_LIFE = 80;
/** Log-space spread of the priors, and how many runs' worth of weight that belief carries. */
const PRIOR_SIGMA = 1;
const PRIOR_WEIGHT = 2;
/** The range shown is p10–p90. */
const Z = 1.2816;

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

/** Model family, so "sonnet" and "claude-sonnet-4-5" share what was learned. */
export function family(model: string): string {
  const m = model.toLowerCase();
  return m.match(/haiku|sonnet|opus|fable/)?.[0] ?? m;
}

export interface Features {
  tokens: number;
  effort: number;
  tier: number;
  complexity: number;
  task: number;
  /** Older runs lack these; the fit reads them from the run row instead. */
  model?: string;
  projectId?: number | null;
}

export function features(prompt: string, choice: Choice, kind: 'prompt' | 'task', projectId: number | null = null): Features {
  return {
    tokens: Math.ceil(prompt.length / 4),
    effort: EFFORT_IDX[choice.effort] ?? 1,
    tier: tier(choice.model),
    complexity: choice.complexity,
    task: kind === 'task' ? 1 : 0,
    model: family(choice.model),
    projectId,
  };
}

export function priorUnits(f: Features): Range {
  const mid =
    BASE_UNITS *
    f.tier *
    EFFORT_MULT[f.effort] *
    (f.task ? TASK_MULT : 1) *
    Math.pow(1 + f.tokens / 1500, 0.35) *
    (0.6 + f.complexity);
  const k = Math.exp(Z * PRIOR_SIGMA);
  return { lo: mid / k, mid, hi: mid * k };
}

/**
 * Solve (XᵀWX + diag(λ)) w = XᵀWy by Gauss-Jordan elimination.
 * Returns the weights and the inverse of the left-hand matrix (for leave-one-out residuals).
 */
export function ridge(X: number[][], y: number[], lambda: number | number[] = 0.5, weights?: number[]): { w: number[]; inv: number[][] } {
  const d = X[0].length;
  const lam = (i: number) => (Array.isArray(lambda) ? lambda[i] : lambda);
  const A = Array.from({ length: d }, (_, i) =>
    Array.from({ length: 2 * d + 1 }, (_, j) => (j === i ? lam(i) : j === d + i ? 1 : 0)),
  );
  for (let r = 0; r < X.length; r++) {
    const wr = weights?.[r] ?? 1;
    for (let i = 0; i < d; i++) {
      for (let j = 0; j < d; j++) A[i][j] += wr * X[r][i] * X[r][j];
      A[i][2 * d] += wr * X[r][i] * y[r];
    }
  }
  for (let c = 0; c < d; c++) {
    let piv = c;
    for (let r = c + 1; r < d; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) A[c][c] = 1e-12;
    const p = A[c][c];
    for (let j = 0; j <= 2 * d; j++) A[c][j] /= p;
    for (let r = 0; r < d; r++) {
      if (r === c) continue;
      const k = A[r][c];
      if (k) for (let j = 0; j <= 2 * d; j++) A[r][j] -= k * A[c][j];
    }
  }
  return { w: A.map((row) => row[2 * d]), inv: A.map((row) => row.slice(d, 2 * d)) };
}

interface Model {
  w: number[];
  models: string[];
  projects: number[];
  sigma: number;
  n: number;
}

interface Row {
  id: number;
  features: string;
  cost_units: number;
  model: string;
  project_id: number | null;
}

/**
 * Predicts a run's cost in units as a p10–p90 range. It starts from priors and
 * learns a correction from every finished run: an overall offset, one per model
 * and per project, and slopes for effort, prompt size, complexity and kind.
 * The ridge penalty pulls each part toward the prior, so a single run already
 * moves the estimate and each further run moves it less; recent runs count more.
 */
export class Estimator {
  private db: Db;
  private usage: UsageTracker;
  private cache: { model: Model | null; count: number; lastId: number } | null = null;

  constructor(db: Db, usage: UsageTracker) {
    this.db = db;
    this.usage = usage;
  }

  invalidate() {
    this.cache = null;
  }

  private vec(f: Features, m: Pick<Model, 'models' | 'projects'>): number[] {
    const base = [1, (f.effort - 2) / 2, Math.log1p(f.tokens) - 5, f.complexity - 0.5, f.task];
    const fam = f.model ? family(f.model) : '';
    return [
      ...base,
      ...m.models.map((x) => (x === fam ? 1 : 0)),
      ...m.projects.map((x) => (x === f.projectId ? 1 : 0)),
    ];
  }

  private fit(): Model | null {
    const rows = this.db.sql
      .prepare(
        `SELECT id, features, cost_units, model, project_id FROM runs
         WHERE status = 'done' AND cost_units > 0 AND features IS NOT NULL AND kind != 'probe'
         ORDER BY id DESC LIMIT ${HISTORY}`,
      )
      .all() as unknown as Row[];
    const count = rows.length;
    const lastId = rows[0]?.id ?? 0;
    const cached = this.cache;
    if (cached && cached.count === count && cached.lastId === lastId) return cached.model;
    let model: Model | null = null;
    if (count > 0) {
      const fs = rows.map((r) => {
        const f = JSON.parse(r.features) as Features;
        return { ...f, model: family(r.model), projectId: r.project_id };
      });
      const shape = {
        models: [...new Set(fs.map((f) => f.model))],
        projects: [...new Set(fs.map((f) => f.projectId).filter((p): p is number => p !== null))],
      };
      const X = fs.map((f) => this.vec(f, shape));
      // Learn the gap between what happened and the prior, in log space.
      const y = rows.map((r, i) => Math.log(r.cost_units) - Math.log(priorUnits(fs[i]).mid));
      const wt = rows.map((_, i) => Math.pow(0.5, i / HALF_LIFE));
      // The overall offset moves fastest, per-model and per-project offsets next, slopes need the most evidence.
      const lambda = X[0].map((_, j) => (j === 0 ? 1 : j < 5 ? 6 : 2));
      const { w, inv } = ridge(X, y, lambda, wt);
      // Leave-one-out residuals, so the range reflects how well it predicts runs it hasn't seen.
      let ss = PRIOR_WEIGHT * PRIOR_SIGMA ** 2;
      let sw = PRIOR_WEIGHT;
      X.forEach((x, i) => {
        const pred = x.reduce((s, v, j) => s + v * w[j], 0);
        const h = wt[i] * x.reduce((s, xi, a) => s + xi * inv[a].reduce((t, v, b) => t + v * x[b], 0), 0);
        const loo = (y[i] - pred) / Math.max(0.05, 1 - h);
        ss += wt[i] * loo * loo;
        sw += wt[i];
      });
      model = { w, ...shape, sigma: Math.max(0.15, Math.sqrt(ss / sw)), n: count };
    }
    this.cache = { model, count, lastId };
    return model;
  }

  estimate(f: Features): Estimate {
    const model = this.fit();
    let units: Range;
    let basis: Estimate['basis'] = 'prior';
    if (model) {
      const mid = priorUnits(f).mid * Math.exp(this.vec(f, model).reduce((s, v, j) => s + v * model.w[j], 0));
      const k = Math.exp(Z * model.sigma);
      units = { lo: mid / k, mid, hi: mid * k };
      basis = 'model';
    } else {
      units = priorUnits(f);
    }
    const w = this.usage.ratio('window');
    const k = this.usage.ratio('week');
    const scale = (r: Range, m: number): Range => ({ lo: r.lo * m, mid: r.mid * m, hi: r.hi * m });
    return {
      units,
      window: scale(units, w.value),
      week: scale(units, k.value),
      basis,
      samples: model?.n ?? 0,
      calibrated: w.learned || k.learned,
    };
  }
}
