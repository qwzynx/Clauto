import { spawn } from 'node:child_process';
import type { Db } from '../db.ts';
import type { BoardStore } from '../kanban/board.ts';
import type { BoardWatcher } from '../kanban/watcher.ts';
import type { UsageTracker } from '../usage/limits.ts';
import type { Estimator } from '../usage/estimator.ts';
import { features } from '../usage/estimator.ts';
import { parseTag, presetOf, type Tag } from '../usage/presets.ts';
import type { Calibrator } from '../usage/calibrate.ts';
import { route, type Src } from '../usage/route.ts';
import { sizeCard } from '../usage/sizing.ts';
import { rangeOf, stepUp } from '../usage/lean.ts';
import { paceFor } from '../usage/budget.ts';
import type { Runner } from '../runner.ts';
import type { Hub } from '../hub.ts';
import type { Notifier } from '../notify.ts';
import type { PathGuard } from '../paths.ts';
import { resolveBoardFile } from '../paths.ts';
import { linkedNotes, notesSection } from '../kanban/links.ts';
import { isWin, killTree, trackChild } from '../platform.ts';
import { AUTOPILOT_EFFORTS, EFFORTS, PROVIDER_SHORT, providerEfforts, type AutopilotEffort, type BoardEvent, type CardView, type Choice, type Estimate, type ModelShare, type Project, type Provider, type ProviderMode, type Rung, type Settings } from '../../../shared/types.ts';
import { CODEX_EFFORTS, otherProvider, providerSettings } from '../providers.ts';
import { weekCapToday } from '../../../shared/limits.ts';
import * as g from './git.ts';
import { chatTag, CHAIN_SCHEMA, chainInstructions, chainPrompt, parseChain } from './branches.ts';

export interface Ctx {
  db: Db;
  store: BoardStore;
  watcher: BoardWatcher;
  usage: UsageTracker;
  estimator: Estimator;
  calibrator: Calibrator;
  runner: Runner;
  hub: Hub;
  notifier: Notifier;
  guard: PathGuard;
  settings: () => Settings;
  /** When the window running on a provider ends, null with none (see WindowKicker.endsAt); without it, the reading alone decides. */
  windowEndsAt?: (p: Provider) => number | null;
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
  /** How big the card was (see sizeCard), where its pick came from, why, the effort setting it started under and the most it may escalate to. Null on tasks from before these were recorded. */
  size: number | null;
  pick_src: Src | null;
  why: string | null;
  stop: AutopilotEffort | null;
  cap: number | null;
  /** How it turned out, once settled (see Calibrator). */
  outcome: string | null;
  /** Retries are counted by kind: a run that errored is not tests that failed. `attempts` is the total. */
  run_errors: number;
  test_fails: number;
  completion_retries: number;
  review_retries: number;
  pending_prompt: string | null;
  /** The task whose chat (and branch) this one continued, when it did. */
  chat_parent: number | null;
  /** How large the chat was after this task's last run, in tokens; null when the CLI didn't say. */
  ctx_tokens: number | null;
  /** A note the user sent while the task was running, until its next run takes it. */
  steer: string | null;
  /** The prompt you wrote when you ran the card yourself (Autopilot.runCard), sent in place of the card's text. */
  own_prompt: string | null;
  created_at: number;
  updated_at: number;
}

/** 'merged': the task branch was merged into the base branch from the review dialog; 'discarded': its work was thrown away there. */
export type TaskState = 'picked' | 'running' | 'reviewing' | 'verifying' | 'committing' | 'testing' | 'done' | 'blocked' | 'abandoned' | 'merged' | 'discarded';
export const ACTIVE_STATES: TaskState[] = ['picked', 'running', 'reviewing', 'verifying', 'committing'];

export function taskProvider(t: TaskRow, providers?: Provider[]): Provider {
  return t.state === 'reviewing' ? otherProvider(t.provider, providers) : t.provider;
}

export const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'needs_input', 'in_progress'], description: 'done only when the entire card is implemented and checked. in_progress when work remains that you can continue. needs_input only for an external prerequisite or decision you cannot resolve from the repository.' },
    summary: { type: 'string', description: 'One sentence: what changed.' },
    question: { type: 'string', description: 'Only for needs_input: what you need from the user.' },
    remaining: { type: 'array', items: { type: 'string' }, description: 'Unfinished requirements or checks. Empty when done. Never report done with unfinished work.' },
    verification: { type: 'string', description: 'What you actually checked, the commands or user flows exercised, and their results. Be explicit about checks you could not run.' },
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
  required: ['status', 'summary', 'verification'],
};

/** What a finished card's own session is asked before Clauto takes its work (see TaskRunner.selfCheck). */
export const SELF_CHECK = [
  'Before Clauto takes your work, go over it the way the user will when they try it.',
  'Run `git status` and `git diff` to see everything you changed (new files only show in the status). Then reread the card below and go through it requirement by requirement: is each one fully done, everywhere it applies (every list, screen, command or caller)? Look for bugs, unhandled edge cases, places you missed, leftovers (debug output, dead code, TODOs) and anything that doesn\'t match the code around it.',
  'Fix every concrete problem you find, then build or type-check and run the tests again. Don\'t start unrelated refactoring.',
  'Return the result again: status "done" with a summary of the whole card, verification evidence, an empty remaining list and commits covering all of its changes. Use "in_progress" if work remains you can continue, and "needs_input" only if the card truly can\'t be finished without the user.',
].join('\n');

/**
 * 'paused': the user paused autopilot mid-run; the task stays unfinished and continues on resume.
 * 'skipped': the user skipped the card; its work so far is kept on its branch and the card went to the Backlog.
 */
export type Outcome = 'finished' | 'blocked' | 'rate-limited' | 'unavailable' | 'paused' | 'budget-wait' | 'skipped';

/**
 * What the user asked of the card that is running, which ends its run: 'pause' leaves it to continue later,
 * 'accept' takes its work as it is, 'skip' sets the card aside, 'stop' blocks it. Asked twice, the stronger
 * of the two stands (see Autopilot.interrupt): a run only ever ends for one reason.
 */
export type Interrupt = 'pause' | 'accept' | 'skip' | 'stop';

export const DEFAULT_CLAUDE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(ls:*)'];

/** Committing, branching and pushing are Clauto's job: an AI that moves HEAD puts its work where nothing looks for it. */
export const GIT_WRITE_TOOLS = ['commit', 'checkout', 'switch', 'branch', 'reset', 'rebase', 'merge', 'stash', 'push', 'tag'].map((verb) => `Bash(git ${verb}:*)`);

/** CLI execution errors have a separate limit from incomplete output, review failures and test repairs. */
const MAX_ATTEMPTS = 2;
/** Two repair runs after the initial test failure, with the full failure output on each. */
const DEFAULT_TEST_ATTEMPTS = 3;
const MAX_COMPLETION_RETRIES = 2;
const MAX_REVIEW_ATTEMPTS = 3;
/** What the reason on a task may hold: the pick's reasons, then what escalating added. */
const MAX_WHY = 300;
/** A user's move that sends finished work back: out of these lanes into these (a discarded card may also be taken off the board). */
const REWORK_FROM = ['testing', 'done'];
const REWORK_TO = ['this week', 'backlog', 'deleted'];
/** What the AI is told when the session it worked in can't be continued. */
const RESUME_LOST = 'Clauto note: your earlier session on this card could not be resumed, so part of the work may already be in the repository. Check its current state (git status, git diff) first, then finish the card.';
/** A chat this large (see RunResult.ctxTokens) is too costly to carry into another card or round. */
const MAX_CHAT_TOKENS = 80_000;
/** A chat finished longer ago than this has gone cold. */
const MAX_CHAT_AGE_MS = 6 * 3600_000;
/** This many cards in a row blocked by run errors pause autopilot. */
const MAX_RUN_ERROR_BLOCKS = 3;
/** The start of a block reason that comes from the CLI failing, as opposed to the card (a question, tests, permissions). */
const RUN_FAILED = 'Failed twice. Last error:';
/** The CLI's own words for a saved session it can no longer find. */
export const SESSION_GONE = /no conversation found|(session|conversation|thread|rollout)\b[^\n]{0,60}(not found|no longer exists|does not exist|doesn't exist|expired)|no (saved )?(session|rollout|thread) found|could not find (a |the )?(session|conversation|thread)/i;

export function allowedToolsFor(p: Project): string[] {
  const tools = [...DEFAULT_CLAUDE_TOOLS];
  if (p.testCommand.trim()) tools.push(`Bash(${p.testCommand.trim()}:*)`);
  return [...new Set([...tools, ...p.allowedTools.filter(Boolean)])];
}

/** A CLI exiting successfully is not evidence that the card is complete. */
export function completionProblem(result: any): string | null {
  if (result?.status === 'needs_input') return `Needs input: ${String(result.question || result.summary || 'The AI needs input.')}`;
  if (result?.status === 'in_progress') return `Work remains: ${String((Array.isArray(result.remaining) ? result.remaining.join('; ') : '') || result.summary || 'continue the card')}`;
  if (result?.status !== 'done' || typeof result.summary !== 'string' || !result.summary.trim()) return 'The AI did not return a valid completion report with status "done" and a summary.';
  if (result.remaining != null && (!Array.isArray(result.remaining) || result.remaining.length)) return `Unfinished requirements: ${Array.isArray(result.remaining) ? result.remaining.join('; ') : String(result.remaining)}`;
  if (typeof result.verification !== 'string' || !result.verification.trim()) return 'The completion report is missing verification evidence. Run the relevant checks and report their actual results or the specific reason they could not run.';
  return null;
}

function recoveryPrompt(problem: string): string {
  return [
    `Clauto could not accept the previous result: ${headTail(problem)}`,
    'Continue working on the card. Inspect the repository and existing conventions to resolve routine questions, choose reasonable reversible defaults, and finish every remaining requirement. Preserve useful work already present.',
    'If a tool was denied, use a permitted alternative where possible; never bypass the permission or weaken tests. If an external prerequisite truly prevents completion, return needs_input with the exact missing input, what you inspected or tried, and why no permitted alternative works.',
    'Return the structured result: done only when the whole card is finished, with a summary, verification evidence, an empty remaining list and commits covering all changes; otherwise report in_progress or needs_input honestly.',
  ].join('\n\n');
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

/** Long test output keeps how it started (what ran, the first failures) and how it ended (the summary), without the middle. */
export function headTail(text: string, head = 1500, tail = 4000): string {
  const t = text.trim();
  return t.length <= head + tail ? t : `${t.slice(0, head)}\n…[${t.length - head - tail} characters left out]…\n${t.slice(-tail)}`;
}

/**
 * The card as a prompt, with any "#model [effort]" tag taken out. With the board
 * file, notes the card links to are added after it (their #tags never pick a model).
 * `own` is what the card itself says, without Clauto's "↳" history lines, and `notes` how many notes
 * it links to: the card is sized from these, never from the history or from what the notes hold.
 */
export function taskPrompt(card: CardView, ladder: Rung[], boardFile?: string): { prompt: string; tag: Tag | null; own: string; notes: number; chat: 'same' | 'new' | null } {
  const full = card.body.trim() ? `${card.title}\n\n${card.body}` : card.title;
  // "#same-chat" and "#new-chat" are for Clauto: they never reach the AI.
  const { tag: chat, text: untagged } = chatTag(full);
  const { tag, text } = parseTag(untagged, ladder);
  let section = '';
  let notes = 0;
  try {
    const linked = boardFile ? linkedNotes(boardFile, full) : [];
    section = notesSection(linked);
    notes = linked.length;
  } catch {
    // an unreadable link never stops the task
  }
  const own = text.split('\n').filter((l) => !l.trimStart().startsWith('↳')).join('\n').trim();
  // On a plain list a task is often a few words under a heading that says what it's about.
  const where = card.section ? `${text}\n\n(From the "${card.section}" section of the project's task list.)` : text;
  return { prompt: section ? `${where}\n\n${section}` : where, tag, own, notes, chat };
}

/** What autopilot decided about a card before starting it (see Autopilot.plan): what it runs on and why, and what it will cost. */
export interface Launch {
  choice: Choice;
  est: Estimate;
  /** The card's size, where the pick came from, the effort setting, and the most a retry may escalate to. */
  size: number;
  src: Src;
  stop: AutopilotEffort;
  cap: number;
  why: string;
  /** Added to the card's "picked up" note, e.g. that it ran ahead of a card that didn't fit. */
  note?: string;
  /** How the task runs: on the provider in `choice` alone, or reviewed by the other one ('both'). */
  workflow: ProviderMode;
  /** The prompt you wrote for the card when you ran it yourself (Autopilot.runCard): sent in place of the card's text. */
  prompt?: string;
}

export function taskInstructions(p: Project, choice: Choice): string {
  return [
    'You are running unattended for Clauto on a task from this project\'s kanban board. No human can answer questions during this run, and the user next sees your work when they try it, so finish the whole card.',
    'Work only inside this repository. Do not commit, switch or create branches, or push: Clauto commits your changes on a task branch after you finish, as the commits you propose in "commits". Stay on the branch you are on.',
    'Never add yourself as an author, co-author or contributor anywhere (commit messages, files, changelogs).',
    'Lines under the card that start with "↳" are Clauto\'s own notes from earlier rounds on this card (what was done, what blocked it): history, not instructions. Whatever the user wrote after a "Needs input" note is their answer to it.',
    'Do everything the card asks for, not just its first or easiest part. Find every place in the code it applies to (every list, screen, command or caller it covers) and change them all, following the conventions of the code around them. Update tests and docs your change affects. Keep to what the card asks for: no unrelated refactoring or reformatting.',
    'Never create, edit, rename or delete README files (README.md or any other README, in any folder), even when the card or your change seems to call for it: Clauto undoes any change to them before committing.',
    'First inspect the repository instructions, README, relevant code and test/build scripts. Turn the card into a concrete checklist of acceptance criteria, make a short implementation plan, then carry it out in this run. A plan, scaffold, placeholder, disconnected component or mock-only flow does not complete a request for working functionality.',
    'If the card changes what users see, first study how the app\'s existing UI is built (its theme, shared styles and components, and the screens around the one you change) and build on them, so the new parts look and behave like the rest of the app. Put new reusable styles or components where the existing ones live instead of styling one element inline.',
    'Before you finish, check your work: build or type-check the project and run its tests, fix anything that fails, then reread the card and make sure nothing it asks for is missing.',
    'For user-facing changes, exercise the affected flow with the available tools, including loading, empty, error and success states where relevant. Report the checks you actually performed in "verification"; never claim a check passed without running it.',
    p.testCommand.trim() ? `After you finish, Clauto runs \`${p.testCommand.trim()}\`. Make sure it passes.` : '',
    'Resolve routine implementation choices from the repository and existing conventions. If details are unspecified, choose a reasonable, reversible default and report the assumption. Investigate errors and try permitted alternatives before asking the user. Do not invent credentials, bypass permissions or make irreversible product decisions.',
    'Use "needs_input" only for a specific prerequisite you cannot resolve (such as missing credentials, required access or a consequential user decision), with the exact question and what you tried. If you can continue but work remains, return "in_progress" and list it in "remaining". Return "done" only for the whole finished card, with an empty "remaining" list, a summary, verification evidence and a commit plan.',
    p.extraInstructions.trim(),
    choice.appendNote,
    choice.appendNote ? 'Working economically never means leaving part of the card undone or unchecked, or out of keeping with the rest of the app.' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

const TEST_TIMEOUT_MS = 20 * 60_000;
/** After the test command itself has exited, how long a helper it left behind may keep its output pipes open. */
const TEST_EXIT_GRACE_MS = 1000;

/** The start and the end of a long output: what ran first and how it ended matter, the middle rarely does. */
function collect(head = 2000, tail = 20_000) {
  let first = '';
  let last = '';
  let cut = 0;
  return {
    add(s: string) {
      if (first.length < head) {
        const take = s.slice(0, head - first.length);
        first += take;
        s = s.slice(take.length);
      }
      last += s;
      if (last.length > tail) {
        cut += last.length - tail;
        last = last.slice(-tail);
      }
    },
    text: () => first + (cut ? `\n…[${cut} characters left out]…\n` : '') + last,
  };
}

/**
 * Run the project's test command. It settles when the command exits (not when every process that
 * inherited its output has), is stopped with everything it started on abort or after `timeoutMs`,
 * and never outlives an abort that came before it started.
 */
export function runTests(dir: string, cmd: string, signal?: AbortSignal, timeoutMs = TEST_TIMEOUT_MS, env: Record<string, string> = {}): Promise<{ ok: boolean; skipped: boolean; output: string }> {
  if (!cmd.trim()) return Promise.resolve({ ok: true, skipped: true, output: '' });
  if (signal?.aborted) return Promise.resolve({ ok: false, skipped: false, output: 'Stopped before the tests ran.' });
  return new Promise((resolve) => {
    // shell: /bin/sh on Linux and macOS, cmd.exe on Windows; on POSIX its own process group, so a kill reaches everything it started
    // No stdin: a command that reads it ends instead of waiting for input that never comes.
    const child = spawn(cmd, { shell: true, cwd: dir, env: { ...process.env, ...env, CI: '1', CLAUTO: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !isWin });
    const untrack = trackChild(child, cmd.slice(0, 30));
    const out = collect();
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    const abort = () => killTree(child);
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', abort);
      untrack();
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ ok, skipped: false, output: out.text() });
    };
    const add = (d: Buffer) => out.add(d.toString());
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    timer = setTimeout(() => {
      out.add(`\n[Clauto] The test command ran for more than ${timeoutMs >= 120_000 ? `${Math.round(timeoutMs / 60_000)} minutes` : `${Math.round(timeoutMs / 1000)}s`} and was stopped.`);
      killTree(child, 'SIGKILL');
      finish(false);
    }, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', (e) => {
      out.add(`\n${e.message}`);
      if (!child.pid) finish(false);
    });
    child.on('exit', (code) => {
      grace = setTimeout(() => {
        // Something it started still holds the pipes: stop it and report the result of the command itself.
        killTree(child, 'SIGKILL');
        finish(code === 0);
      }, TEST_EXIT_GRACE_MS);
    });
    child.on('close', (code) => finish(code === 0));
  });
}

/** The project's test command, with its own time limit and environment. */
export function runProjectTests(p: Project, signal?: AbortSignal) {
  return runTests(p.dir, p.testCommand, signal, (p.testTimeoutMin || 20) * 60_000, p.env);
}

/** What the AI is told when a note the user sent while it worked is taken. */
function steerPrompt(note: string): string {
  return `Clauto note: the user sent this while you were working on the card:\n\n${note}\n\nTake it into account and carry on with the card.`;
}

/** What the AI is told when its run was stopped only to continue on another model or effort. */
const SWITCHED = 'Clauto note: you were interrupted so the card can continue on a different model or effort setting. Nothing is wrong with your work so far: check where you left off (git status, git diff) and carry on with the card.';
/** How long a note shown in the status may be. */
const MAX_NOTE_SHOWN = 300;

/** Runs one card through Doing → Testing (or Blocked), recording each step before acting on it. */
export class TaskRunner {
  private c: Ctx;
  onStep: (task: TaskRow, step: string) => void = () => {};
  /** The error from the last run that found a provider unavailable. */
  unavailableError: string | null = null;
  /** What the user asked of the running card (see Interrupt). Set by Autopilot, which clears it when the run is over. */
  interrupt: Interrupt | null = null;
  /** The task whose own work is being checked right now (the self-check or the other provider's review), or null. */
  checking: number | null = null;
  /** Tasks whose check the user asked to leave out: the run in progress is stopped and the card goes on to its tests. */
  private uncheck = new Set<number>();
  /** Tasks whose run was stopped only to go on with the model and effort the user picked for them. */
  private repicked = new Set<number>();
  /** What the repository's hooks said when they last refused a card's commit (see finish). */
  private refusal = '';

  constructor(ctx: Ctx) {
    this.c = ctx;
  }

  private reviewerOf(t: TaskRow): Provider {
    return otherProvider(t.provider, this.c.settings().providers);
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
    return this.waiting()[0];
  }

  /** Every unfinished task, oldest first. More than one when a task set aside for its provider's limit let another start. */
  waiting(): TaskRow[] {
    return this.unfinished();
  }

  /** The same list, for showing: reading it for the status is never what a pass stumbles over. */
  unfinished(): TaskRow[] {
    return this.c.db.sql
      .prepare(`SELECT * FROM tasks WHERE state IN (${ACTIVE_STATES.map(() => '?').join(',')}) ORDER BY id`)
      .all(...ACTIVE_STATES) as unknown as TaskRow[];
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
    // A finished card the user sends back (or throws away in Review & push) wasn't done well enough: outcome learning hears of it.
    if (e.actor === 'user' && e.cardId && REWORK_FROM.includes(e.fromLane?.toLowerCase() ?? '') && REWORK_TO.includes(e.toLane.toLowerCase())) {
      this.learn(() => this.c.calibrator.rework(e.projectId, e.cardId!));
    }
    return ev;
  }

  /** Learning from outcomes is a side effect: whatever goes wrong in it never reaches the task. */
  private learn(fn: () => void) {
    try {
      fn();
    } catch (e) {
      console.error('[calibrate]', e);
    }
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

  /**
   * move() for steps that must not end in an error: a board without the lane, or a card the user took
   * off the board mid-run, would otherwise throw after the work was done and be retried forever.
   * Returns why it could not move the card, or null when it moved.
   */
  private tryMove(p: Project, file: string, task: TaskRow, to: string, note: string, usagePct: number | null): string | null {
    try {
      this.move(p, file, task, to, note, usagePct);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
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
  async start(p: Project, file: string, card: CardView & { id: string }, launch: Launch, signal: AbortSignal): Promise<Outcome> {
    const { choice, est } = launch;
    const provider = choice.provider ?? 'claude';
    const prev = this.latestForCard(p.id, card.id);
    const now = Date.now();
    const res = this.c.db.sql
      .prepare(
        `INSERT INTO tasks (project_id, card_id, title, round, state, model, effort, estimate, created_at, updated_at, provider, workflow, size, pick_src, why, stop, cap)
         VALUES (?, ?, ?, ?, 'picked', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.id, card.id, card.title, (prev?.round ?? 0) + 1, choice.model, choice.effort, JSON.stringify(est), now, now, choice.provider ?? 'claude', launch.workflow,
        launch.size, launch.src, launch.why.slice(0, MAX_WHY), launch.stop, launch.cap,
      );
    let task = this.get(Number(res.lastInsertRowid));
    // A note the last round never got to (it was blocked first) is still the user's word on the card: this round takes it.
    if (prev?.steer) {
      this.update(prev.id, { steer: null });
      this.update(task.id, { steer: prev.steer });
      task = this.get(task.id);
    }
    this.onStep(task, 'preparing git branch');
    const parts = taskPrompt(card, this.ladderOf(provider), file);
    if (launch.prompt?.trim()) {
      parts.prompt = launch.prompt.trim();
      this.update(task.id, { own_prompt: parts.prompt });
      task = this.get(task.id);
    }
    /** The chat this round continues, and the note to start over with when the CLI no longer has it. */
    let carry: { sessionId: string; prompt: string; lost: string } | null = null;
    let continued = '';

    try {
      if (!(await g.isRepo(p.dir))) return this.block(p, file, task, 'Project folder is not a git repository.');
      if (!(await g.hasIdentity(p.dir))) return this.block(p, file, task, `${g.NO_IDENTITY}, then move the card back to This week.`, false);
      const dirty = await g.dirtyFiles(p.dir, await g.ownPaths(p.dir, [file]));
      if (dirty.length) {
        const list = dirty.slice(0, 3).join(', ') + (dirty.length > 3 ? ` +${dirty.length - 3} more` : '');
        return this.block(p, file, task, `Working tree has uncommitted changes (${list}). Commit or stash them, then move the card back to This week.`, false);
      }
      const base = await g.resolveBase(p.dir, p.baseBranch);
      // A retry keeps any WIP, but discarded or merged work starts fresh from the base.
      const earlier = this.lastBranch(p.id, card.id);
      let branch = earlier && (await g.branchExists(p.dir, earlier)) ? earlier : null;
      let chained: { parent: TaskRow; sessionId: string; reason: string } | null = null;
      if (branch) {
        // Another round of the card goes on in its own chat while that is still small.
        const session = parts.chat !== 'new' && (p.chat !== 'never' || parts.chat === 'same') && prev ? this.ownSession(prev, provider) : null;
        if (session && prev) {
          carry = {
            sessionId: session,
            prompt: [
              `Clauto note: this card is back for another round. What you did on it before is on the branch you are on (see \`git log ${base}..HEAD\`); work in progress from a blocked round is in its files. Build on that instead of starting over.`,
              `Card, as it reads now (whatever the user wrote after a "Needs input" note is their answer to it):\n${parts.prompt}`,
            ].join('\n\n'),
            lost: '',
          };
          this.update(task.id, { chat_parent: prev.id });
        }
      } else {
        if (signal.aborted) return this.halt(p, file, task, signal);
        chained = await this.chainFor(p, file, task, parts, launch, base, signal);
        if (signal.aborted) return this.halt(p, file, task, signal);
        branch = chained
          ? chained.parent.branch!
          : await g.freeBranch(p.dir, g.branchSlug(parseTag(chatTag(card.title).text, this.ladderOf(provider)).text), this.branchNames(p.id));
      }
      await g.checkoutTaskBranch(p.dir, base, branch);
      this.update(task.id, { branch, base });
      if (chained) {
        const joined = ` · same chat as "${chained.parent.title}"${chained.reason ? `: ${chained.reason}` : ''}`.slice(0, MAX_WHY);
        this.update(task.id, { chat_parent: chained.parent.id, session_id: chained.sessionId, why: `${(task.why ?? '').slice(0, MAX_WHY - joined.length)}${joined}` });
        continued = `continues the chat of "${chained.parent.title}"`;
        const many = this.cardsOn(p.id, chained.parent.branch!) > 1;
        const intro = `Clauto note: this is a new card in the same chat. The card${many ? 's' : ''} you finished before it ${many ? 'are' : 'is'} committed on this branch (see \`git log ${base}..HEAD\`); leave that work as it is unless this card asks to change it. From here on, your summary, verification and commits cover this card's changes only.`;
        carry = {
          sessionId: chained.sessionId,
          prompt: `${intro}\n\nCard:\n${parts.prompt}`,
          lost: `Clauto note: the earlier chat could not be resumed. The card(s) before this one are already committed on this branch (see \`git log ${base}..HEAD\`); leave that work as it is unless this card asks to change it. Your summary, verification and commits cover this card's changes only.`,
        };
      } else if (carry) this.update(task.id, { session_id: carry.sessionId });
      task = this.get(task.id);
    } catch (e) {
      return this.block(p, file, task, `Git error: ${(e as Error).message}`, false);
    }

    // No Doing lane, or the card is already gone: block it with the reason instead of working on a card that can't be tracked.
    // The note says what it runs on and the first of why (the rest is on the task and in the status).
    const detail = launch.why.split(' · ').slice(1).join(' · ');
    const reasons = detail.length > 120 ? `${detail.slice(0, 119)}…` : detail;
    const moved = this.tryMove(p, file, task, 'Doing', `picked up · ${choice.model}/${choice.effort} · est ${fmtRange(est)}${reasons ? ` · ${reasons}` : ''}${launch.note ? ` · ${launch.note}` : ''}${continued ? ` · ${continued}` : ''}`, null);
    if (moved) return this.block(p, file, this.get(task.id), `Could not move the card to Doing: ${moved}`);
    this.step(task, 'running', 'AI is working');
    return this.work(this.get(task.id), p, file, choice, signal, { prompt: carry?.prompt ?? parts.prompt, fresh: true, est, resumeFrom: carry?.sessionId, lostChat: carry?.lost });
  }

  /** The chat a card's earlier round can continue: its session, while the chat is still small, on the same account. */
  private ownSession(prev: TaskRow, provider: Provider): string | null {
    if (prev.provider !== provider || (prev.ctx_tokens ?? 0) > MAX_CHAT_TOKENS) return null;
    return this.sessionOf([prev.id], provider);
  }

  /** The newest session any run of these tasks on `provider` ended in (it can change on a resume). */
  private sessionOf(taskIds: number[], provider: Provider): string | null {
    if (!taskIds.length) return null;
    const r = this.c.db.sql
      .prepare(`SELECT session_id FROM runs WHERE kind = 'task' AND provider = ? AND session_id IS NOT NULL AND task_id IN (${taskIds.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`)
      .get(provider, ...taskIds) as { session_id: string } | undefined;
    return r?.session_id ?? null;
  }

  private cardsOn(projectId: number, branch: string): number {
    return this.onBranches(projectId).filter((t) => t.branch === branch).length;
  }

  /** The card's earlier chat to continue and why, or null for a chat and branch of its own. */
  private async chainFor(
    p: Project, file: string, task: TaskRow, parts: ReturnType<typeof taskPrompt>, launch: Launch, base: string, signal: AbortSignal,
  ): Promise<{ parent: TaskRow; sessionId: string; reason: string } | null> {
    if (parts.chat === 'new' || (p.chat === 'never' && parts.chat !== 'same')) return null;
    const found = await this.chainCandidate(p, file, task, launch, base);
    if (!found) return null;
    if (parts.chat === 'same') return { ...found, reason: 'its #same-chat tag' };
    if (p.chat === 'always') return { ...found, reason: 'this project keeps one chat' };
    const verdict = await this.classify(p, task, parts.own, found.parent, launch.choice.provider ?? 'claude', base, signal);
    return verdict?.related ? { ...found, reason: verdict.reason } : null;
  }

  /**
   * The earlier card this one could continue the chat and branch of, or null: the project's latest card, finished and
   * still waiting for review on a branch with nothing unfinished on it, run the same way, with a chat that is
   * recent, small enough and not too long already.
   */
  async chainCandidate(p: Project, file: string, task: TaskRow, launch: Launch, base: string): Promise<{ parent: TaskRow; sessionId: string } | null> {
    const provider = launch.choice.provider ?? 'claude';
    const parent = this.c.db.sql
      .prepare("SELECT * FROM tasks WHERE project_id = ? AND id != ? AND NOT (state = 'abandoned' AND branch IS NULL) ORDER BY id DESC LIMIT 1")
      .get(p.id, task.id) as unknown as TaskRow | undefined;
    if (!parent?.branch || parent.card_id === task.card_id || !['testing', 'done'].includes(parent.state)) return null;
    if (parent.provider !== provider || parent.workflow !== launch.workflow || parent.base !== base) return null;
    if ((parent.ctx_tokens ?? 0) > MAX_CHAT_TOKENS || Date.now() - parent.updated_at > MAX_CHAT_AGE_MS) return null;
    // Whoever the cards on the branch are, all of them must still be waiting for review, on the board too.
    const on = this.onBranches(p.id).filter((t) => t.branch === parent.branch);
    if (!on.length || on.some((t) => !['testing', 'done'].includes(t.state))) return null;
    try {
      for (const t of on) {
        const lane = this.c.store.card(file, t.card_id)?.lane.toLowerCase();
        if (lane && lane !== 'testing' && lane !== 'done') return null;
      }
    } catch {
      return null;
    }
    // Count the cards in the chat, not their rounds.
    const cards = new Set<string>();
    for (let t: TaskRow | undefined = parent; t && cards.size <= p.chatMaxCards; t = t.chat_parent ? this.get(t.chat_parent) : undefined) cards.add(t.card_id);
    if (cards.size + 1 > p.chatMaxCards) return null;
    if (!(await g.branchExists(p.dir, parent.branch)) || !(await g.aheadCount(p.dir, base, parent.branch))) return null;
    if ((await g.commits(p.dir, `${base}..${parent.branch}`)).some((c) => c.subject.startsWith('clauto(wip):'))) return null;
    const ids = (this.c.db.sql.prepare('SELECT id FROM tasks WHERE project_id = ? AND branch = ?').all(p.id, parent.branch) as { id: number }[]).map((r) => r.id);
    const sessionId = this.sessionOf(ids, provider);
    return sessionId ? { parent, sessionId } : null;
  }

  /**
   * Ask a cheap model, with no tools, whether the card builds on what the earlier card left on its branch. Anything
   * but a clear answer (an error, a limit, an outage, a stop) is not an answer: the card gets a chat of its own.
   */
  private async classify(p: Project, task: TaskRow, text: string, parent: TaskRow, provider: Provider, base: string, signal: AbortSignal): Promise<{ related: boolean; reason: string } | null> {
    if (!this.budgetAvailable(provider)) return null;
    this.onStep(task, 'checking whether it continues the last card');
    const cheapest = this.ladderOf(provider)[0];
    if (!cheapest) return null;
    const earlier = {
      cards: this.onBranches(p.id).filter((t) => t.branch === parent.branch).map((t) => ({ title: t.title, summary: t.summary })),
      files: (await g.changedFiles(p.dir, base, parent.branch!)).map((f) => f.path),
    };
    const { result: r } = await this.c.runner.run({
      kind: 'branch',
      projectId: p.id,
      // Not the card's own: what this run spends is not what the card cost.
      taskId: null,
      choice: { provider, model: cheapest.model, effort: 'low', appendNote: '', complexity: 0, preset: 'balanced' },
      prompt: chainPrompt(text, earlier),
      append: chainInstructions(p),
      cwd: p.dir,
      allowedTools: [],
      disallowedTools: ['Edit', 'Write', 'NotebookEdit', 'Bash'],
      jsonSchema: CHAIN_SCHEMA,
      env: p.env,
      estimate: null,
      features: null,
      signal,
    });
    return r.ok ? parseChain(r.structured ?? tryJson(r.text)) : null;
  }

  /** Continue a task left unfinished by a crash, restart or rate limit. Never re-runs completed work. */
  async resume(task: TaskRow, signal: AbortSignal): Promise<Outcome> {
    // As it is now: the user may have skipped or stopped it since the pass that found it waiting.
    task = this.get(task.id);
    if (!task || !ACTIVE_STATES.includes(task.state)) return 'finished';
    const p = this.c.db.getProject(task.project_id);
    const file = p ? this.boardFile(p) : null;
    if (!p || !file) {
      this.update(task.id, { state: 'abandoned', blocked_reason: 'project or board no longer configured' });
      return 'blocked';
    }
    // The model and effort are what the task last ran on (an escalation is saved when it happens); the rest is as it was picked.
    const stop = task.stop && AUTOPILOT_EFFORTS.includes(task.stop) ? task.stop : 'auto';
    const economical = stop === 'fast' || stop === 'fastest' || (stop === 'auto' && presetOf(p.dial) === 'low');
    const choice: Choice = {
      provider: task.provider,
      model: task.model ?? 'sonnet',
      effort: (task.effort as Choice['effort']) ?? 'medium',
      // Once a task has needed a retry the note is gone (an escalated retry runs without it).
      appendNote: economical && task.attempts === 0 ? this.c.settings().economyNote : '',
      complexity: task.size ?? 0.5,
      preset: stop === 'auto' ? presetOf(p.dial) : economical ? 'low' : 'max',
    };

    if (task.state === 'picked' || (task.state === 'running' && !task.session_id && !task.pending_prompt)) {
      // Nothing ran yet: put the card back and let it be picked again.
      if (task.base) await g.checkout(p.dir, task.base).catch(() => {});
      let failed: string | null = null;
      try {
        const where = this.c.store.card(file, task.card_id);
        if (where && where.lane.toLowerCase() === 'doing') failed = this.tryMove(p, file, task, 'This week', 'interrupted before the AI started · requeued', null);
      } catch (e) {
        failed = (e as Error).message;
      }
      this.update(task.id, { state: 'abandoned', ...(failed ? { blocked_reason: `could not requeue the card: ${failed}` } : {}) });
      return 'finished';
    }

    if (task.branch) {
      try {
        await g.checkout(p.dir, task.branch);
        // If the task was parked, its edits are in a commit on top of the branch: take it apart, so the tree is as the AI left it.
        await g.unpark(p.dir, task.base);
      } catch (e) {
        return this.block(p, file, task, `Could not return to branch ${task.branch}: ${(e as Error).message}`);
      }
    }
    if (task.state === 'committing') return this.finish(p, file, this.get(task.id), task.tests_passed === 1) as Promise<Outcome>;
    if (task.state === 'verifying' || task.state === 'reviewing') return this.work(task, p, file, choice, signal, { verifyOnly: true });
    return this.work(task, p, file, choice, signal, {
      prompt: task.pending_prompt ?? `Clauto was interrupted while you were working on this task. Check the current state of the repository and finish the task.\n\nCard:\n${this.cardPrompt(file, task)}`,
      fresh: !task.session_id,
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
   * A task is waiting (paused, usage limit, outage, active hours, budget). Its edits would sit uncommitted
   * in the user's checkout for hours, and whatever the user changes meanwhile would be swept into the card's
   * commit. So commit them on the task branch as a park commit and go back to the base branch; resume()
   * takes the commit apart again. Does nothing when the task isn't checked out. Returns why it couldn't, or null.
   */
  async park(task: TaskRow, why: string): Promise<string | null> {
    const p = this.c.db.getProject(task.project_id);
    const file = p && this.boardFile(p);
    if (!p || !file || !task.branch || !task.base) return null;
    try {
      // Anywhere else (already parked, or the user is on their own branch) the checkout isn't ours to touch.
      if ((await g.currentBranch(p.dir)) !== task.branch) return null;
      const own = await g.ownPaths(p.dir, [file]);
      if ((await g.dirtyFiles(p.dir, own)).length) await g.commitAll(p.dir, g.parkMessage(task.title, why, task.card_id), own, true);
      await g.checkout(p.dir, task.base);
      return null;
    } catch (e) {
      return oneLine((e as Error).message);
    }
  }

  /**
   * Why a waiting task can't pick up its branch yet, or null. If the user left changes of their own in the
   * checkout, switching to the task branch would mix them with the AI's work: wait for them to commit or stash.
   */
  async resumeBlocker(task: TaskRow): Promise<string | null> {
    const p = this.c.db.getProject(task.project_id);
    const file = p && this.boardFile(p);
    // A task that never started only has its card put back; it doesn't use the branch.
    if (!p || !file || !task.branch || task.state === 'picked' || (task.state === 'running' && !task.session_id)) return null;
    try {
      if ((await g.currentBranch(p.dir)) === task.branch) return null;
      const dirty = await g.dirtyFiles(p.dir, await g.ownPaths(p.dir, [file]));
      if (!dirty.length) return null;
      const list = dirty.slice(0, 3).join(', ') + (dirty.length > 3 ? ` +${dirty.length - 3} more` : '');
      return `uncommitted changes in the repo (${list}); commit or stash them so the task can continue on ${task.branch}`;
    } catch {
      return null;
    }
  }

  /** A card whose runs keep throwing: block it with the reason; if even the board can't take that, only the database records it. */
  async giveUp(task: TaskRow, reason: string): Promise<void> {
    const p = this.c.db.getProject(task.project_id);
    const file = p && this.boardFile(p);
    try {
      if (p && file) {
        await this.block(p, file, this.get(task.id), reason);
        return;
      }
    } catch {
      // recorded below
    }
    this.step(this.get(task.id), 'blocked', 'blocked', { blocked_reason: reason });
    this.learn(() => this.c.calibrator.settle(task.id));
  }

  /**
   * Cards blocked in a row by the CLI failing (not by a question, a permission, or tests) point at something wrong
   * with the setup, like an expired login, rather than with the cards. Returns the last error once that many have
   * happened, and starts counting again.
   */
  systemicFailure(): string | null {
    const streak = this.c.db.getMeta<number>('runErrorStreak', 0);
    if (streak < MAX_RUN_ERROR_BLOCKS) return null;
    const last = this.c.db.getMeta<string>('runErrorLast', '');
    this.c.db.setMeta('runErrorStreak', 0);
    return last || 'unknown error';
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

  /** The last branch with work to continue; discarded and merged rounds retire it. */
  private lastBranch(projectId: number, cardId: string): string | null {
    const r = this.c.db.sql
      .prepare('SELECT branch, state FROM tasks WHERE project_id = ? AND card_id = ? AND branch IS NOT NULL ORDER BY round DESC LIMIT 1')
      .get(projectId, cardId) as { branch: string; state: TaskState } | undefined;
    return r && !['discarded', 'merged'].includes(r.state) ? r.branch : null;
  }

  /** Every branch name a card in the project has had, so a new card never takes over an old card's name. */
  private branchNames(projectId: number): string[] {
    const rows = this.c.db.sql.prepare('SELECT DISTINCT branch FROM tasks WHERE project_id = ? AND branch IS NOT NULL').all(projectId) as { branch: string }[];
    return rows.map((r) => r.branch);
  }

  /** Other cards have rows on the task's branch. */
  private sharesBranch(projectId: number, task: TaskRow): boolean {
    return !!this.c.db.sql.prepare('SELECT 1 FROM tasks WHERE project_id = ? AND branch = ? AND card_id != ? LIMIT 1').get(projectId, task.branch, task.card_id);
  }

  /** On a branch shared with other cards, a card without any commits of its own leaves it, so it doesn't hold their work up. */
  private async leaveIfIdle(p: Project, task: TaskRow) {
    if (!task.branch || !task.base) return;
    if (this.sharesBranch(p.id, task) && !(await g.cardCommitCount(p.dir, task.base, task.branch, task.card_id))) {
      this.c.db.sql.prepare('UPDATE tasks SET branch = NULL, updated_at = ? WHERE project_id = ? AND card_id = ? AND branch = ?').run(Date.now(), p.id, task.card_id, task.branch);
    }
  }

  /**
   * A run errored or the tests failed: the retry goes on the next option up (see stepUp), within what the
   * task may escalate to, and without the economy note. A pin or a tag without an effort only gets more effort;
   * a tag that names its effort stays as written, and so does everything when escalating is off. The new pick
   * is saved on the task, so a restart resumes on it. `label` is what the status says, null when nothing changed.
   */
  private escalate(task: TaskRow, choice: Choice, cause: string): { choice: Choice; label: string | null } {
    // Recovery must not keep a brevity/economy instruction, even at the model ceiling or with escalation off.
    choice = { ...choice, appendNote: '' };
    const s = this.c.settings();
    if (!s.escalate || task.cap === null || !task.pick_src) return { choice, label: null };
    const provider = choice.provider ?? 'claude';
    const ps = providerSettings(s, provider);
    const efforts = provider === 'codex' ? CODEX_EFFORTS : EFFORTS;
    const fixed = task.pick_src === 'tag' || task.pick_src === 'pin';
    // A retry stays inside autopilot's range, which a tag or a pin isn't held to.
    const next = stepUp(ps.ladder, choice, task.cap, fixed, efforts, fixed ? undefined : rangeOf(ps.ladder, ps.range, efforts).allow);
    if (next.model === choice.model && next.effort === choice.effort) return { choice, label: null };
    this.update(task.id, { model: next.model, effort: next.effort, why: `${task.why ?? ''} · ↑ ${next.model}/${next.effort} after ${cause}`.slice(0, MAX_WHY) });
    return { choice: { ...choice, model: next.model, effort: next.effort, appendNote: '' }, label: `retrying on ${next.model}/${next.effort}` };
  }

  private budgetAvailable(provider: Provider): boolean {
    const usage = this.c.runner.usageFor(provider).state();
    const limits = providerSettings(this.c.settings(), provider);
    return !usage.rateLimitedUntil && !usage.weeklyCapHit
      && (usage.window.usedPct ?? 0) < limits.windowBudgetPct
      && (usage.week.usedPct ?? 0) < weekCapToday(limits, new Date(), usage.week.resetsAt);
  }

  private async work(
    task: TaskRow,
    p: Project,
    file: string,
    choice: Choice,
    signal: AbortSignal,
    opts: { prompt?: string; fresh?: boolean; est?: Estimate; verifyOnly?: boolean; resumeFrom?: string; lostChat?: string },
  ): Promise<Outcome> {
    const original = this.cardPrompt(file, task);
    let nextPrompt = task.pending_prompt ?? opts.prompt ?? original;
    /** The next run is the task's first: a new chat, or one continued from `resumeFrom`. */
    let first = !!opts.fresh;
    let resumeFrom = opts.resumeFrom;
    let summary = task.summary ?? '';
    let skipRun = !!opts.verifyOnly;
    /** The test failure the next run is to fix, kept so a run that has to start over still hears about it. */
    let fix = task.pending_prompt ?? '';
    let startedOver = false;
    /** What to tell the AI when the chat a first run was to continue can't be found. */
    let lostChat = opts.lostChat;

    const maxTests = p.testAttempts || DEFAULT_TEST_ATTEMPTS;
    for (;;) {
      if (signal.aborted) return this.halt(p, file, task, signal);
      choice = this.picked(task.id, choice);
      if (!skipRun) {
        // A note the user sent while nothing was running (the tests, or between runs) goes with this run.
        const waiting = this.takeSteer(task.id);
        if (waiting) nextPrompt = `${nextPrompt}\n\n${steerPrompt(waiting)}`;
        // Keep the exact instruction until an accepted result, including through a quota wait or restart.
        this.update(task.id, { pending_prompt: nextPrompt });
        if (!this.budgetAvailable(task.provider)) return 'budget-wait';
        const append = taskInstructions(p, choice);
        // The chat a run goes on in: another card's on a first run that continues one, else the task's own once it has one.
        const resumeId = first ? (resumeFrom ?? null) : this.get(task.id).session_id;
        const resumedRun = !!resumeId;
        const exec = await this.c.runner.run({
          kind: 'task',
          projectId: p.id,
          taskId: task.id,
          choice,
          prompt: nextPrompt,
          append,
          cwd: p.dir,
          allowedTools: allowedToolsFor(p),
          disallowedTools: GIT_WRITE_TOOLS,
          autoPermissions: p.autoPermissions,
          jsonSchema: RESULT_SCHEMA,
          resumeId,
          env: p.env,
          estimate: first ? (opts.est ?? null) : null,
          // A run that carries an earlier chat costs more than its card does: it must not teach the estimator.
          features: first && !resumeId ? features(nextPrompt, choice, 'task', p.id) : null,
          signal,
          onSession: (id) => this.update(task.id, { session_id: id }),
        });
        first = false;
        resumeFrom = undefined;
        const r = exec.result;
        if (r.ctxTokens != null) this.update(task.id, { ctx_tokens: r.ctxTokens });
        // A switch asked for as the run was ending anyway took effect by itself: the next run is on the new pick.
        if (!r.killed) this.repicked.delete(task.id);
        const t = this.get(task.id);
        // Only Claude's runs are counted in % here: Codex and Antigravity quotas belong to their own accounts.
        if ((choice.provider ?? 'claude') === 'claude') this.update(task.id, { usage_pct: t.usage_pct + (exec.actual.window || 0) });

        if (r.killed) {
          // Stopped to take the user's note, not by the user: the same chat goes on with it, and no attempt is used.
          const note = signal.aborted ? null : this.takeSteer(task.id);
          // Or to go on with the model and effort the user just picked for it.
          const switched = this.repicked.delete(task.id) && !signal.aborted;
          if (!note && !switched) return this.halt(p, file, task, signal);
          const session = this.get(task.id).session_id;
          const say = note ? steerPrompt(note) : SWITCHED;
          nextPrompt = session ? say : `${original}\n\n${fix ? `${fix}\n\n` : ''}${say}`;
          first = !session;
          this.step(this.get(task.id), null, note ? 'taking your note' : 'continuing on what you picked', { pending_prompt: nextPrompt });
          continue;
        }
        if (!r.ok && resumedRun && !startedOver && !r.rateLimited && !r.unavailable && SESSION_GONE.test(r.error ?? '')) {
          // The CLI no longer has the saved session (cleaned up, or another machine's): start over from the card
          // instead of blocking it, and say that earlier work may already be in the repository.
          startedOver = true;
          this.update(task.id, { session_id: null });
          nextPrompt = [
            this.cardPrompt(file, this.get(task.id)),
            lostChat ?? RESUME_LOST,
            fix,
          ].filter(Boolean).join('\n\n');
          first = true;
          continue;
        }
        if (r.rateLimited) {
          this.onStep(this.get(task.id), 'waiting for usage limit reset');
          return 'rate-limited';
        }
        if (r.unavailable) {
          // Not the task's fault: it stays unfinished, without using up an attempt, and resumes once the provider is back.
          this.unavailableError = r.error;
          this.onStep(this.get(task.id), `waiting for ${choice.provider ?? 'claude'} to come back`);
          return 'unavailable';
        }
        const structured = r.structured ?? tryJson(r.text);
        if (!r.ok) {
          const runErrors = t.run_errors + 1;
          this.update(task.id, { attempts: t.attempts + 1, run_errors: runErrors });
          if (runErrors >= MAX_ATTEMPTS) return this.block(p, file, this.get(task.id), `${RUN_FAILED} ${oneLine(r.error ?? 'unknown error')}`);
          const up = this.escalate(this.get(task.id), choice, 'a run error');
          choice = up.choice;
          if (up.label) this.onStep(this.get(task.id), up.label);
          // A resumed session that failed is not resumed again (it may be dead): the retry starts from the card.
          const dropped = resumedRun && !startedOver && !!this.get(task.id).session_id;
          if (dropped) {
            startedOver = true;
            this.update(task.id, { session_id: null });
          }
          // Without a session to resume, the retry has to start from the original prompt.
          nextPrompt = this.get(task.id).session_id
            ? `${fix}\n\nThe previous attempt ended with an error: ${oneLine(r.error ?? '')}. Continue the task.`
            : `${original}\n\n${dropped ? `${lostChat ?? RESUME_LOST}\n\n` : ''}${fix}\n\nThe previous attempt ended with an error: ${oneLine(r.error ?? '')}. Inspect the existing work and continue.`;
          first = !this.get(task.id).session_id;
          continue;
        }
        const problem = completionProblem(structured);
        if (problem) {
          const detail = r.denials.length ? `${problem}\nNeeded permissions that were denied: ${[...new Set(r.denials)].slice(0, 5).join(', ')}` : problem;
          const current = this.get(task.id);
          if (current.completion_retries >= MAX_COMPLETION_RETRIES) return this.block(p, file, current, detail);
          fix = recoveryPrompt(detail);
          nextPrompt = `${original}\n\n${fix}`;
          this.update(task.id, { completion_retries: current.completion_retries + 1, attempts: current.attempts + 1, pending_prompt: nextPrompt });
          const up = this.escalate(this.get(task.id), choice, 'unfinished work');
          choice = up.choice;
          this.onStep(this.get(task.id), up.label ?? 'resolving unfinished work');
          first = !this.get(task.id).session_id;
          continue;
        }
        summary = String(structured?.summary || firstLine(r.text) || 'completed');
        // A later run (e.g. the test fix) proposes commits for the whole card, so its plan replaces the earlier one.
        const plan = parsePlan(structured?.commits);
        this.step(task, 'verifying', p.testCommand ? 'running tests' : 'finishing', { summary, commit_plan: plan ? JSON.stringify(plan) : null, pending_prompt: null, reviewed: 0 });
      }
      skipRun = false;

      const checked = await this.selfCheck(this.get(task.id), p, file, choice, signal);
      if (checked) return checked;

      // Save the handoff before starting it. A crash, pause or quota wait resumes the reviewer,
      // never the implementer's session in a different CLI.
      const reviewTask = this.get(task.id);
      if (reviewTask.workflow === 'both' && !reviewTask.reviewed) {
        this.step(reviewTask, 'reviewing', `${this.reviewerOf(reviewTask)} is reviewing and fixing`);
        const outcome = await this.review(this.get(task.id), p, file, signal);
        if (outcome) return outcome;
      }

      const test = await runProjectTests(p, signal);
      if (signal.aborted) return this.halt(p, file, task, signal);
      if (test.ok) {
        // A note that came in while the tests ran gets one more run before the card can finish.
        const late = this.takeSteer(task.id);
        if (late) {
          const session = this.get(task.id).session_id;
          nextPrompt = session ? steerPrompt(late) : `${original}\n\n${steerPrompt(late)}`;
          first = !session;
          this.step(task, 'running', 'taking your note', { pending_prompt: nextPrompt, reviewed: 0, tests_passed: null });
          continue;
        }
        this.update(task.id, { tests_passed: test.skipped ? null : 1 });
        const ready = this.get(task.id);
        // A commit the repository's hooks refuse is repaired like a failing test, while a repair run is left.
        const done = await this.finish(p, file, ready, ready.tests_passed === 1, { repair: ready.test_fails + 1 < maxTests });
        if (done !== 'commit-refused') return done;
        const fails = ready.test_fails + 1;
        this.update(task.id, { attempts: ready.attempts + 1, test_fails: fails, reviewed: 0 });
        fix = [
          `Clauto tried to commit your work and the repository refused the commit: one of its hooks (a linter, a formatter, tests or a rule for commit messages) said no. This is attempt ${fails + 1} of ${maxTests}${fails + 1 >= maxTests ? ', the last one: if the commit is refused again, the card goes to Blocked' : ''}.`,
          `Card: ${original}`,
          headTail(this.refusal),
          'Fix the problem the hook reports, in the code or in the commit messages you propose, so the commit goes through; never bypass, skip or disable the hook. Then return the result again with commits covering all of the card\'s changes.',
        ].join('\n\n');
        nextPrompt = fix;
        const up = this.escalate(this.get(task.id), choice, 'a refused commit');
        choice = up.choice;
        this.step(task, 'running', up.label ?? 'fixing what the repository\'s hook refused', { pending_prompt: nextPrompt, tests_passed: null });
        continue;
      }
      const t = this.get(task.id);
      const fails = t.test_fails + 1;
      this.update(task.id, { attempts: t.attempts + 1, test_fails: fails, tests_passed: 0, reviewed: 0 });
      const lastLines = test.output.trim().split('\n').slice(-3).join(' | ');
      if (fails >= maxTests) return this.block(p, file, this.get(task.id), `Tests failed after ${maxTests} attempt${maxTests === 1 ? '' : 's'}: ${lastLines}`);
      const last = fails + 1 >= maxTests;
      fix = [
        `The test command \`${p.testCommand}\` failed. This is attempt ${fails + 1} of ${maxTests}${last ? ', the last one: if the tests still fail, the card goes to Blocked' : ''}.`,
        `Card: ${original}`,
        headTail(test.output),
        'Fix the problem at its cause so the tests pass; never weaken, skip or delete tests to make them pass.',
      ].join('\n\n');
      nextPrompt = fix;
      const up = this.escalate(this.get(task.id), choice, 'failing tests');
      choice = up.choice;
      this.step(task, 'running', up.label ?? 'fixing failing tests', { pending_prompt: nextPrompt });
    }
  }

  /** The task's choice with the model and effort on its row, which an escalation or the user's own pick may have changed. */
  private picked(taskId: number, choice: Choice): Choice {
    const row = this.get(taskId);
    if (!row?.model || !row.effort || (row.model === choice.model && row.effort === choice.effort)) return choice;
    return { ...choice, model: row.model, effort: row.effort as Choice['effort'] };
  }

  /** The ladder of the provider a task runs on, so a tag naming one of its models is read as a tag and kept out of the prompt. */
  private ladderOf(provider: Provider = 'claude'): Rung[] {
    return providerSettings(this.c.settings(), provider).ladder;
  }

  private cardParts(file: string, task: TaskRow): ReturnType<typeof taskPrompt> | null {
    // A card you ran yourself is held to the prompt you wrote for it, not the card's own text.
    if (task.own_prompt) return { prompt: task.own_prompt, tag: null, own: task.own_prompt, notes: 0, chat: null };
    try {
      const card = this.c.store.card(file, task.card_id);
      if (card) return taskPrompt(card.card, this.ladderOf(task.provider), file);
    } catch {
      // an unreadable board falls back to the title
    }
    return null;
  }

  /** The card as the AI was first given it, read from the board again (a resumed task doesn't keep its prompt). */
  private cardPrompt(file: string, task: TaskRow): string {
    return this.cardParts(file, task)?.prompt ?? task.title;
  }

  /**
   * By hand, a person reads what the AI did and asks for what it missed before trying it; unattended, nobody does.
   * So once a card is done, its own session gets one pass over its changes against the card (see SELF_CHECK).
   * Paired cards use the other provider. Every new implementation or test repair invalidates the
   * previous review; a failing check must recover before the card can be accepted.
   */
  private async selfCheck(task: TaskRow, p: Project, file: string, choice: Choice, signal: AbortSignal): Promise<Outcome | null> {
    // The project may turn the check on or off whatever Settings say.
    const on = p.selfCheck === 'on' ? true : p.selfCheck === 'off' ? false : this.c.settings().selfCheck;
    if (!on || task.workflow === 'both' || task.reviewed) return null;
    // 'verifying' with reviewed unset: a crash or a wait during the check comes back here, not to a new implementer run.
    this.checking = task.id;
    this.step(task, 'verifying', 'checking its own work');
    return this.checkWork(task, p, file, { ...choice, appendNote: '' }, signal, `${SELF_CHECK}\n\nCard:\n${this.cardPrompt(file, task)}`, false);
  }

  private async review(task: TaskRow, p: Project, file: string, signal: AbortSignal): Promise<Outcome | null> {
    const provider = this.reviewerOf(task);
    const usage = this.c.runner.usageFor(provider).state();
    const settings = this.c.settings();
    // The reviewer's own account, under its own limits.
    const own = providerSettings(settings, provider);
    if (usage.rateLimitedUntil || usage.weeklyCapHit || (usage.window.usedPct ?? 0) >= own.windowBudgetPct || (usage.week.usedPct ?? 0) >= weekCapToday(own, new Date(), usage.week.resetsAt)) return 'budget-wait';
    // The reviewer is picked like the implementer: by the card's size, with the same effort setting, tag and pin
    // (only their effort, since the model is the other provider's), and a rung lower: checking takes less than building.
    const parts = this.cardParts(file, task);
    const original = parts?.prompt ?? task.title;
    const sized = sizeCard(parts?.own ?? task.title, parts?.notes ?? 0);
    const rt = route({
      provider,
      ladder: own.ladder,
      economyNote: settings.economyNote,
      dial: p.dial,
      // Codex takes no "max": it runs its strongest effort instead.
      pin: { model: p.model, effort: provider === 'codex' && p.effort === 'max' ? 'xhigh' : p.effort },
      tag: parts?.tag ? { ...parts.tag, ...(provider === 'codex' && parts.tag.effort === 'max' && { effort: 'xhigh' as const }) } : null,
      cx: sized.cx,
      sizeWhy: sized.why,
      stop: task.stop && AUTOPILOT_EFFORTS.includes(task.stop) ? task.stop : 'auto',
      pace: paceFor(this.c.db, provider, usage, settings, Date.now()),
      role: 'review',
      range: own.range,
    });
    return this.checkWork(task, p, file, { ...rt.choice, appendNote: '' }, signal,
      `Review the implementation of this card independently. The changes are uncommitted: inspect them with \`git diff\` and \`git status\` (new files only show in the status), and look for missed requirements, regressions and missing tests. Fix concrete issues you find; avoid unrelated refactoring. Check the entire card, exercise changed user flows with the available tools, then propose commits for all of its changes and report verification evidence.\n\nCard:\n${original}\n\nImplementer's summary:\n${task.summary ?? ''}`, true);
  }

  /** Both kinds of review require an explicit completion and keep their recovery state across waits. */
  private async checkWork(task: TaskRow, p: Project, file: string, choice: Choice, signal: AbortSignal, prompt: string, paired: boolean): Promise<Outcome | null> {
    const provider = choice.provider ?? 'claude';
    const sessionKey = paired ? 'review_session_id' : 'session_id';
    const label = paired ? `Review by ${provider}` : 'Self-check';
    let startedOver = false;
    this.checking = task.id;
    try {
    for (;;) {
      if (signal.aborted) return this.halt(p, file, task, signal);
      // Left out at the user's request, before a run or between two.
      if (this.uncheck.delete(task.id)) return this.unchecked(task.id, label);
      // The card's own check runs on what the card runs on, which the user may have changed.
      if (!paired) choice = { ...this.picked(task.id, choice), appendNote: '' };
      if (!this.budgetAvailable(provider)) return 'budget-wait';
      const current = this.get(task.id);
      const waiting = this.takeSteer(task.id);
      const nextPrompt = waiting ? `${current.pending_prompt ?? prompt}\n\n${steerPrompt(waiting)}` : (current.pending_prompt ?? prompt);
      this.update(task.id, { pending_prompt: nextPrompt });
      const { result: r, actual } = await this.c.runner.run({
        kind: 'task', projectId: p.id, taskId: task.id, choice, cwd: p.dir, prompt: nextPrompt,
        append: taskInstructions(p, choice), allowedTools: allowedToolsFor(p), disallowedTools: GIT_WRITE_TOOLS, autoPermissions: p.autoPermissions,
        jsonSchema: RESULT_SCHEMA, resumeId: current[sessionKey], env: p.env, estimate: null, features: null, signal,
        onSession: (id) => this.update(task.id, { [sessionKey]: id }),
      });
      if (provider === 'claude') this.update(task.id, { usage_pct: this.get(task.id).usage_pct + (actual.window || 0) });
      // The other provider's review is a chat of its own, not the task's.
      if (!paired && r.ctxTokens != null) this.update(task.id, { ctx_tokens: r.ctxTokens });
      if (r.killed) {
        if (!signal.aborted && this.uncheck.delete(task.id)) return this.unchecked(task.id, label);
        // Stopped to take the user's note: the check goes on with it, in the same chat.
        const note = signal.aborted ? null : this.takeSteer(task.id);
        const switched = this.repicked.delete(task.id) && !signal.aborted && !paired;
        if (!note && !switched) return this.halt(p, file, task, signal);
        const session = this.get(task.id)[sessionKey];
        // A note never replaces the check: once it is taken, the check itself is still owed.
        const say = note ? `${steerPrompt(note)}\n\nThen finish the check you were doing and return its result.` : SWITCHED;
        this.update(task.id, { pending_prompt: session ? say : `${prompt}\n\n${say}` });
        this.onStep(this.get(task.id), note ? 'taking your note' : 'continuing on what you picked');
        continue;
      }
      if (r.rateLimited) return 'rate-limited';
      if (r.unavailable) { this.unavailableError = r.error; return 'unavailable'; }
      if (!r.ok && current[sessionKey] && !startedOver && SESSION_GONE.test(r.error ?? '')) {
        startedOver = true;
        this.update(task.id, { [sessionKey]: null });
        continue;
      }
      const result = r.structured ?? tryJson(r.text);
      const problem = r.ok ? completionProblem(result) : (r.error || 'The review run failed.');
      if (problem) {
        const fresh = this.get(task.id);
        const retries = fresh.review_retries + 1;
        this.update(task.id, { review_retries: retries, attempts: fresh.attempts + 1 });
        const detail = r.denials.length ? `${problem}\nNeeded permissions that were denied: ${[...new Set(r.denials)].slice(0, 5).join(', ')}` : problem;
        if (retries >= MAX_REVIEW_ATTEMPTS) return this.block(p, file, this.get(task.id), `${label}: ${detail}`);
        this.update(task.id, { pending_prompt: `${prompt}\n\n${recoveryPrompt(detail)}` });
        this.onStep(this.get(task.id), `${label.toLowerCase()} · retrying (${retries + 1}/${MAX_REVIEW_ATTEMPTS})`);
        continue;
      }
      const plan = parsePlan(result!.commits);
      this.checking = null;
      this.step(this.get(task.id), 'verifying', p.testCommand ? 'review complete · running tests' : 'review complete', {
        reviewed: 1, pending_prompt: null,
        summary: `${result!.summary}${paired ? ` · reviewed by ${provider}` : ''}`,
        commit_plan: plan ? JSON.stringify(plan) : null,
      });
      return null;
    }
    } finally {
      if (this.checking === task.id) this.checking = null;
      // Asked for as the check was ending anyway: it must not leave out a later check of the same card.
      this.uncheck.delete(task.id);
      this.repicked.delete(task.id);
    }
  }

  /**
   * The check was left out at the user's request: the card goes on to its tests with what the implementer reported.
   * `quiet`: the task isn't running, so nothing is announced as a step.
   */
  private unchecked(taskId: number, label: string, quiet = false): null {
    const t = this.get(taskId);
    const fields: Partial<TaskRow> = { state: 'verifying', reviewed: 1, pending_prompt: null, summary: `${t.summary ?? ''} · ${label.toLowerCase()} left out by you`.replace(/^ · /, '') };
    if (this.checking === taskId) this.checking = null;
    if (quiet) this.update(taskId, fields);
    else this.step(t, 'verifying', `${label.toLowerCase()} left out at your request · running tests`, fields);
    return null;
  }

  /**
   * Leave out the check of the card's work (its own, or the other provider's review) and go on to the tests. The
   * check in progress is stopped; what it already changed stays. Returns why it couldn't, or null.
   */
  skipCheck(taskId: number): string | null {
    const task = this.get(taskId);
    if (!task || !['verifying', 'reviewing'].includes(task.state) || task.reviewed) return 'The card is not being checked right now.';
    const run = this.c.db.sql.prepare("SELECT id FROM runs WHERE task_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1").get(taskId) as { id: number } | undefined;
    if (this.checking === taskId) {
      this.uncheck.add(taskId);
      if (run) this.c.runner.stop(run.id);
    } else {
      // Waiting (paused, or for a limit) with the check still owed: it is simply not owed any more.
      this.unchecked(taskId, task.state === 'reviewing' ? 'Review' : 'Self-check', true);
    }
    return null;
  }

  /**
   * Run the rest of the card on another model or effort of its provider: the run in progress is stopped and the
   * same chat goes on with the new pick, which is saved on the task. Returns why it couldn't, or null.
   */
  repick(taskId: number, model: string, effort: string): string | null {
    const task = this.get(taskId);
    if (!task || !ACTIVE_STATES.includes(task.state)) return 'That card is not running any more.';
    if (task.state === 'committing') return 'The card is being committed; it is too late to change what it runs on.';
    if (task.state === 'reviewing') return `${PROVIDER_SHORT[this.reviewerOf(task)]} is reviewing the card on its own model. Change it once the review is done.`;
    const name = model.trim();
    if (!name || name.length > 100 || /\s/.test(name)) return 'Name a model.';
    if (!(providerEfforts(task.provider) as string[]).includes(effort)) return `${PROVIDER_SHORT[task.provider]} has no "${effort}" effort.`;
    if (task.model === name && task.effort === effort) return null;
    const picked = ` · → ${name}/${effort}, picked by you`;
    this.update(taskId, { model: name, effort, why: `${(task.why ?? '').slice(0, MAX_WHY - picked.length)}${picked}` });
    const run = this.c.db.sql.prepare("SELECT id FROM runs WHERE task_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1").get(taskId) as { id: number } | undefined;
    if (run) {
      this.repicked.add(taskId);
      this.c.runner.stop(run.id);
    }
    return null;
  }

  /** The note waiting on a task for its next run, shortened for the status; null when there is none. */
  noteOf(t: TaskRow): string | null {
    if (!t.steer) return null;
    return t.steer.length > MAX_NOTE_SHOWN ? `${t.steer.slice(0, MAX_NOTE_SHOWN - 1)}…` : t.steer;
  }

  /** Take back a note no run has taken yet. False when there was none (a run already has it). */
  unsteer(taskId: number): boolean {
    return this.takeSteer(taskId) !== null;
  }

  /**
   * The user cut the task short: a pause leaves it unfinished to continue later (the autopilot loop then parks its
   * edits on the branch), a skip sets the card aside (see skip), and a stop blocks it.
   */
  private async halt(p: Project, file: string, task: TaskRow, signal: AbortSignal): Promise<Outcome> {
    // What the user asked last may be more than what first stopped the run (Stop now after Pause): see Interrupt.
    const why = this.interrupt ?? signal.reason;
    if (why === 'pause') return 'paused';
    if (why === 'skip') return this.skip(p, file, this.get(task.id));
    if (why === 'accept') return this.accept(p, file, this.get(task.id));
    return this.block(p, file, this.get(task.id), 'Stopped by user.');
  }

  /**
   * The user takes the card as it is: whatever the AI changed so far is committed on the card's branch and the
   * card goes to Testing for review, without the checks and tests that were still to come. A card with nothing
   * to commit yet is set aside instead.
   */
  async accept(p: Project, file: string, task: TaskRow): Promise<Outcome> {
    if (!task.branch || !task.base) return this.skip(p, file, task);
    return this.finish(p, file, task, false, { accepted: true }) as Promise<Outcome>;
  }

  /**
   * accept() for a task that is not running (paused, or set aside for a limit): its branch is checked out and its
   * parked edits unpacked first, as resume() does. Returns why it couldn't, or null.
   */
  async acceptWaiting(task: TaskRow): Promise<string | null> {
    const p = this.c.db.getProject(task.project_id);
    const file = p && this.boardFile(p);
    if (!p || !file) return 'The project or its board is no longer configured.';
    if (!task.branch || !task.base || task.state === 'picked') return 'The card has no work yet to take. Skip it instead.';
    const clash = await this.resumeBlocker(task);
    if (clash) return `There are ${clash}.`;
    try {
      await g.checkout(p.dir, task.branch);
      await g.unpark(p.dir, task.base);
    } catch (e) {
      return `Could not return to branch ${task.branch}: ${oneLine((e as Error).message)}`;
    }
    await this.accept(p, file, this.get(task.id));
    return null;
  }

  /**
   * Skip the card: what the AI did so far is kept on the card's branch, the card goes to the Backlog with a note
   * and autopilot carries on with the next one. Nothing is learned from it: the card wasn't given its chance.
   */
  async skip(p: Project, file: string, task: TaskRow): Promise<Outcome> {
    // Like a block, only what is checked out on the task branch is the AI's.
    if (task.branch) {
      try {
        if ((await g.currentBranch(p.dir)) === task.branch) {
          const own = await g.ownPaths(p.dir, [file]);
          const dirty = (await g.dirtyFiles(p.dir, own)).length > 0;
          if (dirty && task.base && (await this.holdsOtherCards(p, task))) task = await this.forkOff(p, task);
          const wip = dirty ? await g.commitAll(p.dir, g.skipMessage(task.title, task.card_id), own, true) : null;
          if (task.base) await g.checkout(p.dir, task.base);
          if (!wip) await this.leaveIfIdle(p, task);
        } else await this.leaveIfIdle(p, task);
        // A branch of its own with nothing on it would only clutter the review list.
        const now = this.get(task.id);
        if (now.branch && now.base && !this.sharesBranch(p.id, now) && !(await g.aheadCount(p.dir, now.base, now.branch))) {
          if (await g.deleteBranch(p.dir, now.branch).then(() => true, () => false)) this.update(task.id, { branch: null });
        }
      } catch {
        // leave the repo as is; the card is set aside all the same
      }
    }
    const fresh = this.get(task.id);
    const note = fresh.branch ? `skipped · its work so far is kept on ${fresh.branch}` : 'skipped';
    if (this.tryMove(p, file, fresh, 'Backlog', note, null)) {
      // A board without a Backlog lane: Blocked is where a card that isn't going to run waits for the user.
      this.tryMove(p, file, fresh, 'Blocked', `⛔ ${note} (no Backlog lane on the board)`, null);
    }
    // Skipped is the user's choice, not the card's result: nothing is learned from it and nothing is announced.
    this.step(fresh, 'abandoned', 'skipped', { pending_prompt: null, steer: null });
    this.c.db.setMeta('runErrorStreak', 0);
    return 'skipped';
  }

  /** The run a task has in progress right now, if any. */
  runningRun(taskId: number): number | null {
    const run = this.c.db.sql.prepare("SELECT id FROM runs WHERE task_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1").get(taskId) as { id: number } | undefined;
    return run?.id ?? null;
  }

  /** A note the user sent that no run has taken yet, now taken. */
  private takeSteer(taskId: number): string | null {
    const note = this.get(taskId)?.steer;
    if (!note) return null;
    this.update(taskId, { steer: null });
    return note;
  }

  /**
   * A note from the user for the task that is running: it is kept on the task, the run in progress is stopped, and
   * the task's next run continues the same chat with the note. Returns why it couldn't be taken, or null.
   */
  steer(taskId: number, note: string): string | null {
    const task = this.get(taskId);
    if (!task || !ACTIVE_STATES.includes(task.state)) return 'That card is not running any more.';
    if (task.state === 'committing') return 'The card is being committed; it is too late for a note.';
    const text = note.trim();
    if (!text) return 'Write a note first.';
    this.update(taskId, { steer: task.steer ? `${task.steer}\n\n${text}` : text });
    // Only the run in progress is stopped: autopilot itself carries on, and the run is taken up again with the note.
    const run = this.c.db.sql.prepare("SELECT id FROM runs WHERE task_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1").get(taskId) as { id: number } | undefined;
    if (run) this.c.runner.stop(run.id);
    return null;
  }

  /**
   * Commit the card's work on its branch and move the card on. `repair`: a commit the repository's hooks refuse
   * comes back as 'commit-refused' (with what they said in `refusal`) for a repair run, instead of blocking the card.
   * `accepted`: the user took the work as it is (see accept), so it goes to Testing whatever was or wasn't checked.
   */
  private async finish(p: Project, file: string, task: TaskRow, testsPassed: boolean, opts: { repair?: boolean; accepted?: boolean } = {}): Promise<Outcome | 'commit-refused'> {
    this.step(task, 'committing', 'committing');
    // What the card changed on its branch, counting commits the AI made itself despite being told not to
    // (and the ones an earlier pass of this step made before a crash), not only those made here.
    let ahead = 0;
    /** What the card itself committed: all of `ahead` on a branch of its own, only its `Card:` commits on one it shares. */
    let mine = 0;
    let tip = '';
    let note = '';
    try {
      const own = await g.ownPaths(p.dir, [file]);
      // The AI moved to another branch: its edits are in this checkout, so bring them home before committing.
      if (task.branch && (await g.currentBranch(p.dir)) !== task.branch) {
        await g.checkout(p.dir, task.branch);
        note += ` · the AI had left ${task.branch}, now back on it`;
      }
      // Earlier blocked rounds left WIP commits; fold them into this round's commits.
      if (task.branch && task.base) await g.unwindWip(p.dir, task.base);
      const fallback = `${g.subjectFrom(task.title)}\n\n${task.summary ?? ''}`;
      const { undone } = await g.commitPlan(p.dir, parsePlan(task.commit_plan) ?? [], fallback, `Card: ${task.card_id}`, own);
      // Card work never changes README files: say so on the card instead of dropping the change silently.
      if (undone.length) note += ` · left out: changes to ${undone.slice(0, 3).join(', ')}${undone.length > 3 ? ` +${undone.length - 3} more` : ''} (card work never edits README files)`;
      if (task.branch && task.base) {
        ahead = await g.aheadCount(p.dir, task.base, task.branch);
        mine = this.sharesBranch(p.id, task) ? await g.cardCommitCount(p.dir, task.base, task.branch, task.card_id) : ahead;
        tip = ahead ? await g.gitOk(p.dir, ['rev-parse', '--short', task.branch]) : '';
      }
      if (ahead > 0 && p.allowPush && task.branch) {
        try {
          await g.pushBranch(p.dir, task.branch);
          note += ' · pushed';
        } catch (e) {
          note += ` · push failed: ${oneLine((e as Error).message).slice(0, 80)}`;
        }
      }
      if (task.base) await g.checkout(p.dir, task.base);
      // A branch without any work would only clutter the review list.
      if (task.branch && task.base && ahead === 0) {
        const deleted = await g.deleteBranch(p.dir, task.branch).then(() => true, () => false);
        if (deleted) this.update(task.id, { branch: null });
      } else await this.leaveIfIdle(p, task);
    } catch (e) {
      if (e instanceof g.CommitRefused) {
        if (opts.repair) {
          this.refusal = e.output;
          return 'commit-refused';
        }
        return this.block(p, file, task, `The repository refused the commit (a commit hook said no): ${oneLine(e.output)}`);
      }
      return this.block(p, file, task, `Git error while committing: ${oneLine((e as Error).message)}`);
    }
    if (opts.accepted) {
      note += ' · taken as it is at your request, before its checks and tests were done';
      this.update(task.id, { summary: task.summary ?? 'Taken as it is, before the AI reported what it did', steer: null });
    }
    const fresh = this.get(task.id);
    // Nothing changed on the branch: tests passing says nothing, so it is for the user to look at, not done.
    const to = p.autoDone && testsPassed && mine > 0 && !opts.accepted ? 'Done' : 'Testing';
    const change = mine > 0 ? `${task.branch}@${tip}${mine > 1 ? ` (${mine} commits)` : ''}` : 'no file changes';
    const tests = !p.testCommand ? '' : testsPassed ? ' · tests pass' : '';
    // The work is committed and recorded either way: a board without the lane, or a card the user removed, only costs the move.
    const moved = this.tryMove(p, file, fresh, to, `${fresh.summary ?? 'done'} · ${this.usageLabel(fresh)} · ${change}${tests}${note}`, fresh.provider !== 'claude' || fresh.workflow === 'both' ? null : fresh.usage_pct);
    this.step(fresh, to === 'Done' ? 'done' : 'testing', to, { pending_prompt: null });
    // Taken early is the user's call, not how the card went: nothing is learned from it.
    if (!opts.accepted) this.learn(() => this.c.calibrator.settle(fresh.id));
    this.c.db.setMeta('runErrorStreak', 0);
    if (moved) {
      this.c.notifier.send('errors', `Finished but couldn't move the card: ${task.title}`, `${p.name} · ${moved}. ${mine > 0 ? `The work is on ${task.branch}.` : 'There were no file changes.'}`, {
        project: p.name,
        path: `/projects/${p.id}`,
        lines: [moved, mine > 0 ? `The work is on ${task.branch}.` : 'There were no file changes.'],
      });
      return 'finished';
    }
    this.c.notifier.send(to === 'Done' ? 'done' : 'testing', `Ready in ${to}: ${task.title}`, `${p.name} · ${fresh.summary ?? ''} · ${this.usageLabel(fresh)}`, {
      project: p.name,
      path: `/projects/${p.id}`,
      lines: [
        fresh.summary,
        mine > 0 ? `${mine === 1 ? '1 commit' : `${mine} commits`} on ${task.branch}${p.testCommand && testsPassed ? ' · tests pass' : ''}` : 'No file changes',
        `Used ${this.usageLabel(fresh)}`,
      ],
    });
    return 'finished';
  }

  private usageLabel(task: TaskRow): string {
    if (task.provider === 'claude' && task.workflow !== 'both') return `${fmtPct(task.usage_pct)} (est ${fmtRange(parseEst(task))})`;
    const other = task.provider === 'claude' ? this.reviewerOf(task) : task.provider;
    const label = PROVIDER_SHORT[other];
    const rows = this.c.db.sql.prepare('SELECT tokens FROM runs WHERE task_id = ? AND provider = ? AND tokens IS NOT NULL').all(task.id, other) as { tokens: string }[];
    const count = rows.reduce((n, r) => { const t = JSON.parse(r.tokens); return n + t.input + t.output + t.cacheRead + t.cacheWrite; }, 0);
    return `${task.workflow === 'both' ? `Claude ~${fmtPct(task.usage_pct)} · ` : ''}${label} ${count.toLocaleString()} tokens`;
  }

  /** Other cards have commits of their own on the task's branch. */
  private async holdsOtherCards(p: Project, task: TaskRow): Promise<boolean> {
    const rows = this.c.db.sql.prepare('SELECT DISTINCT card_id FROM tasks WHERE project_id = ? AND branch = ? AND card_id != ?').all(p.id, task.branch, task.card_id) as { card_id: string }[];
    for (const r of rows) if (await g.cardCommitCount(p.dir, task.base!, task.branch!, r.card_id)) return true;
    return false;
  }

  /** Move the card's work on a shared branch to a branch of its own, started where the shared one stands now. */
  private async forkOff(p: Project, task: TaskRow): Promise<TaskRow> {
    const name = await g.freeBranch(p.dir, g.branchSlug(parseTag(chatTag(task.title).text, this.ladderOf(task.provider)).text), this.branchNames(p.id));
    await g.forkBranch(p.dir, name);
    this.c.db.sql.prepare('UPDATE tasks SET branch = ?, updated_at = ? WHERE project_id = ? AND card_id = ? AND branch = ?').run(name, Date.now(), p.id, task.card_id, task.branch);
    return this.get(task.id);
  }

  /** Move to Blocked with the reason on the card. WIP is committed to the task branch so the tree stays clean. */
  async block(p: Project, file: string, task: TaskRow, reason: string, touchGit = true): Promise<Outcome> {
    // Run errors in a row are counted (see systemicFailure); any other way a card ends starts the count again.
    const runError = reason.startsWith(RUN_FAILED);
    this.c.db.setMeta('runErrorStreak', runError ? this.c.db.getMeta<number>('runErrorStreak', 0) + 1 : 0);
    if (runError) this.c.db.setMeta('runErrorLast', reason.slice(RUN_FAILED.length).trim());
    if (touchGit && task.branch) {
      try {
        // Only what is checked out on the task branch is the AI's. A parked task is already home, and the user's
        // own edits in the checkout then are not ours to commit.
        if ((await g.currentBranch(p.dir)) === task.branch) {
          const own = await g.ownPaths(p.dir, [file]);
          const dirty = (await g.dirtyFiles(p.dir, own)).length > 0;
          // Unfinished work never goes onto a branch that finished cards are waiting on: it would hold them up in review.
          if (dirty && task.base && (await this.holdsOtherCards(p, task))) task = await this.forkOff(p, task);
          const wip = dirty ? await g.commitAll(p.dir, g.wipMessage(task.title, reason, task.card_id), own, true) : null;
          if (task.base) await g.checkout(p.dir, task.base);
          if (!wip) await this.leaveIfIdle(p, task);
        } else await this.leaveIfIdle(p, task);
      } catch {
        // leave the repo as is; the reason below still reaches the user
      }
    }
    const fresh = this.get(task.id);
    try {
      const mixed = fresh.provider !== 'claude' || fresh.workflow === 'both';
      this.move(p, file, fresh, 'Blocked', `⛔ ${reason}${mixed ? ` · ${this.usageLabel(fresh)}` : fresh.usage_pct ? ` · ${fmtPct(fresh.usage_pct)}` : ''}`, mixed ? null : fresh.usage_pct || null);
    } catch (e) {
      reason += ` (could not move card: ${(e as Error).message})`;
    }
    this.step(fresh, 'blocked', 'blocked', { blocked_reason: reason, pending_prompt: null });
    this.learn(() => this.c.calibrator.settle(fresh.id));
    this.c.notifier.send('blocked', `Blocked: ${task.title}`, `${p.name} · ${reason}`, {
      project: p.name,
      path: `/projects/${p.id}`,
      lines: [reason, 'Answer it on the card in Clauto and it goes back to This week.'],
    });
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
