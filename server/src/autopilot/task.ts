import { spawn } from 'node:child_process';
import type { Db } from '../db.ts';
import type { BoardStore } from '../kanban/board.ts';
import type { BoardWatcher } from '../kanban/watcher.ts';
import type { UsageTracker } from '../usage/limits.ts';
import type { Estimator } from '../usage/estimator.ts';
import { features } from '../usage/estimator.ts';
import { parseTag, type Tag } from '../usage/presets.ts';
import type { Runner } from '../runner.ts';
import type { Hub } from '../hub.ts';
import type { Notifier } from '../notify.ts';
import type { PathGuard } from '../paths.ts';
import { resolveBoardFile } from '../paths.ts';
import { linkedNotes, notesSection } from '../kanban/links.ts';
import { killTree } from '../platform.ts';
import type { BoardEvent, CardView, Choice, Estimate, ModelShare, Project, Provider, ProviderMode, Rung, Settings } from '../../../shared/types.ts';
import { otherProvider, providerChoice } from '../providers.ts';
import { weekCapToday } from '../../../shared/limits.ts';
import * as g from './git.ts';

export interface Ctx {
  db: Db;
  store: BoardStore;
  watcher: BoardWatcher;
  usage: UsageTracker;
  estimator: Estimator;
  runner: Runner;
  hub: Hub;
  notifier: Notifier;
  guard: PathGuard;
  settings: () => Settings;
}

export interface TaskRow {
  provider: Provider;
  workflow: ProviderMode;
  review_session_id: string | null;
  reviewed: number;
  id: number;
  project_id: number;
  card_id: string;
  title: string;
  round: number;
  state: TaskState;
  attempts: number;
  branch: string | null;
  base: string | null;
  session_id: string | null;
  model: string | null;
  effort: string | null;
  summary: string | null;
  blocked_reason: string | null;
  tests_passed: number | null;
  usage_pct: number;
  estimate: string | null;
  commit_plan: string | null;
  created_at: number;
  updated_at: number;
}

/** 'merged': the task branch was merged into the base branch from the review dialog; 'discarded': its work was thrown away there. */
export type TaskState = 'picked' | 'running' | 'reviewing' | 'verifying' | 'committing' | 'testing' | 'done' | 'blocked' | 'abandoned' | 'merged' | 'discarded';
export const ACTIVE_STATES: TaskState[] = ['picked', 'running', 'reviewing', 'verifying', 'committing'];

export function taskProvider(t: TaskRow): Provider {
  return t.state === 'reviewing' ? otherProvider(t.provider) : t.provider;
}

export const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'needs_input'] },
    summary: { type: 'string', description: 'One sentence: what changed.' },
    question: { type: 'string', description: 'Only for needs_input: what you need from the user.' },
    commits: {
      type: 'array',
      description:
        'Only for done: how to split everything you changed for this card into commits, in order. Usually one commit; use more only for independent changes (e.g. a refactor and the feature built on it).',
      maxItems: 4,
      items: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'Imperative subject line under 72 characters, optionally a blank line and a short body. No co-author or attribution lines.' },
          files: { type: 'array', items: { type: 'string' }, description: 'Paths relative to the repository root.' },
        },
        required: ['message', 'files'],
      },
    },
  },
  required: ['status', 'summary'],
};

/** 'paused': the user paused autopilot mid-run; the task stays unfinished and continues on resume. */
export type Outcome = 'finished' | 'blocked' | 'rate-limited' | 'unavailable' | 'paused' | 'budget-wait';

export const DEFAULT_CLAUDE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(ls:*)'];

export function allowedToolsFor(p: Project): string[] {
  const tools = [...DEFAULT_CLAUDE_TOOLS];
  if (p.testCommand.trim()) tools.push(`Bash(${p.testCommand.trim()}:*)`);
  return [...new Set([...tools, ...p.allowedTools.filter(Boolean)])];
}

export function fmtPct(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '?%';
  return n < 1 ? `${n.toFixed(1)}%` : n < 10 ? `${n.toFixed(1).replace(/\.0$/, '')}%` : `${Math.round(n)}%`;
}

export function fmtRange(e: Estimate | null): string {
  if (!e?.window) return '?';
  const lo = e.window.lo;
  const hi = e.window.hi;
  const f = (n: number) => (n < 1 ? n.toFixed(1) : String(Math.round(n)));
  return `${f(lo)}–${f(hi)}%`;
}

export function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function tail(text: string, n = 3000) {
  return text.length > n ? '…' + text.slice(-n) : text;
}

/**
 * The card as a prompt, with any "#model [effort]" tag taken out. With the board
 * file, notes the card links to are added after it (their #tags never pick a model).
 */
export function taskPrompt(card: CardView, ladder: Rung[], boardFile?: string): { prompt: string; tag: Tag | null } {
  const full = card.body.trim() ? `${card.title}\n\n${card.body}` : card.title;
  const { tag, text } = parseTag(full, ladder);
  let notes = '';
  try {
    notes = boardFile ? notesSection(linkedNotes(boardFile, full)) : '';
  } catch {
    // an unreadable link never stops the task
  }
  return { prompt: notes ? `${text}\n\n${notes}` : text, tag };
}

export function taskInstructions(p: Project, choice: Choice): string {
  return [
    'You are running unattended for Clauto on a task from this project\'s kanban board. No human can answer questions during this run, and the user next sees your work when they try it, so finish the whole card.',
    'Work only inside this repository. Do not commit, create branches or push: Clauto commits your changes on a task branch after you finish, as the commits you propose in "commits".',
    'Never add yourself as an author, co-author or contributor anywhere (commit messages, files, changelogs).',
    'Do everything the card asks for, not just its first or easiest part. Find every place in the code it applies to (every list, screen, command or caller it covers) and change them all, following the conventions of the code around them. Update tests and docs your change affects.',
    'If the card changes what users see, first study how the app\'s existing UI is built (its theme, shared styles and components, and the screens around the one you change) and build on them, so the new parts look and behave like the rest of the app. Put new reusable styles or components where the existing ones live instead of styling one element inline.',
    'Before you finish, check your work: build or type-check the project and run its tests, fix anything that fails, then reread the card and make sure nothing it asks for is missing.',
    p.testCommand.trim() ? `After you finish, Clauto runs \`${p.testCommand.trim()}\`. Make sure it passes.` : '',
    'If you cannot finish without information or a decision from the user, stop and return status "needs_input" with a clear question. Otherwise return status "done" with a one-sentence summary of what changed, including anything you could not do or check.',
    p.extraInstructions.trim(),
    choice.appendNote,
    choice.appendNote ? 'Working economically never means leaving part of the card undone or unchecked, or out of keeping with the rest of the app.' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function runTests(dir: string, cmd: string, signal?: AbortSignal): Promise<{ ok: boolean; skipped: boolean; output: string }> {
  if (!cmd.trim()) return Promise.resolve({ ok: true, skipped: true, output: '' });
  return new Promise((resolve) => {
    // shell: /bin/sh on Linux and macOS, cmd.exe on Windows
    const child = spawn(cmd, { shell: true, cwd: dir, env: { ...process.env, CI: '1', CLAUTO: '1' }, windowsHide: true });
    let out = '';
    const add = (d: Buffer) => (out = (out + d.toString()).slice(-20_000));
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => killTree(child, 'SIGKILL'), 20 * 60_000);
    const abort = () => killTree(child);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', (e) => (out += `\n${e.message}`));
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve({ ok: code === 0, skipped: false, output: out });
    });
  });
}

/** Runs one card through Doing → Testing (or Blocked), recording each step before acting on it. */
export class TaskRunner {
  private c: Ctx;
  onStep: (task: TaskRow, step: string) => void = () => {};
  /** The error from the last run that found Claude unavailable. */
  unavailableError: string | null = null;

  constructor(ctx: Ctx) {
    this.c = ctx;
  }

  get(id: number): TaskRow {
    return this.c.db.sql.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow;
  }

  latestForCard(projectId: number, cardId: string): TaskRow | undefined {
    return this.c.db.sql
      .prepare('SELECT * FROM tasks WHERE project_id = ? AND card_id = ? ORDER BY round DESC LIMIT 1')
      .get(projectId, cardId) as unknown as TaskRow | undefined;
  }

  pending(): TaskRow | undefined {
    return this.c.db.sql
      .prepare(`SELECT * FROM tasks WHERE state IN (${ACTIVE_STATES.map(() => '?').join(',')}) ORDER BY id LIMIT 1`)
      .get(...ACTIVE_STATES) as unknown as TaskRow | undefined;
  }

  private update(id: number, fields: Partial<TaskRow>) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.c.db.sql
      .prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => (fields as any)[k]), Date.now(), id);
  }

  private step(task: TaskRow, state: TaskState | null, label: string, extra: Partial<TaskRow> = {}) {
    this.update(task.id, state ? { state, ...extra } : extra);
    this.onStep(this.get(task.id), label);
  }

  logEvent(e: Omit<BoardEvent, 'id' | 'ts'>): BoardEvent {
    const ts = Date.now();
    const res = this.c.db.sql
      .prepare(
        'INSERT INTO board_events (ts, project_id, card_id, title, from_lane, to_lane, actor, note, usage_pct, model, effort, split) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(ts, e.projectId, e.cardId, e.title, e.fromLane, e.toLane, e.actor, e.note, e.usagePct, e.model, e.effort, e.split ? JSON.stringify(e.split) : null);
    const ev: BoardEvent = { ...e, id: Number(res.lastInsertRowid), ts };
    this.c.hub.send({ type: 'board', event: ev });
    return ev;
  }

  /** Move a card as the AI, append its note line and log it. */
  private move(p: Project, file: string, task: TaskRow, to: string, note: string, usagePct: number | null) {
    const { from } = this.c.store.move(file, task.card_id, to, `${stamp()} · ${note}`);
    this.c.watcher.acknowledge(p.id, file);
    this.logEvent({
      projectId: p.id,
      cardId: task.card_id,
      title: task.title,
      fromLane: from,
      toLane: to,
      actor: 'ai',
      note,
      usagePct,
      model: task.model,
      effort: task.effort,
      split: this.split(task.id),
    });
  }

  /** Each model's share of what the task's runs spent, largest first; null before anything was spent. */
  split(taskId: number): ModelShare[] | null {
    const rows = this.c.db.sql.prepare('SELECT models FROM runs WHERE task_id = ? AND models IS NOT NULL').all(taskId) as { models: string }[];
    const spent = new Map<string, number>();
    for (const r of rows) {
      try {
        for (const [id, usd] of Object.entries<number>(JSON.parse(r.models))) spent.set(id, (spent.get(id) ?? 0) + usd);
      } catch {
        // a malformed row only leaves that run out
      }
    }
    const total = [...spent.values()].reduce((a, b) => a + b, 0);
    if (!(total > 0)) return null;
    return [...spent].map(([model, usd]) => ({ model, pct: (usd / total) * 100 })).sort((a, b) => b.pct - a.pct);
  }

  /** Start a fresh round for the top card of This week. */
  async start(p: Project, file: string, card: CardView & { id: string }, choice: Choice, est: Estimate, signal: AbortSignal): Promise<Outcome> {
    const prev = this.latestForCard(p.id, card.id);
    const now = Date.now();
    const res = this.c.db.sql
      .prepare(
        `INSERT INTO tasks (project_id, card_id, title, round, state, model, effort, estimate, created_at, updated_at, provider, workflow)
         VALUES (?, ?, ?, ?, 'picked', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(p.id, card.id, card.title, (prev?.round ?? 0) + 1, choice.model, choice.effort, JSON.stringify(est), now, now, choice.provider ?? 'claude', p.provider ?? 'claude');
    let task = this.get(Number(res.lastInsertRowid));
    this.onStep(task, 'preparing git branch');

    const own = g.ownPaths(p.dir, [file]);
    try {
      if (!(await g.isRepo(p.dir))) return this.block(p, file, task, 'Project folder is not a git repository.');
      if (!(await g.hasIdentity(p.dir))) return this.block(p, file, task, `${g.NO_IDENTITY}, then move the card back to This week.`, false);
      const dirty = await g.dirtyFiles(p.dir, own);
      if (dirty.length) {
        const list = dirty.slice(0, 3).join(', ') + (dirty.length > 3 ? ` +${dirty.length - 3} more` : '');
        return this.block(p, file, task, `Working tree has uncommitted changes (${list}). Commit or stash them, then move the card back to This week.`, false);
      }
      const base = await g.resolveBase(p.dir, p.baseBranch);
      // A retried card continues on its earlier branch (with any WIP), even if its title changed.
      const earlier = this.lastBranch(p.id, card.id);
      let branch = earlier && (await g.branchExists(p.dir, earlier)) ? earlier : null;
      if (!branch) {
        if (signal.aborted) return this.halt(p, file, task, signal);
        branch = await g.freeBranch(p.dir, g.branchSlug(parseTag(card.title, this.c.settings().ladder).text), this.branchNames(p.id));
      }
      await g.checkoutTaskBranch(p.dir, base, branch);
      this.update(task.id, { branch, base });
      task = this.get(task.id);
    } catch (e) {
      return this.block(p, file, task, `Git error: ${(e as Error).message}`, false);
    }

    this.move(p, file, task, 'Doing', `picked up · ${choice.model}/${choice.effort} · est ${fmtRange(est)}`, null);
    this.step(task, 'running', 'AI is working');
    return this.work(this.get(task.id), p, file, choice, signal, { prompt: taskPrompt(card, this.c.settings().ladder, file).prompt, fresh: true, est });
  }

  /** Continue a task left unfinished by a crash, restart or rate limit. Never re-runs completed work. */
  async resume(task: TaskRow, signal: AbortSignal): Promise<Outcome> {
    const p = this.c.db.getProject(task.project_id);
    const file = p ? this.boardFile(p) : null;
    if (!p || !file) {
      this.update(task.id, { state: 'abandoned', blocked_reason: 'project or board no longer configured' });
      return 'blocked';
    }
    const choice: Choice = {
      provider: task.provider,
      model: task.model ?? 'sonnet',
      effort: (task.effort as Choice['effort']) ?? 'medium',
      appendNote: '',
      complexity: 0.5,
      preset: 'balanced',
    };

    if (task.state === 'picked' || (task.state === 'running' && !task.session_id)) {
      // Nothing ran yet: put the card back and let it be picked again.
      if (task.base) await g.checkout(p.dir, task.base).catch(() => {});
      const where = this.c.store.card(file, task.card_id);
      if (where && where.lane.toLowerCase() === 'doing') this.move(p, file, task, 'This week', 'interrupted before the AI started · requeued', null);
      this.update(task.id, { state: 'abandoned' });
      return 'finished';
    }

    if (task.branch) {
      try {
        await g.checkout(p.dir, task.branch);
      } catch (e) {
        return this.block(p, file, task, `Could not return to branch ${task.branch}: ${(e as Error).message}`);
      }
    }
    if (task.state === 'committing') return this.finish(p, file, this.get(task.id), task.tests_passed === 1);
    if (task.state === 'verifying' || task.state === 'reviewing') return this.work(task, p, file, choice, signal, { verifyOnly: true });
    return this.work(task, p, file, choice, signal, {
      prompt: 'Clauto was interrupted while you were working on this task. Check the current state of the repository and finish the task.',
    });
  }

  boardFile(p: Project): string | null {
    try {
      return resolveBoardFile(p.kanbanPath, this.c.guard);
    } catch {
      return null;
    }
  }

  /**
   * For each card, its latest round that has a branch (a round blocked before git was touched has none,
   * while the card's work is still on the earlier one), oldest card first.
   */
  onBranches(projectId: number): TaskRow[] {
    return this.c.db.sql
      .prepare(
        `SELECT * FROM tasks t WHERE t.project_id = ? AND t.branch IS NOT NULL
         AND t.round = (SELECT MAX(round) FROM tasks WHERE project_id = t.project_id AND card_id = t.card_id AND branch IS NOT NULL)
         ORDER BY t.created_at, t.id`,
      )
      .all(projectId) as unknown as TaskRow[];
  }

  /** The branch the card's work is on, from its latest round that has one. */
  private lastBranch(projectId: number, cardId: string): string | null {
    const r = this.c.db.sql
      .prepare('SELECT branch FROM tasks WHERE project_id = ? AND card_id = ? AND branch IS NOT NULL ORDER BY round DESC LIMIT 1')
      .get(projectId, cardId) as { branch: string } | undefined;
    return r?.branch ?? null;
  }

  /** Every branch name a card in the project has had, so a new card never takes over an old card's name. */
  private branchNames(projectId: number): string[] {
    const rows = this.c.db.sql.prepare('SELECT DISTINCT branch FROM tasks WHERE project_id = ? AND branch IS NOT NULL').all(projectId) as { branch: string }[];
    return rows.map((r) => r.branch);
  }

  /** On a branch shared with other cards, a card without any commits of its own leaves it, so it doesn't hold their work up. */
  private async leaveIfIdle(p: Project, task: TaskRow) {
    if (!task.branch || !task.base) return;
    const shared = this.c.db.sql.prepare('SELECT 1 FROM tasks WHERE project_id = ? AND branch = ? AND card_id != ? LIMIT 1').get(p.id, task.branch, task.card_id);
    if (shared && !(await g.cardCommitCount(p.dir, task.base, task.branch, task.card_id))) {
      this.c.db.sql.prepare('UPDATE tasks SET branch = NULL, updated_at = ? WHERE project_id = ? AND card_id = ? AND branch = ?').run(Date.now(), p.id, task.card_id, task.branch);
    }
  }

  private async work(
    task: TaskRow,
    p: Project,
    file: string,
    choice: Choice,
    signal: AbortSignal,
    opts: { prompt?: string; fresh?: boolean; est?: Estimate; verifyOnly?: boolean },
  ): Promise<Outcome> {
    const original = opts.prompt ?? '';
    let nextPrompt = original;
    let first = !!opts.fresh;
    let summary = task.summary ?? '';
    let skipRun = !!opts.verifyOnly;

    for (;;) {
      if (signal.aborted) return this.halt(p, file, task, signal);
      if (!skipRun) {
        const append = taskInstructions(p, choice);
        const exec = await this.c.runner.run({
          kind: 'task',
          projectId: p.id,
          taskId: task.id,
          choice,
          prompt: nextPrompt,
          append,
          cwd: p.dir,
          allowedTools: allowedToolsFor(p),
          autoPermissions: p.autoPermissions,
          jsonSchema: RESULT_SCHEMA,
          resumeId: first ? null : this.get(task.id).session_id,
          estimate: first ? (opts.est ?? null) : null,
          features: first ? features(nextPrompt, choice, 'task', p.id) : null,
          signal,
          onSession: (id) => this.update(task.id, { session_id: id }),
        });
        first = false;
        const r = exec.result;
        const t = this.get(task.id);
        this.update(task.id, { usage_pct: t.usage_pct + (exec.actual.window || 0) });

        if (r.killed) return this.halt(p, file, task, signal);
        if (r.rateLimited) {
          this.onStep(this.get(task.id), 'waiting for usage limit reset');
          return 'rate-limited';
        }
        if (r.unavailable) {
          // Not the task's fault: it stays unfinished, without using up an attempt, and resumes once Claude is back.
          this.unavailableError = r.error;
          this.onStep(this.get(task.id), `waiting for ${choice.provider ?? 'claude'} to come back`);
          return 'unavailable';
        }
        const structured = r.structured ?? tryJson(r.text);
        if (!r.ok) {
          const attempts = t.attempts + 1;
          this.update(task.id, { attempts });
          if (attempts >= 2) return this.block(p, file, this.get(task.id), `Failed twice. Last error: ${oneLine(r.error ?? 'unknown error')}`);
          // Without a session to resume, the retry has to start from the original prompt.
          nextPrompt = this.get(task.id).session_id
            ? `The previous attempt ended with an error: ${oneLine(r.error ?? '')}. Continue the task.`
            : original;
          first = !this.get(task.id).session_id;
          continue;
        }
        if (structured?.status === 'needs_input') {
          const q = String(structured.question || structured.summary || 'The AI needs input.');
          return this.block(p, file, this.get(task.id), `Needs input: ${q}`);
        }
        if (r.denials.length && structured?.status !== 'done') {
          const list = [...new Set(r.denials)].slice(0, 5).join(', ');
          return this.block(p, file, this.get(task.id), `Needed permissions that were denied: ${list}. Allow them in the project's settings, then move the card back to This week.`);
        }
        summary = String(structured?.summary || firstLine(r.text) || 'completed');
        // A later run (e.g. the test fix) proposes commits for the whole card, so its plan replaces the earlier one.
        const plan = parsePlan(structured?.commits);
        this.step(task, 'verifying', p.testCommand ? 'running tests' : 'finishing', plan ? { summary, commit_plan: JSON.stringify(plan) } : { summary });
      }
      skipRun = false;

      // Save the handoff before starting it. A crash, pause or quota wait resumes the reviewer,
      // never the implementer's session in a different CLI.
      const reviewTask = this.get(task.id);
      if (reviewTask.workflow === 'both' && !reviewTask.reviewed) {
        this.step(reviewTask, 'reviewing', `${otherProvider(reviewTask.provider)} is reviewing and fixing`);
        const outcome = await this.review(this.get(task.id), p, file, signal);
        if (outcome) return outcome;
      }

      const test = await runTests(p.dir, p.testCommand, signal);
      if (signal.aborted) return this.halt(p, file, task, signal);
      if (test.ok) {
        this.update(task.id, { tests_passed: test.skipped ? null : 1 });
        break;
      }
      const t = this.get(task.id);
      const attempts = t.attempts + 1;
      this.update(task.id, { attempts, tests_passed: 0, reviewed: 0 });
      const lastLines = test.output.trim().split('\n').slice(-3).join(' | ');
      if (attempts >= 2) return this.block(p, file, this.get(task.id), `Tests failed twice: ${lastLines}`);
      nextPrompt = `The test command \`${p.testCommand}\` failed:\n\n${tail(test.output)}\n\nFix the problem so the tests pass.`;
      this.step(task, 'running', 'fixing failing tests');
    }
    const t = this.get(task.id);
    return this.finish(p, file, t, t.tests_passed === 1);
  }

  private async review(task: TaskRow, p: Project, file: string, signal: AbortSignal): Promise<Outcome | null> {
    const provider = otherProvider(task.provider);
    const usage = this.c.runner.usageFor(provider).state();
    const settings = this.c.settings();
    if (usage.rateLimitedUntil || usage.weeklyCapHit || (usage.window.usedPct ?? 0) >= settings.windowBudgetPct || (usage.week.usedPct ?? 0) >= weekCapToday(settings)) return 'budget-wait';
    const card = this.c.store.card(file, task.card_id);
    const original = card ? taskPrompt(card.card, settings.ladder, file).prompt : task.title;
    const choice = providerChoice(settings, provider, p.dial, original);
    const { result: r, actual } = await this.c.runner.run({
      kind: 'task', projectId: p.id, taskId: task.id, choice, cwd: p.dir,
      prompt: `Review the implementation of this card independently. Inspect the current changes and look for missed requirements, regressions and missing tests. Fix concrete issues you find; avoid unrelated refactoring. Check the entire card, then propose commits for all of its changes.\n\nCard:\n${original}\n\nImplementer's summary:\n${task.summary ?? ''}`,
      append: taskInstructions(p, choice), allowedTools: allowedToolsFor(p), autoPermissions: p.autoPermissions,
      jsonSchema: RESULT_SCHEMA, resumeId: task.review_session_id, estimate: null, features: null, signal,
      onSession: (id) => this.update(task.id, { review_session_id: id }),
    });
    if (actual.window !== null) this.update(task.id, { usage_pct: this.get(task.id).usage_pct + actual.window });
    if (r.killed) return this.halt(p, file, task, signal);
    if (r.rateLimited) return 'rate-limited';
    if (r.unavailable) { this.unavailableError = r.error; return 'unavailable'; }
    const result = r.structured ?? tryJson(r.text);
    if (!r.ok || result?.status !== 'done') return this.block(p, file, this.get(task.id), `Review by ${provider}: ${String(result?.question || r.error || result?.summary || 'could not complete review')}`);
    const plan = parsePlan(result.commits);
    this.step(task, 'verifying', 'review complete · running tests', {
      reviewed: 1,
      summary: `${String(result.summary || task.summary || 'completed')} · reviewed by ${provider}`,
      ...(plan ? { commit_plan: JSON.stringify(plan) } : {}),
    });
    return null;
  }

  /** The user cut the task short: a pause leaves it unfinished (branch and changes intact) to continue later; a stop blocks it. */
  private async halt(p: Project, file: string, task: TaskRow, signal: AbortSignal): Promise<Outcome> {
    if (signal.reason === 'pause') return 'paused';
    return this.block(p, file, this.get(task.id), 'Stopped by user.');
  }

  private async finish(p: Project, file: string, task: TaskRow, testsPassed: boolean): Promise<Outcome> {
    this.step(task, 'committing', 'committing');
    const own = g.ownPaths(p.dir, [file]);
    let shas: string[] = [];
    let pushNote = '';
    try {
      // Earlier blocked rounds left WIP commits; fold them into this round's commits.
      if (task.branch && task.base) await g.unwindWip(p.dir, task.base);
      const fallback = `${g.subjectFrom(task.title)}\n\n${task.summary ?? ''}`;
      shas = await g.commitPlan(p.dir, parsePlan(task.commit_plan) ?? [], fallback, `Card: ${task.card_id}`, own);
      if (shas.length && p.allowPush && task.branch) {
        try {
          await g.pushBranch(p.dir, task.branch);
          pushNote = ' · pushed';
        } catch (e) {
          pushNote = ` · push failed: ${oneLine((e as Error).message).slice(0, 80)}`;
        }
      }
      if (task.base) await g.checkout(p.dir, task.base);
      // A branch without any work would only clutter the review list.
      if (task.branch && task.base && (await g.aheadCount(p.dir, task.base, task.branch)) === 0) {
        const deleted = await g.deleteBranch(p.dir, task.branch).then(() => true, () => false);
        if (deleted) this.update(task.id, { branch: null });
      } else await this.leaveIfIdle(p, task);
    } catch (e) {
      return this.block(p, file, task, `Git error while committing: ${oneLine((e as Error).message)}`);
    }
    const fresh = this.get(task.id);
    const to = p.autoDone && testsPassed ? 'Done' : 'Testing';
    const sha = shas.at(-1);
    const change = sha ? `${task.branch}@${sha}${shas.length > 1 ? ` (${shas.length} commits)` : ''}` : 'no file changes';
    const tests = !p.testCommand ? '' : testsPassed ? ' · tests pass' : '';
    this.move(p, file, fresh, to, `${fresh.summary ?? 'done'} · ${this.usageLabel(fresh)} · ${change}${tests}${pushNote}`, fresh.provider === 'codex' || fresh.workflow === 'both' ? null : fresh.usage_pct);
    this.step(fresh, to === 'Done' ? 'done' : 'testing', to);
    this.c.notifier.send(to === 'Done' ? 'done' : 'testing', `Ready in ${to}: ${task.title}`, `${p.name} · ${fresh.summary ?? ''} · ${this.usageLabel(fresh)}`);
    return 'finished';
  }

  private usageLabel(task: TaskRow): string {
    if (task.provider === 'claude' && task.workflow !== 'both') return `${fmtPct(task.usage_pct)} (est ${fmtRange(parseEst(task))})`;
    const rows = this.c.db.sql.prepare("SELECT tokens FROM runs WHERE task_id = ? AND provider = 'codex' AND tokens IS NOT NULL").all(task.id) as { tokens: string }[];
    const count = rows.reduce((n, r) => { const t = JSON.parse(r.tokens); return n + t.input + t.output + t.cacheRead + t.cacheWrite; }, 0);
    return `${task.workflow === 'both' ? `Claude ~${fmtPct(task.usage_pct)} · ` : ''}Codex ${count.toLocaleString()} tokens`;
  }

  /** Move to Blocked with the reason on the card. WIP is committed to the task branch so the tree stays clean. */
  async block(p: Project, file: string, task: TaskRow, reason: string, touchGit = true): Promise<Outcome> {
    if (touchGit && task.branch) {
      try {
        const own = g.ownPaths(p.dir, [file]);
        const wip = (await g.dirtyFiles(p.dir, own)).length ? await g.commitAll(p.dir, g.wipMessage(task.title, reason), own) : null;
        if (task.base) await g.checkout(p.dir, task.base);
        if (!wip) await this.leaveIfIdle(p, task);
      } catch {
        // leave the repo as is; the reason below still reaches the user
      }
    }
    const fresh = this.get(task.id);
    try {
      const mixed = fresh.provider === 'codex' || fresh.workflow === 'both';
      this.move(p, file, fresh, 'Blocked', `⛔ ${reason}${mixed ? ` · ${this.usageLabel(fresh)}` : fresh.usage_pct ? ` · ${fmtPct(fresh.usage_pct)}` : ''}`, mixed ? null : fresh.usage_pct || null);
    } catch (e) {
      reason += ` (could not move card: ${(e as Error).message})`;
    }
    this.step(fresh, 'blocked', 'blocked', { blocked_reason: reason });
    this.c.notifier.send('blocked', `Blocked: ${task.title}`, `${p.name} · ${reason}`);
    return 'blocked';
  }
}

/** The AI's proposed commits, if it gave a usable list. */
export function parsePlan(raw: unknown): g.PlannedCommit[] | null {
  let v = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(v)) return null;
  const plan = v
    .filter((c) => c && typeof c.message === 'string' && c.message.trim() && Array.isArray(c.files))
    .map((c) => ({ message: String(c.message), files: c.files.map(String) }));
  return plan.length ? plan : null;
}

function parseEst(t: TaskRow): Estimate | null {
  try {
    return t.estimate ? JSON.parse(t.estimate) : null;
  } catch {
    return null;
  }
}

export function tryJson(text: string): Record<string, unknown> | null {
  const m = /\{[\s\S]*\}\s*$/.exec(text.trim());
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  return (text.trim().split('\n').find((l) => l.trim()) ?? '').slice(0, 200);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}
