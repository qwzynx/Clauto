import type { Db } from './db.ts';
import type { Hub } from './hub.ts';
import type { UsageTracker } from './usage/limits.ts';
import type { Estimator, Features } from './usage/estimator.ts';
import type { Choice, Estimate, Provider, RunSummary } from '../../shared/types.ts';
import type { RateInfo, RunResult } from './claude/types.ts';
import { vaultDenyRules, vaultDenyPaths } from './kanban/links.ts';
import { codexInstalled } from './codex/codex.ts';
import { antigravityInstalled } from './antigravity/antigravity.ts';
import { ADAPTERS, added, notAdded } from './providers.ts';
import { fetchCodexUsage } from './codex/usage.ts';
import { fetchAntigravityUsage } from './antigravity/usage.ts';
import { antigravityUnits, codexUnits, UsageTracker as Tracker } from './usage/limits.ts';
import { apiKey, billsApi } from './billing.ts';
import { killChildrenOnExit, onLiveChildren, reapOrphans, type LiveChild } from './platform.ts';

export interface ExecuteParams {
  kind: 'prompt' | 'task' | 'probe' | 'ideas' | 'branch';
  projectId: number | null;
  taskId: number | null;
  choice: Choice;
  prompt: string;
  append: string;
  cwd: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  /** Use Claude's auto permission mode instead of denying everything outside allowedTools. */
  autoPermissions?: boolean;
  jsonSchema?: object;
  resumeId?: string | null;
  /** The project's own environment for the CLI. */
  env?: Record<string, string>;
  estimate: Estimate | null;
  features: Features | null;
  signal?: AbortSignal;
  onSession?: (id: string) => void;
}

export interface ExecuteResult {
  runId: number;
  result: RunResult;
  actual: { window: number | null; week: number | null };
}

/** Runs one CLI invocation end to end: DB row, live log, usage accounting. */
export class Runner {
  private db: Db;
  private hub: Hub;
  private usage: UsageTracker;
  private estimator: Estimator;
  private controllers = new Map<number, AbortController>();
  private codexUsage: UsageTracker;
  private antigravityUsage: UsageTracker;
  readonly providerErrors: Record<Provider, string | null> = { claude: null, codex: null, antigravity: null };
  private codexSync: Promise<boolean> | null = null;
  private antigravitySync: Promise<boolean> | null = null;
  /** The last quota reading Codex gave, which a run's tokens are set against to learn what its runs cost in quota. */
  private lastCodexRate: RateInfo | null = null;
  /** The last quota reading Antigravity gave, which a run's tokens are set against to learn what its runs cost in quota. */
  private lastAntigravityRate: RateInfo | null = null;

  constructor(db: Db, hub: Hub, usage: UsageTracker, estimator: Estimator) {
    this.db = db;
    this.hub = hub;
    this.usage = usage;
    this.estimator = estimator;
    this.codexUsage = new Tracker(
      db,
      Date.now,
      () => {
        const s = db.getSettings();
        return billsApi(s, 'codex') ? { windowUsd: s.codexApiWindowUsd, weekUsd: s.codexApiWeekUsd } : null;
      },
      null,
      'codex',
    );
    this.antigravityUsage = new Tracker(
      db,
      Date.now,
      () => {
        const s = db.getSettings();
        return billsApi(s, 'antigravity') ? { windowUsd: s.antigravityApiWindowUsd, weekUsd: s.antigravityApiWeekUsd } : null;
      },
      null,
      'antigravity',
    );
    // A crash or kill -9 leaves the CLI of a running task behind, still editing the repo. Stop what the last
    // run recorded, then keep the list current and make sure children die with the server from now on.
    const stale = db.getMeta<LiveChild[]>('livePids', []);
    if (Array.isArray(stale) && stale.length) {
      const n = reapOrphans(stale);
      if (n) console.log(`[runner] stopped ${n} CLI process${n === 1 ? '' : 'es'} left over from the last run`);
      db.setMeta('livePids', []);
    }
    onLiveChildren((list) => {
      try {
        db.setMeta('livePids', list);
      } catch {
        // the database is going away
      }
    });
    killChildrenOnExit();
  }

  usageFor(provider: Provider = 'claude'): UsageTracker {
    return provider === 'codex' ? this.codexUsage : provider === 'antigravity' ? this.antigravityUsage : this.usage;
  }

  /** `fresh`: a reading that starts after now, not one already under way (which may have been taken before a run's usage landed). */
  async syncCodexUsage(fresh = false): Promise<boolean> {
    // Not added: nothing to read, and nothing to report missing.
    if (!added(this.db.getSettings(), 'codex')) {
      this.providerErrors.codex = null;
      return false;
    }
    if (fresh && this.codexSync) await this.codexSync;
    if (this.codexSync) return this.codexSync;
    const check = billsApi(this.db.getSettings(), 'codex') ? this.checkCodexApi() : fetchCodexUsage().then(({ rate, error }) => {
      this.providerErrors.codex = error;
      this.lastCodexRate = rate;
      if (rate) this.codexUsage.applyRate(rate);
      return !!rate;
    });
    this.codexSync = check.catch(() => {
      this.lastCodexRate = null;
      this.providerErrors.codex = 'Codex is unavailable. Check your CLI installation and your ChatGPT login or API key.';
      return false;
    }).finally(() => { this.codexSync = null; });
    return this.codexSync;
  }

  /**
   * With an API key there is no ChatGPT quota to read (spend is counted from each run), so a check only
   * confirms what a run needs: a key, and a Codex CLI that answers.
   */
  private async checkCodexApi(): Promise<boolean> {
    this.lastCodexRate = null;
    const error = !apiKey(this.db, 'codex')
      ? 'API billing is on but no OpenAI API key is set (Settings → Providers & billing).'
      : !(await codexInstalled())
        ? 'Codex CLI is unavailable. Install @openai/codex.'
        : null;
    this.providerErrors.codex = error;
    return !error;
  }

  /** `fresh`: a reading that starts after now, not one already under way (which may have been taken before a run's usage landed). */
  async syncAntigravityUsage(fresh = false): Promise<boolean> {
    if (!added(this.db.getSettings(), 'antigravity')) {
      this.providerErrors.antigravity = null;
      return false;
    }
    if (fresh && this.antigravitySync) await this.antigravitySync;
    if (this.antigravitySync) return this.antigravitySync;
    const check = billsApi(this.db.getSettings(), 'antigravity')
      ? this.checkAntigravityApi()
      : fetchAntigravityUsage().then(({ rate, error }) => {
          this.providerErrors.antigravity = error;
          this.lastAntigravityRate = rate;
          if (rate) this.antigravityUsage.applyRate(rate);
          return !!rate;
        });
    this.antigravitySync = check
      .catch(() => {
        this.lastAntigravityRate = null;
        this.providerErrors.antigravity = 'Antigravity is unavailable. Check your CLI installation and your Google login or API key.';
        return false;
      })
      .finally(() => {
        this.antigravitySync = null;
      });
    return this.antigravitySync;
  }

  /**
   * With an API key there is no Google plan quota to read (spend is counted from each run), so a check only
   * confirms what a run needs: a key, and an Antigravity CLI (`agy`) that answers.
   */
  private async checkAntigravityApi(): Promise<boolean> {
    this.lastAntigravityRate = null;
    const error = !apiKey(this.db, 'antigravity')
      ? 'API billing is on but no Gemini API key is set (Settings → Providers & billing).'
      : !(await antigravityInstalled())
        ? 'Antigravity CLI is unavailable. Install agy.'
        : null;
    this.providerErrors.antigravity = error;
    return !error;
  }

  get activeCount() {
    return this.controllers.size;
  }

  stop(runId: number): boolean {
    const c = this.controllers.get(runId);
    if (!c) return false;
    c.abort();
    return true;
  }

  /** Create the run row now so the caller has an id immediately; the run continues in the background. */
  start(p: ExecuteParams): { runId: number; done: Promise<ExecuteResult> } {
    const c = p.choice;
    const res = this.db.sql
      .prepare(
        `INSERT INTO runs (kind, project_id, task_id, model, effort, preset, prompt, appended, features, status, started_at, estimate, provider)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
      )
      .run(
        p.kind,
        p.projectId,
        p.taskId,
        c.model,
        c.effort,
        c.preset,
        p.prompt,
        p.append,
        p.features ? JSON.stringify(p.features) : null,
        Date.now(),
        p.estimate ? JSON.stringify(p.estimate) : null,
        c.provider ?? 'claude',
      );
    const runId = Number(res.lastInsertRowid);
    return { runId, done: this.execute(runId, p) };
  }

  async run(p: ExecuteParams): Promise<ExecuteResult> {
    return this.start(p).done;
  }

  private async execute(runId: number, p: ExecuteParams): Promise<ExecuteResult> {
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    const onOuterAbort = () => controller.abort();
    p.signal?.addEventListener('abort', onOuterAbort, { once: true });
    if (p.signal?.aborted) controller.abort();

    let log = '';
    let lastFlush = Date.now();
    const flush = () => {
      this.db.sql.prepare('UPDATE runs SET log = ? WHERE id = ?').run(log, runId);
      lastFlush = Date.now();
    };
    const line = (text: string, kind: 'text' | 'tool' | 'info' | 'error') => {
      log += `${kind === 'text' ? '' : `[${kind}] `}${text}\n`;
      if (log.length > 200_000) log = log.slice(-150_000);
      this.hub.send({ type: 'run-log', runId, line: text, kind });
      if (Date.now() - lastFlush > 3000) flush();
    };

    let result: RunResult;
    try {
      const provider: Provider = p.choice.provider ?? 'claude';
      const s = this.db.getSettings();
      if (!added(s, provider)) throw new Error(notAdded(provider));
      const api = billsApi(s, provider);
      const key = api ? apiKey(this.db, provider) : null;
      if (api && !key) throw new Error(`API billing is on but no ${ADAPTERS[provider].keyVendor} API key is set (Settings → Providers & billing)`);
      result = await ADAPTERS[provider].run({
        cwd: p.cwd,
        prompt: p.prompt,
        append: p.append || undefined,
        model: p.choice.model,
        effort: p.choice.effort,
        allowedTools: p.allowedTools,
        // Pushing is Clauto's job (and only when the project allows it), never the AI's, even in auto mode.
        disallowedTools: p.autoPermissions ? [...new Set([...(p.disallowedTools ?? []), 'Bash(git push:*)'])] : p.disallowedTools,
        permissionMode: p.autoPermissions ? 'auto' : 'dontAsk',
        // Every run, whatever its folder, is kept out of the vaults: the AI only sees notes Clauto copies into the prompt.
        deny: vaultDenyRules(
          this.db.listProjects().map((pr) => pr.kanbanPath).filter(Boolean),
          p.cwd,
        ),
        jsonSchema: p.jsonSchema,
        resumeId: p.resumeId,
        env: p.env,
        apiKey: key,
        readOnly: p.kind === 'ideas' || p.kind === 'probe' || !p.allowedTools?.some((t) => t === 'Edit' || t === 'Write'),
        deniedPaths: vaultDenyPaths(this.db.listProjects().map((pr) => pr.kanbanPath).filter(Boolean), p.cwd),
        signal: controller.signal,
        onEvent: (e) => {
          if (e.kind === 'session') {
            this.db.sql.prepare('UPDATE runs SET session_id = ? WHERE id = ?').run(e.id, runId);
            p.onSession?.(e.id);
          } else if (e.kind === 'text') line(e.text, 'text');
          else if (e.kind === 'tool') line(e.text, 'tool');
          else if (e.kind === 'info') line(e.text, 'info');
        },
      });
    } catch (err) {
      result = {
        ok: false,
        text: '',
        structured: null,
        sessionId: null,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 },
        costUnits: 0,
        models: {},
        rate: null,
        ctxTokens: null,
        denials: [],
        rateLimited: false,
        unavailable: false,
        error: (err as Error).message,
        killed: false,
      };
    } finally {
      this.controllers.delete(runId);
      p.signal?.removeEventListener('abort', onOuterAbort);
    }

    const provider: Provider = p.choice.provider ?? 'claude';
    const usage = this.usageFor(provider);
    let actual: { window: number | null; week: number | null } = { window: null, week: null };
    const isApi = provider !== 'claude' && billsApi(this.db.getSettings(), provider);
    if (provider === 'claude') actual = usage.recordRun(result.costUnits, result.rate);
    else if (isApi) {
      // Billed per token: the run's tokens at list price are its spend, with no quota reading to set them against.
      const units = provider === 'codex' ? codexUnits(result.tokens) : antigravityUnits(result.tokens);
      if (units > 0) actual = usage.recordRun(units, null);
    } else if (!result.killed && !result.unavailable) {
      // Codex and Antigravity have no dollar cost, so the run's tokens become units and the quota reading taken right after it
      // is what they are set against: that is how its conversion to % is learned, as for Claude.
      const ok = provider === 'codex' ? await this.syncCodexUsage(true) : await this.syncAntigravityUsage(true);
      const lastRate = provider === 'codex' ? this.lastCodexRate : this.lastAntigravityRate;
      const units = provider === 'codex' ? codexUnits(result.tokens) : antigravityUnits(result.tokens);
      if (ok && lastRate && units > 0) actual = usage.recordRun(units, lastRate);
    }
    if (result.rateLimited) {
      if (result.rate) usage.applyRate({ ...result.rate, status: 'rejected' });
      // An API key's limits are per minute: the tracker backs off a minute rather than waiting for a quota reset.
      else usage.markRateLimited(provider !== 'claude' && !isApi ? usage.state().rateLimitedUntil ?? usage.state().window.resetsAt ?? Date.now() + 5 * 60_000 : null);
    }
    if (result.error) line(result.error, 'error');
    for (const d of result.denials) line(`permission denied: ${d}`, 'error');

    const status = result.killed ? 'killed' : result.ok ? 'done' : 'error';
    this.db.sql
      .prepare(
        `UPDATE runs SET status = ?, ended_at = ?, session_id = COALESCE(?, session_id), result_text = ?, structured = ?, tokens = ?,
         cost_units = ?, models = ?, actual_window = ?, actual_week = ?, denials = ?, error = ?, log = ? WHERE id = ?`,
      )
      .run(
        status,
        Date.now(),
        result.sessionId,
        result.text,
        result.structured ? JSON.stringify(result.structured) : null,
        JSON.stringify(result.tokens),
        provider !== 'claude' ? null : result.costUnits,
        Object.keys(result.models).length ? JSON.stringify(result.models) : null,
        actual.window,
        actual.week,
        JSON.stringify(result.denials),
        result.error,
        log,
        runId,
      );
    this.estimator.invalidate();
    const summary = this.summary(runId);
    if (summary) this.hub.send({ type: 'run-done', run: summary });
    return { runId, result, actual };
  }

  summary(id: number): RunSummary | null {
    const r = this.db.sql.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Record<string, any> | undefined;
    return r ? toSummary(r) : null;
  }
}

export function toSummary(r: Record<string, any>): RunSummary {
  return {
    provider: r.provider ?? 'claude',
    id: r.id,
    kind: r.kind,
    projectId: r.project_id,
    taskId: r.task_id,
    model: r.model,
    effort: r.effort,
    preset: r.preset,
    prompt: r.prompt,
    status: r.status,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    resultText: r.result_text,
    costUnits: r.cost_units,
    estimate: r.estimate ? JSON.parse(r.estimate) : null,
    actualWindow: r.actual_window,
    actualWeek: r.actual_week,
    error: r.error,
    sessionId: r.session_id ?? null,
  };
}
