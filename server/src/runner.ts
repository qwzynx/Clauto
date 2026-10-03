import type { Db } from './db.ts';
import type { Hub } from './hub.ts';
import type { UsageTracker } from './usage/limits.ts';
import type { Estimator, Features } from './usage/estimator.ts';
import type { Choice, Estimate, RunSummary } from '../../shared/types.ts';
import type { RunResult } from './claude/types.ts';
import { runClaude } from './claude/claude.ts';
import { vaultDenyRules } from './kanban/links.ts';
import { apiKey } from './billing.ts';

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
  estimate: Estimate | null;
  features: Features | null;
  signal?: AbortSignal;
  onSession?: (id: string) => void;
}

export interface ExecuteResult {
  runId: number;
  result: RunResult;
  actual: { window: number; week: number };
}

/** Runs one CLI invocation end to end: DB row, live log, usage accounting. */
export class Runner {
  private db: Db;
  private hub: Hub;
  private usage: UsageTracker;
  private estimator: Estimator;
  private controllers = new Map<number, AbortController>();

  constructor(db: Db, hub: Hub, usage: UsageTracker, estimator: Estimator) {
    this.db = db;
    this.hub = hub;
    this.usage = usage;
    this.estimator = estimator;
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
        `INSERT INTO runs (kind, project_id, task_id, model, effort, preset, prompt, appended, features, status, started_at, estimate)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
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
      const api = this.db.getSettings().billing === 'api';
      const key = api ? apiKey(this.db) : null;
      if (api && !key) throw new Error('API billing is on but no API key is set (Settings → Claude account)');
      result = await runClaude({
        cwd: p.cwd,
        prompt: p.prompt,
        append: p.append || undefined,
        model: p.choice.model,
        effort: p.choice.effort,
        allowedTools: p.allowedTools,
        // Pushing is Clauto's job (and only when the project allows it), never the AI's, even in auto mode.
        disallowedTools: p.autoPermissions ? [...(p.disallowedTools ?? []), 'Bash(git push:*)'] : p.disallowedTools,
        permissionMode: p.autoPermissions ? 'auto' : 'dontAsk',
        // Every run, whatever its folder, is kept out of the vaults: the AI only sees notes Clauto copies into the prompt.
        deny: vaultDenyRules(
          this.db.listProjects().map((pr) => pr.kanbanPath).filter(Boolean),
          p.cwd,
        ),
        jsonSchema: p.jsonSchema,
        resumeId: p.resumeId,
        apiKey: key,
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

    const actual = this.usage.recordRun(result.costUnits, result.rate);
    if (result.rateLimited) {
      if (result.rate) this.usage.applyRate({ ...result.rate, status: 'rejected' });
      else this.usage.markRateLimited(null);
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
        result.costUnits,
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
  };
}
