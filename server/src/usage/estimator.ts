import type { Db } from '../db.ts';
import type { Choice, Estimate, Provider, Range } from '../../../shared/types.ts';
import { antigravityUnits, codexUnits, type UsageTracker } from './limits.ts';
import { family } from './presets.ts';
import { unknownEstimate } from '../providers.ts';

const EFFORT_IDX: Record<string, number> = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
/** Cost relative to `high`: each step up costs about 1.6× more on real Claude Code runs. */
export const EFFORT_MULT = [0.35, 0.6, 1, 1.6, 2.4];
/** A fresh run on a 1×-priced model at high effort (a Sonnet 5 run is 2× this, about $0.20). */
const BASE_UNITS = 0.1;

/** What a run is for: each kind costs differently for the same prompt, so each learns its own offset. */
export type RunKind = 'prompt' | 'task' | 'ideas' | 'branch';
/**
 * Cost of each kind relative to a single prompt, measured on real runs: a task implements, tests and
 * commits; an ideas run looks around the repository before it writes; a branch check only reads a list.
 */
const KIND_MULT: Record<RunKind, number> = { prompt: 1, task: 5, ideas: 2.5, branch: 0.4 };
/** How many past runs the fit looks at, and how fast old ones fade (half-life in runs). */
const HISTORY = 400;
const HALF_LIFE = 80;
/** Log-space spread of the priors (real runs of the same model and effort vary about this much), and how many runs' worth of weight that belief carries. */
const PRIOR_SIGMA = 1.15;
const PRIOR_WEIGHT = 2;
/** The range shown is p10–p90. */
const Z = 1.2816;

/**
 * List price per model relative to Haiku 4.5 ($1/$5 per MTok; every model keeps the same
 * input:output:cache ratios, so one number covers all token kinds). First match wins.
 */
const PRICES: [RegExp, number][] = [
  [/haiku/, 1],
  [/sonnet-[0-4](?!\d)/, 3],
  [/sonnet/, 2],
  [/opus-5-5/, 4],
  [/opus/, 5],
  [/fable|mythos/, 10],
  [/flash/, 1],
  [/argon/, 2],
  [/gpt-oss/, 1],
];
/** What each alias runs as until a run shows otherwise. */
const ALIASES: Record<string, string> = {
  haiku: 'claude-haiku-4-5',
  sonnet: 'claude-sonnet-5',
  opus: 'claude-opus-5-5',
  fable: 'claude-fable-5-1',
};
/** Opus- and Fable-class models think and explore more per run: about 2.5× the tokens of Sonnet on the same kind of prompt. */
const VOLUME: [RegExp, number][] = [
  [/opus|fable|mythos/, 2.5],
];

export function price(model: string): number {
  const m = model.toLowerCase();
  const id = ALIASES[m] ?? m;
  return PRICES.find(([re]) => re.test(id))?.[1] ?? 2;
}

/** Expected cost of a run on this model relative to a 1×-priced one: price × how many tokens it tends to use. */
export function weight(model: string): number {
  const m = (ALIASES[model.toLowerCase()] ?? model).toLowerCase();
  return price(m) * (VOLUME.find(([re]) => re.test(m))?.[1] ?? 1);
}

/**
 * The model a run mostly paid for: the costliest one of the requested family
 * (subagents and helpers on other models are part of the run's cost, not its model).
 */
export function mainModel(requested: string, models: Record<string, number> | null): string {
  const fam = family(requested);
  const own = Object.entries(models ?? {})
    .filter(([id]) => family(id) === fam)
    .sort((a, b) => b[1] - a[1]);
  return own[0]?.[0] ?? requested;
}

export interface Features {
  tokens: number;
  effort: number;
  /** The model's `weight()`; recomputed from the run's actual model when fitting. */
  tier: number;
  complexity: number;
  task: number;
  /** Older runs lack these; the fit reads them from the run row instead. */
  kind?: RunKind;
  model?: string;
  projectId?: number | null;
}

export function features(prompt: string, choice: Choice, kind: RunKind, projectId: number | null = null): Features {
  return {
    tokens: Math.ceil(prompt.length / 4),
    effort: EFFORT_IDX[choice.effort] ?? 1,
    tier: weight(choice.model),
    complexity: choice.complexity,
    task: kind === 'task' ? 1 : 0,
    kind,
    model: family(choice.model),
    projectId,
  };
}

const kindOf = (f: Features): RunKind => f.kind ?? (f.task ? 'task' : 'prompt');

/** Calibrated on real Claude Code runs: cost grows with effort, model price, and prompt length^0.3. */
export function priorUnits(f: Features): Range {
  // Haiku 4.5 has no effort setting.
  const effort = f.model === 'haiku' ? 1 : EFFORT_MULT[f.effort];
  const mid =
    BASE_UNITS *
    f.tier *
    effort *
    (KIND_MULT[kindOf(f)] ?? 1) *
    Math.pow((20 + f.tokens) / 120, 0.3) *
    (0.5 + f.complexity);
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
  kinds: RunKind[];
  models: string[];
  projects: number[];
  sigma: number;
  n: number;
}

interface Row {
  id: number;
  kind: string;
  features: string;
  cost_units: number | null;
  tokens: string | null;
  model: string;
  models: string | null;
  project_id: number | null;
}

/** What a finished run spent, in the units its provider's estimates are kept in: cost units for Claude, token units for Codex and Antigravity. */
function spent(r: Row, provider: Provider): number {
  if (provider === 'claude') return r.cost_units ?? 0;
  try {
    return r.tokens ? (provider === 'antigravity' ? antigravityUnits(JSON.parse(r.tokens)) : codexUnits(JSON.parse(r.tokens))) : 0;
  } catch {
    return 0;
  }
}

/**
 * Predicts a run's cost in units as a p10–p90 range. It starts from priors and
 * learns a correction from every finished run: an overall offset, one per kind of
 * run, per model and per project, and slopes for effort, prompt size and complexity.
 * Kinds learn apart, so autopilot's quick branch checks and idea runs don't skew
 * what a prompt or a task is expected to cost.
 * Runs are compared with the prior for the model they actually ran on, so what a
 * Sonnet run teaches carries over to Opus and Fable in proportion to their price.
 * The ridge penalty pulls each part toward the prior, so a single run already
 * moves the estimate and each further run moves it less; recent runs count more.
 */
export class Estimator {
  private db: Db;
  /** Each provider's tracker converts its units to % of its own limits. */
  private trackers: Partial<Record<Provider, UsageTracker>>;
  private cache: Partial<Record<Provider, { model: Model | null; count: number; lastId: number }>> = {};

  constructor(db: Db, usage: UsageTracker) {
    this.db = db;
    this.trackers = { claude: usage };
  }

  /** Another provider's tracker, so its runs' estimates are converted with its own ratio. */
  attach(provider: Provider, tracker: UsageTracker) {
    this.trackers[provider] = tracker;
  }

  invalidate() {
    this.cache = {};
  }

  private vec(f: Features, m: Pick<Model, 'kinds' | 'models' | 'projects'>): number[] {
    const base = [1, (f.effort - 2) / 2, Math.log1p(f.tokens) - 5, f.complexity - 0.5];
    const fam = f.model ? family(f.model) : '';
    const kind = kindOf(f);
    return [
      ...base,
      ...m.kinds.map((x) => (x === kind ? 1 : 0)),
      ...m.models.map((x) => (x === fam ? 1 : 0)),
      ...m.projects.map((x) => (x === f.projectId ? 1 : 0)),
    ];
  }

  private fit(provider: Provider): Model | null {
    const all = this.db.sql
      .prepare(
        `SELECT id, kind, features, cost_units, tokens, model, models, project_id FROM runs
         WHERE provider = ? AND status = 'done' AND ${provider === 'claude' ? 'cost_units > 0' : 'tokens IS NOT NULL'} AND features IS NOT NULL AND kind != 'probe'
         ORDER BY id DESC LIMIT ${HISTORY}`,
      )
      .all(provider) as unknown as Row[];
    const units = all.map((r) => spent(r, provider));
    const rows = all.filter((_, i) => units[i] > 0);
    const count = rows.length;
    const lastId = rows[0]?.id ?? 0;
    const cached = this.cache[provider];
    if (cached && cached.count === count && cached.lastId === lastId) return cached.model;
    let model: Model | null = null;
    if (count > 0) {
      const fs = rows.map((r) => {
        const f = JSON.parse(r.features) as Features;
        const ran = mainModel(r.model, r.models ? JSON.parse(r.models) : null);
        // Runs from before kinds were recorded read theirs from the row.
        const kind = (r.kind in KIND_MULT ? r.kind : kindOf(f)) as RunKind;
        return { ...f, kind, tier: weight(ran), model: family(r.model), projectId: r.project_id };
      });
      const shape = {
        kinds: [...new Set(fs.map((f) => f.kind))],
        models: [...new Set(fs.map((f) => f.model))],
        projects: [...new Set(fs.map((f) => f.projectId).filter((p): p is number => p !== null))],
      };
      const X = fs.map((f) => this.vec(f, shape));
      // Learn the gap between what happened and the prior, in log space.
      const y = rows.map((r, i) => Math.log(spent(r, provider)) - Math.log(priorUnits(fs[i]).mid));
      const wt = rows.map((_, i) => Math.pow(0.5, i / HALF_LIFE));
      // Each kind keeps most of what its runs teach, so little of it spills over to other kinds through the shared parts;
      // the overall offset moves next fastest, then per-model and per-project offsets; slopes need the most evidence.
      const lambda = X[0].map((_, j) => (j === 0 ? 1 : j < 4 ? 6 : j < 4 + shape.kinds.length ? 0.25 : 2));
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
    this.cache[provider] = { model, count, lastId };
    return model;
  }

  /** The model an alias like "opus" last ran as, so a new version's price is picked up from its first run. */
  resolve(model: string): string {
    const r = this.db.sql
      .prepare(`SELECT models FROM runs WHERE model = ? AND models IS NOT NULL ORDER BY id DESC LIMIT 1`)
      .get(model) as { models: string } | undefined;
    return r ? mainModel(model, JSON.parse(r.models)) : model;
  }

  /**
   * `requested` is the model as chosen (an alias or an id); it sets the price the prior starts from.
   * Codex's and Antigravity's estimates are kept in token units and come with a range in % only once
   * their tracker has learned a conversion from their own runs; until then there is nothing honest to show.
   */
  estimate(f: Features, requested?: string, provider: Provider = 'claude'): Estimate {
    if (requested) f = { ...f, tier: weight(provider === 'claude' ? this.resolve(requested) : requested) };
    const model = this.fit(provider);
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
    const tracker = this.trackers[provider];
    if (!tracker) return unknownEstimate();
    const w = tracker.ratio('window');
    const k = tracker.ratio('week');
    const calibrated = w.learned || k.learned;
    const scale = (r: Range, m: number): Range => ({ lo: r.lo * m, mid: r.mid * m, hi: r.hi * m });
    const known = provider === 'claude' || calibrated;
    return {
      units,
      window: known ? scale(units, w.value) : null,
      week: known ? scale(units, k.value) : null,
      basis,
      samples: model?.n ?? 0,
      calibrated,
    };
  }
}
