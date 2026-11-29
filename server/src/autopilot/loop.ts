import { AUTOPILOT_EFFORTS, AUTOPILOT_PROVIDERS, PROVIDER_NAMES, PROVIDER_SHORT, type AutopilotEffort, type AutopilotProvider, type AutopilotStatus, type CardView, type Choice, type QueueItem, type QueueProject, type QueueView, type Effort, type Estimate, type Project, type Provider, type ProviderMode, type TaskPhase, type WaitingTask } from '../../../shared/types.ts';
import type { Ctx, Interrupt, Launch, Outcome, TaskRow } from './task.ts';
import { ACTIVE_STATES, TaskRunner, taskPrompt, taskProvider, fmtPct } from './task.ts';
import { added, isProvider, metaKey, modelProvider, notAdded, providerSettings, otherProvider, tagProvider } from '../providers.ts';
import { IdeaKeeper, IDEA_LANE } from './ideas.ts';
import { goalText, pushesGoal, scheduleFor, windowEndsAt } from '../../../shared/windowPlan.ts';
import { inActiveHours, nextActiveStart, nextMidnight } from './hours.ts';
import { nextPlanDay, planDayName, weekCapToday } from '../../../shared/limits.ts';
import { features } from '../usage/estimator.ts';
import { route, type RouteOut } from '../usage/route.ts';
import { sizeCard } from '../usage/sizing.ts';
import { relCost } from '../usage/lean.ts';
import { paceFor, taskMultiplier, windowNeed } from '../usage/budget.ts';
import { resolveBoardFile, isDir } from '../paths.ts';
import { dataDir } from '../db.ts';
import { WINDOW_MS } from '../usage/limits.ts';
import { fetchClaudeUsage } from '../claude/usage-api.ts';
import { existsSync, statSync } from 'node:fs';
import { isRepo, hasIdentity, NO_IDENTITY, dirtyFiles, ownPaths, currentBranch } from './git.ts';
import { missingLanes } from '../kanban/parser.ts';

const IDLE_POLL_MS = 60_000;
/** A task or card that fails this many times within FAILURE_WINDOW_MS is blocked with the error instead of retried forever. */
const MAX_FAILURES = 3;
const FAILURE_WINDOW_MS = 30 * 60_000;
/** When an unexpected error isn't tied to a card, the wait before trying again grows with each one in a row. */
const ERROR_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];
/** Outcomes that leave a task waiting for something outside the card; its edits are put on the branch meanwhile. */
const WAITING: Partial<Record<Outcome, string>> = {
  paused: 'paused by the user',
  'rate-limited': 'waiting for the usage limit to reset',
  unavailable: 'waiting for the provider to come back',
  'budget-wait': 'waiting for room in the usage budget',
};
/** Long waits are re-checked against the clock this often: timers stall while the computer sleeps, reset times don't. */
const CLOCK_CHECK_MS = 60_000;
/** After an outage the first check comes this soon, then the wait doubles up to the probe interval. */
const OUTAGE_FIRST_CHECK_MS = 60_000;
/** A project held back by a prompt the user is running is looked at again this soon. */
const PROMPT_RECHECK_MS = 5000;
/** The most cards of one project's This week the queue lists by name; `total` counts them all. */
const MAX_QUEUE_ITEMS = 30;
/** The queue view is worked out at most this often (it is asked for on every board change). */
const QUEUE_MEMO_MS = 2000;
/** Without Claude's usage report, limits older than this are checked with a prompt before work starts. */
const USAGE_FRESH_MS = 5 * 60_000;
/** How long something asked of a waiting card waits for a pass that is looking around to end, before saying to try again. */
const SETTLE_MS = 8000;
const COMMITTING = 'The card is being committed: it will be in Testing in a moment.';
const NOTHING = 'No card is running or waiting to continue.';
/** Asked twice of a running card, the stronger ask stands. */
const RANK: Record<Interrupt, number> = { pause: 1, accept: 2, skip: 3, stop: 4 };

/**
 * Why autopilot may not start something now, and until when. 'fit': the card needs more than is left of the
 * window budget (a smaller card may still fit); 'cap': the weekly cap; 'day': today's share of it; 'down':
 * the provider is unavailable; 'limit': a usage limit was hit; 'budget': the window budget is used up; 'off':
 * the provider isn't added in Settings; 'plan': a window started now would run past a goal of the window schedule.
 */
export interface Gate {
  reason: string;
  until: number;
  kind: 'fit' | 'cap' | 'day' | 'down' | 'limit' | 'budget' | 'off' | 'plan';
  /** Lifts only when the user changes the settings; `until` is just when to look again. */
  manual?: boolean;
}

/** A card ready to start: its prompt, what it runs on and why, what it is expected to cost and whether that fits the budgets. */
export interface Plan {
  route: RouteOut;
  choice: Choice;
  est: Estimate;
  size: { cx: number; why: string };
  /** What the whole task may need of the window (% for the provider that implements it), and of the other provider's when it reviews. */
  need: number;
  secondNeed: number;
}

/** What a card runs on, its plan there, and what holds it back if it may not start now. */
export interface Decision {
  provider: Provider;
  plan: Plan;
  gate: Gate | null;
}

/** How each kind of wait reads when Auto passes over an account for it. */
const HELD: Record<Gate['kind'], string> = {
  fit: 'has too little window budget left for it',
  cap: 'is at its weekly cap',
  day: "has used today's share of its weekly cap",
  down: 'is unavailable',
  limit: 'hit its usage limit',
  budget: 'has used its window budget',
  off: "isn't added",
  plan: 'is keeping to its window schedule',
};
/** Accounts whose room left differs by less than this are about even, and Auto takes the default provider. */
const EVEN_ROOM = 0.1;

/** Claude could not be reached; kept in meta so a restart keeps waiting instead of failing cards. */
interface ProviderDown {
  since: number;
  error: string;
  checks: number;
  nextCheckAt: number;
}

/**
 * Single worker that takes the top card of *This week* (projects in priority
 * order) whenever the usage budget allows, one task at a time.
 */
export class Autopilot {
  readonly tasks: TaskRunner;
  readonly ideas: IdeaKeeper;
  status: AutopilotStatus;
  private c: Ctx;
  private timer: NodeJS.Timeout | null = null;
  private wakeAt = 0;
  /** A task, idea run or usage check is in progress. */
  private busy = false;
  /** One pass of tick() is running (it spans several awaits), so a second one must never start beside it. */
  private ticking = false;
  /** The soonest wake() requested while a pass was running; the pass ends by scheduling it. */
  private rewake: number | null = null;
  /** Recent failures per card (or 'run' when not tied to one), to tell a hiccup from something that will never work. */
  private failures = new Map<string, number[]>();
  private pauseAfter = false;
  /** Paused by the user: kept in meta so a restart stays paused, with any unfinished task held for later. */
  private paused: boolean;
  private abort: AbortController | null = null;
  private checking = false;
  /** Waiting on a known reset time, so the return is announced once. */
  private awaitingReset = new Set<Provider>();
  /** Project problems already notified about, so each is announced once. */
  private warned = new Set<string>();
  /** Projects whose finished work is being merged and pushed; autopilot leaves them alone meanwhile. */
  private held = new Set<number>();
  /** The server restarts once the current task is done, so no new one starts. */
  private draining = false;
  /** Projects whose Icebox was already topped up (or tried) for the card about to start. */
  private ideasTried = new Set<number>();
  /**
   * The card that fit the window budget right before its project's Icebox ideas ran. The ideas run's own usage
   * mustn't then push it out of a fresh window, so it keeps that clearance (only for "doesn't fit"; never past a limit).
   */
  private cleared = new Map<number, string>();
  /** What the last pass found wrong with each project's repo (null when nothing), so the queue can say it without running git. */
  private problems = new Map<number, string>();
  /** A stop was asked while only the usage check ran: it takes effect when that check ends. */
  private stopping = false;
  /** Something the user asked of a waiting card is being done: no pass starts beside it. `actingOn` is that card's task. */
  private acting = false;
  /** The run going on is a card you started yourself (runCard, continueCard), not one autopilot picked. */
  private manual = false;
  private actingOn = 0;
  /** What each waiting task waits for, as the last pass found it. */
  private asideWhy = new Map<number, string>();
  private queueMemo: { at: number; key: string; view: QueueView } | null = null;
  onChange: (s: AutopilotStatus) => void = () => {};

  constructor(ctx: Ctx) {
    this.c = ctx;
    this.tasks = new TaskRunner(ctx);
    this.ideas = new IdeaKeeper(ctx, this.tasks);
    // Simple mode never starts autopilot, whatever it was doing when the server stopped.
    const enabled = ctx.db.getMeta<boolean>('autopilotEnabled', false) && !ctx.settings().simpleMode;
    this.paused = !enabled && ctx.db.getMeta<boolean>('autopilotPaused', false);
    const mode = enabled ? 'idle' : this.paused ? 'paused' : 'off';
    const saved = ctx.db.getMeta<AutopilotEffort>('autopilotEffort', 'auto');
    const effort = AUTOPILOT_EFFORTS.includes(saved) ? saved : 'auto';
    const chosen = ctx.db.getMeta<AutopilotProvider>('autopilotProvider', 'project');
    // A provider since taken away (or never added) runs nothing: each project's own choice applies instead.
    const provider = AUTOPILOT_PROVIDERS.includes(chosen) && !(isProvider(chosen) && !added(ctx.settings(), chosen)) ? chosen : 'project';
    this.status = { enabled, mode, reason: enabled ? 'starting' : this.paused ? 'paused' : 'stopped', nextWakeAt: null, current: null, waiting: [], effort, provider };
    this.tasks.onStep = (t, step) => {
      // A step of a waiting card the user skipped or stopped is not what autopilot is on: the status is refreshed after it.
      if (this.acting && t.id === this.actingOn) return;
      this.set({
        mode: this.status.enabled || this.manual ? 'working' : this.paused ? 'paused' : 'pausing',
        reason: step,
        current: { taskId: t.id, projectId: t.project_id, title: t.title, step, startedAt: this.status.current?.startedAt ?? Date.now(), ...this.pickOf(t), ...(this.manual && { manual: true as const }) },
      });
    };
  }

  /** Called once at boot: continue where we stopped (an unfinished task is resumed first). */
  boot() {
    if (this.status.enabled) this.wake(1500);
    else {
      this.rest();
      // A task a crash left on its branch steps aside, so the checkout is the user's again while autopilot is off.
      if (this.tasks.pending()) this.wake(1500);
    }
  }

  /** Start, or resume after a pause: an unfinished task continues first. */
  start() {
    // Simple mode has no autopilot to start (POST /api/autopilot says so).
    if (this.c.settings().simpleMode) return;
    this.pauseAfter = false;
    this.stopping = false;
    this.setPaused(false);
    // Starting again is a good moment to see whether a provider that was down is back.
    for (const provider of this.c.settings().providers) {
      const down = this.down(provider);
      if (down) this.c.db.setMeta(metaKey('providerDown', provider), { ...down, nextCheckAt: Date.now() });
    }
    this.c.db.setMeta('autopilotEnabled', true);
    this.set({ enabled: true, mode: this.busy ? 'working' : 'idle', reason: this.busy ? this.status.reason : 'starting' });
    // A paused run that is still winding down wakes autopilot itself when it ends.
    if (!this.busy) this.wake();
  }

  /** Stop what is running right away without failing it: the task stays unfinished and continues on start. */
  pause() {
    this.pauseAfter = false;
    this.stopping = false;
    this.setPaused(true);
    this.c.db.setMeta('autopilotEnabled', false);
    this.clearTimer();
    this.set({ enabled: false, mode: 'paused', reason: 'paused', nextWakeAt: null });
    if (this.busy) this.interrupt('pause');
    else this.rest();
  }

  /**
   * End the run in progress for `why`. A run ends once, for one reason, so of two things asked of the same card
   * (Pause now, then Stop now) the stronger stands instead of the first: see TaskRunner.halt.
   */
  private interrupt(why: Interrupt) {
    if (!this.abort) return;
    const now = this.tasks.interrupt;
    if (!now || RANK[why] > RANK[now]) this.tasks.interrupt = why;
    this.abort.abort(why);
  }

  /** Stop after the current task finishes. */
  pauseAfterTask() {
    this.c.db.setMeta('autopilotEnabled', false);
    if (this.busy) {
      this.pauseAfter = true;
      this.set({ enabled: false, mode: 'pausing', reason: 'will stop after the current task' });
    } else {
      this.set({ enabled: false });
      this.clearTimer();
      this.rest();
    }
  }

  /** Kill the running (or paused) task now; the card goes to Blocked. */
  async stopNow() {
    this.pauseAfter = false;
    this.setPaused(false);
    this.c.db.setMeta('autopilotEnabled', false);
    this.clearTimer();
    if (this.busy) {
      this.set({ enabled: false, mode: 'pausing', reason: 'stopping the current task', nextWakeAt: null });
      // Only a usage check runs (nothing to abort): the stop is finished when it ends.
      if (this.abort) this.interrupt('stop');
      else this.stopping = true;
      return;
    }
    this.set({ enabled: false });
    await this.stopTasks();
  }

  /** Nothing is running: every unfinished task stops, including any set aside for a provider's limits. */
  private async stopTasks() {
    for (const task of this.tasks.waiting()) {
      const p = this.c.db.getProject(task.project_id);
      const file = p && this.boardFile(p);
      if (p && file) await this.tasks.block(p, file, task, 'Stopped by user.');
    }
    this.rest();
  }

  /**
   * Set the card autopilot is working on aside (see TaskRunner.skip) and carry on with the next one.
   * False when no card is running: see skip() for a card that waits, and for the Icebox ideas.
   */
  skipCurrent(): boolean {
    if (!this.busy || !this.abort || !this.status.current?.taskId) return false;
    if (this.tasks.get(this.status.current.taskId)?.state === 'committing') return false;
    this.interrupt('skip');
    return true;
  }

  /** The card that is running, if one is. */
  private runningId(): number {
    return (this.busy && this.abort && this.status.current?.taskId) || 0;
  }

  /** The unfinished card that isn't running which `taskId` names; without one, the card shown as paused. */
  private waitingTask(taskId?: number): TaskRow | undefined {
    const running = this.runningId();
    const list = this.tasks.waiting().filter((t) => t.id !== running);
    return taskId ? list.find((t) => t.id === taskId) : this.busy ? undefined : list[0];
  }

  /** A pass that is only looking around (reading usage, checking a repo) is let finish first: it may be about to start the very card. */
  private async settled(): Promise<boolean> {
    const until = Date.now() + SETTLE_MS;
    while ((this.ticking || this.busy) && !this.abort && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    return !((this.ticking || this.busy) && !this.abort);
  }

  /**
   * Do something to a card that waits, outside a pass: no pass starts beside it, its steps don't pose as what
   * autopilot is working on, and afterwards autopilot looks at the board again (or says what is left).
   */
  private async meddle<T>(taskId: number, fn: () => Promise<T>): Promise<T> {
    this.acting = true;
    this.actingOn = taskId;
    try {
      return await fn();
    } finally {
      this.acting = false;
      this.actingOn = 0;
      this.queueMemo = null;
      if (this.busy) this.set({});
      else if (this.status.enabled) this.wake(200);
      else this.rest();
    }
  }

  private where(task: TaskRow): { p: Project; file: string } | null {
    const p = this.c.db.getProject(task.project_id);
    const file = p && this.boardFile(p);
    return p && file ? { p, file } : null;
  }

  /**
   * Set a card aside (see TaskRunner.skip): the one that is running, or the one `taskId` names that waits to
   * continue (paused, or set aside for a limit). While the Icebox ideas run, it is them that are skipped and the
   * card goes ahead. Returns what was skipped, or why nothing was.
   */
  async skip(taskId?: number): Promise<{ skipped: 'card' | 'ideas' } | { error: string }> {
    if (!(await this.settled())) return { error: 'Autopilot is reading the usage limits. Try again in a moment.' };
    const cur = this.busy && this.abort ? this.status.current : null;
    if (cur && (!taskId || taskId === cur.taskId)) {
      if (!cur.taskId) {
        if (cur.phase !== 'ideas') return { error: 'The card is only just starting. Try again in a moment.' };
        this.interrupt('skip');
        return { skipped: 'ideas' };
      }
      if (this.tasks.get(cur.taskId)?.state === 'committing') return { error: COMMITTING };
      this.interrupt('skip');
      return { skipped: 'card' };
    }
    const task = this.waitingTask(taskId);
    const at = task && this.where(task);
    if (!task || !at) return { error: NOTHING };
    return this.meddle(task.id, async () => {
      await this.tasks.skip(at.p, at.file, this.tasks.get(task.id));
      return { skipped: 'card' as const };
    });
  }

  /** Stop one card that waits to continue: it goes to Blocked, and nothing else is touched. Returns why it couldn't, or null. */
  async stopWaiting(taskId: number): Promise<string | null> {
    if (!(await this.settled())) return 'Autopilot is reading the usage limits. Try again in a moment.';
    if (taskId === this.runningId()) return 'That card is running. Use Stop now to stop it.';
    const task = this.waitingTask(taskId);
    const at = task && this.where(task);
    if (!task || !at) return 'That card is no longer waiting.';
    return this.meddle(task.id, async () => {
      await this.tasks.block(at.p, at.file, this.tasks.get(task.id), 'Stopped by user.');
      return null;
    });
  }

  /**
   * Take a card as it is (see TaskRunner.accept): what the AI changed so far is committed and the card goes to
   * Testing, without the checks and tests still to come. The running card, or one that waits. Returns why it couldn't, or null.
   */
  async accept(taskId?: number): Promise<string | null> {
    if (!(await this.settled())) return 'Autopilot is reading the usage limits. Try again in a moment.';
    const running = this.runningId();
    if (running && (!taskId || taskId === running)) {
      const t = this.tasks.get(running);
      if (t.state === 'committing') return COMMITTING;
      if (t.state === 'picked' || !t.branch) return 'The card has not started working yet. Skip it instead.';
      this.interrupt('accept');
      return null;
    }
    const task = this.waitingTask(taskId);
    if (!task) return this.busy && !taskId ? 'The card is only just starting. Try again in a moment.' : NOTHING;
    // Its branch has to be checked out for that, which nothing else may be using.
    if (this.busy && this.status.current?.projectId === task.project_id) return 'Autopilot is working on another card in this project. Take this one once that is done.';
    if (this.held.has(task.project_id)) return 'A merge or a follow-up is running in this project. Take the card once that is done.';
    if (this.promptRunning(task.project_id)) return 'A prompt is running in this project. Take the card once that is done.';
    return this.meddle(task.id, () => this.tasks.acceptWaiting(this.tasks.get(task.id)));
  }

  /** The card something is asked of: the one `taskId` names, else the running one, else the one shown as paused. */
  private target(taskId?: number): number {
    return taskId ?? (this.runningId() || this.waitingTask()?.id || 0);
  }

  /** A note for the card that is running (see TaskRunner.steer). Returns why it couldn't be taken, or null. */
  steer(note: string): string | null {
    const id = this.busy ? this.status.current?.taskId : 0;
    if (!id) return 'No card is running right now.';
    return this.tasks.steer(id, note);
  }

  /**
   * A note for a card: the running one (its run is interrupted and the same chat goes on with it), or one that
   * waits, which takes it when it continues. `queued`: no run was interrupted, the note waits for the next one.
   */
  note(text: string, taskId?: number): { queued: boolean } | { error: string } {
    const id = this.target(taskId);
    if (!id) return { error: NOTHING };
    const queued = this.tasks.runningRun(id) === null;
    const refused = this.tasks.steer(id, text);
    if (refused) return { error: refused };
    this.refresh();
    return { queued };
  }

  /** Take back a note no run has taken yet. */
  unnote(taskId?: number): string | null {
    const id = this.target(taskId);
    if (!id || !this.tasks.unsteer(id)) return 'There is no note waiting: the card already has it.';
    this.refresh();
    return null;
  }

  /** Leave out the check of a card's work (see TaskRunner.skipCheck). */
  skipCheck(taskId?: number): string | null {
    const id = this.target(taskId);
    if (!id) return NOTHING;
    const refused = this.tasks.skipCheck(id);
    if (!refused) this.refresh();
    return refused;
  }

  /** Run the rest of a card on another model or effort (see TaskRunner.repick). */
  repick(model: string, effort: string, taskId?: number): string | null {
    const id = this.target(taskId);
    if (!id) return NOTHING;
    const refused = this.tasks.repick(id, model, effort);
    if (!refused) this.refresh();
    return refused;
  }

  /** The status again, after something on a task changed that it shows (a note, a pick). */
  private refresh() {
    const cur = this.status.current;
    const t = cur?.taskId ? this.tasks.get(cur.taskId) : undefined;
    this.set(cur && t ? { current: { ...cur, ...this.pickOf(t) } } : {});
  }

  private setPaused(paused: boolean) {
    this.paused = paused;
    this.c.db.setMeta('autopilotPaused', paused);
  }

  /** Autopilot is off or paused: say so, and show the task waiting to continue. */
  private rest() {
    this.pauseAfter = false;
    const task = this.tasks.pending();
    if (this.paused) {
      this.set({
        mode: 'paused',
        reason: task ? 'paused · the task continues on resume' : 'paused',
        nextWakeAt: null,
        current: task ? { taskId: task.id, projectId: task.project_id, title: task.title, step: 'paused', startedAt: task.created_at, ...this.pickOf(task) } : null,
      });
    } else {
      const simple = this.c.settings().simpleMode;
      this.set({ mode: 'off', reason: task ? (simple ? 'a card waits to continue' : 'an interrupted task will resume when autopilot starts') : simple ? 'simple mode' : 'stopped', nextWakeAt: null, current: null });
    }
  }

  /** Applies from the next card on; a running task keeps the model it started with. */
  setEffort(effort: AutopilotEffort) {
    this.c.db.setMeta('autopilotEffort', effort);
    this.set({ effort });
  }

  /** Which account cards run on, from the next card on; a running task stays on its own. */
  setProvider(provider: AutopilotProvider) {
    this.c.db.setMeta('autopilotProvider', provider);
    this.set({ provider });
    // The account that held every project back may not be the one in use any more.
    if (this.status.enabled && !this.busy) this.wake(200);
  }

  /**
   * Take this card (the top of its project's This week) before the other projects' cards. Limits, hours and
   * budgets still apply; the request stands until that card is started or leaves This week.
   */
  runNext(projectId: number, cardId: string) {
    this.c.db.setMeta('autopilotNext', { projectId, cardId });
    this.queueMemo = null;
    if (this.status.enabled && !this.busy) this.wake(200);
  }

  /**
   * Why a card of `p` can't be run by hand right now, or null. Checked before the card is moved, so a card that
   * can't run stays where it is.
   */
  async cardRunBlocker(p: Project, file: string): Promise<string | null> {
    if (!(await this.settled()) || this.busy || this.acting) {
      const cur = this.status.current;
      return cur?.title ? `"${cur.title}" is running. Wait for it to finish, or stop it.` : 'Clauto is busy for a moment. Try again shortly.';
    }
    if (this.held.has(p.id)) return `A merge or a follow-up is running in ${p.name}. Run the card once that is done.`;
    if (this.promptRunning(p.id)) return `A prompt is running in ${p.name}. Run the card once it is done.`;
    if (!isDir(p.dir)) return `${p.name}'s project folder is missing.`;
    const problem = await this.preflight(p, file);
    if (problem) return `${p.name} can't run cards right now: ${problem}.`;
    return null;
  }

  /**
   * Run one card now because you asked to, with your own prompt in place of the card's text and the model you
   * chose: the same pipeline as autopilot's (a branch of its own, the tests, a commit as you, then Testing), outside
   * its passes, budgets and active hours. Works in simple mode and with autopilot off or on. Returns why it
   * couldn't start, or null once it has; the run goes on in the background.
   */
  runCard(p: Project, file: string, card: CardView & { id: string }, prompt: string, choice: Choice): string | null {
    if (this.busy || this.ticking || this.acting) return 'Clauto is busy for a moment. Try again shortly.';
    const prev = this.tasks.latestForCard(p.id, card.id);
    if (prev && ACTIVE_STATES.includes(prev.state)) return 'This card is already running or waits to continue. Continue it instead.';
    const provider = choice.provider ?? 'claude';
    const size = sizeCard(prompt);
    const est = this.c.estimator.estimate(features(prompt, choice, 'task', p.id), choice.model, provider);
    // What you picked is what it runs on: a retry may not climb past it, and outcomes don't teach autopilot's picks.
    const launch: Launch = {
      choice, est, size: size.cx, src: 'pin', stop: this.status.effort, cap: relCost(choice), why: `${choice.model}/${choice.effort} · run by you`,
      workflow: provider, prompt,
    };
    this.startManual(p.id, card.title, provider, () => this.tasks.start(p, file, card, launch, this.abort!.signal));
    return null;
  }

  /** Continue a card you ran that stopped partway (paused, a limit, an outage). Returns why it couldn't, or null. */
  async continueCard(taskId: number): Promise<string | null> {
    if (!(await this.settled()) || this.busy || this.ticking || this.acting) return 'Clauto is busy for a moment. Try again shortly.';
    const task = this.tasks.waiting().find((t) => t.id === taskId);
    if (!task) return NOTHING;
    if (this.held.has(task.project_id)) return 'A merge or a follow-up is running in this project. Continue the card once that is done.';
    if (this.promptRunning(task.project_id)) return 'A prompt is running in this project. Continue the card once it is done.';
    const clash = await this.tasks.resumeBlocker(task);
    if (clash) return clash;
    if (this.busy || this.ticking || this.acting) return 'Clauto is busy for a moment. Try again shortly.';
    this.startManual(task.project_id, task.title, taskProvider(task, this.c.settings().providers), () => this.tasks.resume(this.tasks.get(task.id), this.abort!.signal), task);
    return null;
  }

  private startManual(projectId: number, title: string, provider: Provider, fn: () => Promise<Outcome>, resumed?: TaskRow) {
    // A pause you asked for earlier is over once you start a card yourself.
    if (this.paused && !this.status.enabled) this.setPaused(false);
    this.manual = true;
    this.set({ mode: 'working', reason: 'starting', current: { taskId: resumed?.id ?? 0, projectId, title, step: 'starting', startedAt: Date.now(), provider, phase: 'starting', manual: true } });
    void this.runExclusive(fn, resumed, provider).finally(() => {
      this.manual = false;
    });
  }

  /** How a project's cards run: its own provider setting, unless autopilot's provider setting overrides it for every project. */
  modeOf(p: Project): ProviderMode {
    return this.status.provider === 'project' ? p.provider ?? 'claude' : this.status.provider;
  }

  /** The accounts a project's cards may need: a pair's two, the ones Auto may choose from, or the one it runs on. */
  private accountsOf(p: Project, mode: ProviderMode): Provider[] {
    if (mode === 'both') return [p.leadProvider, otherProvider(p.leadProvider, this.c.settings().providers)];
    return mode === 'auto' ? this.autoAccounts() : [mode];
  }

  /**
   * The accounts Auto may use: the providers you added, less any that aren't set up (not installed, not logged
   * in, or no API key for API billing), unless that would leave none.
   */
  private autoAccounts(): Provider[] {
    const providers = this.c.settings().providers;
    const ready = providers.filter((p) => {
      const source = this.c.runner.usageFor(p).state().source;
      return !(this.c.runner.providerErrors[p] && (source === 'none' || source === 'api'));
    });
    return ready.length ? ready : providers;
  }

  hold(projectId: number) {
    this.held.add(projectId);
  }

  release(projectId: number) {
    this.held.delete(projectId);
    if (this.status.enabled) this.wake(500);
  }

  /** Is autopilot working in (or about to resume a task in) this project? */
  busyIn(projectId: number): boolean {
    return (this.busy && this.status.current?.projectId === projectId) || this.tasks.waiting().some((t) => t.project_id === projectId);
  }

  drain(on = true) {
    this.draining = on;
    if (!on) this.wake();
  }

  /** A task is running. */
  get working(): boolean {
    return this.busy;
  }

  /** A pass may still be checking a project before it starts a run. Wait for it before restarting. */
  get idle(): boolean {
    // Nor while something asked of a waiting card (taking it as it is commits and may push) is being done.
    return !this.busy && !this.ticking && !this.acting;
  }

  /** Look at the board again in `delay` ms. During a pass it is remembered and applied when the pass ends, never run beside it. */
  wake(delay = 0) {
    if (this.ticking) this.rewake = Math.min(this.rewake ?? Infinity, delay);
    else this.schedule(delay);
  }

  private schedule(delay: number) {
    this.clearTimer();
    this.wakeAt = Date.now() + delay;
    this.arm();
  }

  private arm() {
    const left = Math.max(0, this.wakeAt - Date.now());
    this.timer = setTimeout(() => (Date.now() >= this.wakeAt ? void this.tick() : this.arm()), Math.min(left, CLOCK_CHECK_MS));
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private set(patch: Partial<AutopilotStatus>) {
    const next = { ...this.status, ...patch };
    this.status = { ...next, waiting: this.waitingList(next.current?.taskId ?? 0, next.enabled) };
    this.onChange(this.status);
  }

  /** The unfinished cards besides the one the status shows as current, with what each waits for. */
  private waitingList(shown: number, enabled: boolean): WaitingTask[] {
    try {
      const fallback = this.paused ? 'paused' : enabled ? 'waiting to continue' : 'autopilot is off';
      return this.tasks.unfinished().filter((t) => t.id !== shown).map((t) => {
        const note = this.tasks.noteOf(t);
        return {
          taskId: t.id,
          projectId: t.project_id,
          title: t.title,
          why: (enabled && this.asideWhy.get(t.id)) || fallback,
          ...(t.model && t.effort && { pick: `${t.model}/${t.effort}` }),
          provider: taskProvider(t, this.c.settings().providers),
          checkOwed: ['verifying', 'reviewing'].includes(t.state) && !t.reviewed,
          ...(note && { note }),
        };
      });
    } catch {
      return [];
    }
  }

  private sleepUntil(t: number, reason: string) {
    // Paused or stopped while this pass was working: that status stays.
    if (!this.status.enabled) return this.rest();
    const at = Math.max(Date.now() + 5000, t);
    this.set({ mode: 'waiting', reason, nextWakeAt: at, current: null });
    this.schedule(at - Date.now());
  }

  /**
   * One pass at a time. It never throws: whatever goes wrong is logged and tried again later,
   * because a timer that stops re-arming leaves autopilot silently dead.
   */
  private async tick() {
    if (this.ticking) {
      this.rewake = 0;
      return;
    }
    // What the user asked of a waiting card is being done: it ends by looking at the board again.
    if (this.busy || this.draining || this.acting) return;
    this.ticking = true;
    this.clearTimer();
    try {
      await this.pass();
      for (const k of [...this.warned]) if (k.startsWith('tick:')) this.warned.delete(k);
    } catch (e) {
      console.error('[autopilot]', e);
      const msg = (e as Error)?.message ?? String(e);
      if (!this.warned.has(`tick:${msg}`)) {
        this.warned.add(`tick:${msg}`);
        this.c.notifier.send('errors', 'Autopilot error', `${msg}. It tries again in a minute.`);
      }
      if (this.status.enabled) {
        this.set({ mode: 'waiting', reason: `error: ${msg.slice(0, 120)} · trying again soon`, nextWakeAt: Date.now() + IDLE_POLL_MS, current: null });
        this.schedule(IDLE_POLL_MS);
      } else this.rest();
    } finally {
      this.ticking = false;
      const asked = this.rewake;
      this.rewake = null;
      if (asked !== null) this.schedule(Math.min(asked, this.timer ? Math.max(0, this.wakeAt - Date.now()) : Infinity));
    }
  }

  private async pass() {
    if (this.draining) return;
    if (this.status.enabled && this.c.settings().simpleMode) {
      this.c.db.setMeta('autopilotEnabled', false);
      this.set({ enabled: false });
    }
    if (!this.status.enabled) {
      for (const task of this.tasks.waiting()) await this.park(task, this.paused ? WAITING.paused! : 'autopilot is off');
      return this.rest();
    }
    const settings = this.c.settings();
    if (!inActiveHours(settings.activeHours)) {
      const hours = `outside active hours (${settings.activeHours.start}–${settings.activeHours.end})`;
      for (const task of this.tasks.waiting()) await this.park(task, hours);
      return this.sleepUntil(nextActiveStart(settings.activeHours), hours);
    }

    // 1. An unfinished task goes first, so nothing is ever started twice. One held by its provider's limits
    // (a usage limit, budget, cap or outage) steps aside instead: its edits are parked on its branch, it
    // continues once that provider has room again, and meanwhile other cards may run on another provider.
    let earliest = Date.now() + IDLE_POLL_MS;
    const reasons: string[] = [];
    // A task in a project held for review (a merge, or a follow-up that may take a while) waits for it alone;
    // release() wakes autopilot when the review is done.
    const heldBack = (task: TaskRow) => {
      reasons.push(`"${task.title}" waits for review work in its project to finish`);
      this.asideWhy.set(task.id, 'review work in its project');
      earliest = Math.min(earliest, Date.now() + 5000);
    };
    /** Projects where a task waits for the user's own changes to be put away: nothing else starts there meanwhile. */
    const clashed = new Set<number>();
    const unfinished = this.tasks.waiting();
    for (const id of [...this.asideWhy.keys()]) if (!unfinished.some((t) => t.id === id)) this.asideWhy.delete(id);
    for (const pending of unfinished) {
      if (this.held.has(pending.project_id)) {
        heldBack(pending);
        continue;
      }
      // A prompt the user is running in the project has its checkout: the task continues when it is done.
      if (this.promptRunning(pending.project_id)) {
        reasons.push(`"${pending.title}" waits for a prompt running in its project`);
        this.asideWhy.set(pending.id, 'a prompt running in its project');
        earliest = Math.min(earliest, Date.now() + PROMPT_RECHECK_MS);
        continue;
      }
      const provider = taskProvider(pending, settings.providers);
      let gate = this.gate(0, provider);
      if (!gate) {
        await this.checkUsage(provider);
        // Paused or stopped while the limits were being read.
        if (!this.status.enabled) return this.rest();
        gate = this.gate(0, provider);
      }
      if (gate) {
        // Waiting for hours: the user's checkout is theirs meanwhile.
        if (!(await this.park(pending, gate.reason))) return this.sleepUntil(gate.until, gate.reason);
        if (!this.status.enabled) return this.rest();
        const key = `aside:${pending.id}`;
        if (!this.warned.has(key)) {
          this.warned.add(key);
          this.c.notifier.send('limits', `Task set aside: ${pending.title}`, `${gate.reason}. It continues once ${PROVIDER_NAMES[provider]} has room again; meanwhile autopilot works on cards another provider can run.`, { path: `/projects/${pending.project_id}` });
        }
        reasons.push(`"${pending.title}" set aside: ${gate.reason}`);
        this.asideWhy.set(pending.id, gate.reason);
        earliest = Math.min(earliest, gate.until);
        continue;
      }
      this.warned.delete(`aside:${pending.id}`);
      // The user's own edits in the checkout must never be swept into the card's commit.
      const clash = await this.tasks.resumeBlocker(pending);
      if (!this.status.enabled) return this.rest();
      if (this.held.has(pending.project_id)) {
        heldBack(pending);
        continue;
      }
      const key = `resume:${pending.id}`;
      if (clash) {
        if (!this.warned.has(key)) {
          this.warned.add(key);
          this.c.notifier.send('errors', `Task waiting: ${pending.title}`, clash, { path: `/projects/${pending.project_id}` });
        }
        // Only this task waits for that: cards in other projects go on meanwhile.
        reasons.push(clash);
        this.asideWhy.set(pending.id, clash);
        clashed.add(pending.project_id);
        earliest = Math.min(earliest, Date.now() + 30_000);
        continue;
      }
      this.warned.delete(key);
      this.asideWhy.delete(pending.id);
      return this.runExclusive(() => this.tasks.resume(pending, this.abort!.signal), pending);
    }

    // 2. Otherwise the top card of This week, projects in priority order.
    const checked = new Set<Provider>();
    const next = this.pendingNext();
    const projects = this.c.db.listProjects();
    // A card the user asked to run next puts its project first; the project order is otherwise as set.
    if (next) projects.sort((a, b) => Number(b.id === next.projectId) - Number(a.id === next.projectId));
    for (const p of projects) {
      if (!p.enabled || this.held.has(p.id) || clashed.has(p.id)) continue;
      const file = this.boardFile(p);
      if (!file) {
        reasons.push(`${p.name}: ${p.kanbanPath ? 'board not found' : 'no board'}`);
        continue;
      }
      if (!isDir(p.dir)) {
        reasons.push(`${p.name}: project folder missing`);
        continue;
      }
      const limit = this.dailyLimitReached(p);
      if (limit) {
        reasons.push(`${p.name}: ${limit}`);
        earliest = Math.min(earliest, nextMidnight());
        continue;
      }
      if (this.promptRunning(p.id)) {
        reasons.push(`${p.name}: a prompt is running in the project`);
        earliest = Math.min(earliest, Date.now() + PROMPT_RECHECK_MS);
        continue;
      }
      // Repo problems belong to the project, not to a card: skip it instead of blocking cards one by one.
      const problem = await this.preflight(p, file);
      // Paused, or a merge started, while the repo was being checked.
      if (!this.status.enabled) return this.rest();
      if (this.held.has(p.id)) continue;
      if (problem) this.problems.set(p.id, problem);
      else this.problems.delete(p.id);
      if (problem) {
        reasons.push(`${p.name}: ${problem}`);
        const key = `${p.id}:${problem}`;
        if (!this.warned.has(key)) {
          this.warned.add(key);
          this.c.notifier.send('errors', `${p.name} is on hold`, problem, { project: p.name, path: `/projects/${p.id}` });
        }
        continue;
      }
      for (const k of [...this.warned]) if (k.startsWith(`${p.id}:`)) this.warned.delete(k);

      const mode = this.modeOf(p);
      const accounts = this.accountsOf(p, mode);
      // A pair needs both of its accounts; Auto needs any one of them.
      const gates = accounts.map((a) => this.gate(0, a));
      const preGate = mode === 'auto' ? (gates.every(Boolean) ? soonest(gates as Gate[]) : null) : gates.find(Boolean) ?? null;
      if (preGate) {
        reasons.push(`${p.name}: ${preGate.reason}`);
        earliest = Math.min(earliest, preGate.until);
        continue;
      }
      let card;
      try {
        card = this.c.store.topCard(file, 'This week');
        this.c.watcher.acknowledge(p.id, file);
      } catch (e) {
        reasons.push(`${p.name}: ${(e as Error).message}`);
        continue;
      }
      if (!card) continue;

      const prev = this.tasks.latestForCard(p.id, card.id);
      if (prev && ['picked', 'running', 'reviewing', 'verifying', 'committing'].includes(prev.state)) continue;

      // About to start work: first make sure the limits are current (this also confirms a reset that just passed).
      // Once per provider and pass: a Claude project after a Codex one still needs Claude's numbers.
      for (const used of accounts) {
        if (checked.has(used)) continue;
        checked.add(used);
        await this.checkUsage(used);
      }
      if (!this.status.enabled) return this.rest();
      if (this.held.has(p.id)) continue;
      // The top card goes first, every pass. If it doesn't fit what is left of the window budget, the next few
      // may run ahead of it (never past a weekly, daily or provider limit, which hold everything the same).
      let chosen: { card: CardView & { id: string }; note?: string } & Decision = { card, ...this.decide(p, file, card, mode) };
      let gate = chosen.gate;
      if (gate?.kind === 'fit' && this.cleared.get(p.id) === card.id) gate = null;
      if (gate?.kind === 'fit' && settings.lookahead > 0) {
        const ahead = this.lookahead(p, file, card, chosen, mode, settings.lookahead);
        if (ahead) {
          chosen = ahead;
          gate = null;
        }
      }
      if (gate) {
        reasons.push(`${p.name}: ${gate.reason}`);
        earliest = Math.min(earliest, gate.until);
        continue;
      }
      // The Icebox gets its ideas first. After one attempt the card goes ahead even if it fell short,
      // so a run that returns no usable ideas can't hold up the board; a limit or outage waits and tries again.
      // Nothing may change between the last await and launching: paused or held means no.
      if (!this.status.enabled) return this.rest();
      if (this.held.has(p.id)) continue;
      if (p.ideas !== false && !this.ideasTried.has(p.id) && this.ideas.missing(p, file) > 0) {
        if (chosen.card.id === card.id) this.cleared.set(p.id, card.id);
        const step = `adding ideas to the ${IDEA_LANE}`;
        // The ideas run on the account the card is about to use.
        const { provider } = chosen;
        this.set({ mode: 'working', reason: step, current: { taskId: 0, projectId: p.id, title: `${p.name} ${IDEA_LANE}`, step, startedAt: Date.now(), provider, phase: 'ideas' } });
        return this.runExclusive(async () => {
          const outcome = await this.ideas.fill(p, file, this.abort!.signal, provider);
          if (outcome === 'finished' || outcome === 'blocked') this.ideasTried.add(p.id);
          return outcome;
        }, undefined, provider);
      }
      this.ideasTried.delete(p.id);
      this.cleared.delete(p.id);
      const { plan, provider } = chosen;
      if (next?.projectId === p.id && next.cardId === chosen.card.id) this.c.db.setMeta('autopilotNext', null);
      this.set({ current: { taskId: 0, projectId: p.id, title: chosen.card.title, step: 'starting', startedAt: Date.now(), pick: `${plan.choice.model}/${plan.choice.effort}`, why: plan.route.why, provider, phase: 'starting' } });
      const launch: Launch = {
        choice: plan.choice, est: plan.est, size: plan.size.cx, src: plan.route.src, stop: this.status.effort, cap: plan.route.cap, why: plan.route.why, note: chosen.note,
        workflow: mode === 'both' ? 'both' : provider,
      };
      return this.runExclusive(() => this.tasks.start(p, file, chosen.card, launch, this.abort!.signal), undefined, provider);
    }

    // Paused while this pass was looking around: don't turn "paused" into "idle".
    if (!this.status.enabled) return this.rest();
    // Held back by a limit (budget, cap, reset) rather than simply having nothing to do.
    const waiting = reasons.length > 0;
    this.set({
      mode: waiting ? 'waiting' : 'idle',
      reason: reasons[0] ?? 'no cards in This week',
      nextWakeAt: earliest,
      current: null,
    });
    this.schedule(Math.max(5000, earliest - Date.now()));
  }

  /** A prompt the user runs in a project works in its checkout, where a card must not run at the same time. */
  private promptRunning(projectId: number): boolean {
    return !!this.c.db.sql.prepare("SELECT 1 FROM runs WHERE kind = 'prompt' AND project_id = ? AND status = 'running' LIMIT 1").get(projectId);
  }

  /** Why the project has had all the cards autopilot may start today, or null. */
  private dailyLimitReached(p: Project): string | null {
    if (!(p.dailyCardLimit > 0)) return null;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const row = this.c.db.sql
      .prepare("SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND created_at >= ? AND state != 'abandoned'")
      .get(p.id, midnight.getTime()) as { n: number };
    return row.n >= p.dailyCardLimit ? `today's limit of ${p.dailyCardLimit} ${p.dailyCardLimit === 1 ? 'card' : 'cards'} reached` : null;
  }

  /**
   * The card the user asked to run next, while that request stands: its project is still enabled and the card is
   * still in This week. Otherwise the request is dropped.
   */
  private pendingNext(): { projectId: number; cardId: string } | null {
    const next = this.c.db.getMeta<{ projectId: number; cardId: string } | null>('autopilotNext', null);
    if (!next) return null;
    const p = this.c.db.getProject(next.projectId);
    if (!p || !p.enabled) {
      this.c.db.setMeta('autopilotNext', null);
      return null;
    }
    const file = this.boardFile(p);
    // A board that can't be read right now isn't a reason to forget the request.
    if (!file) return next;
    try {
      if (this.c.store.card(file, next.cardId)?.lane !== 'This week') {
        this.c.db.setMeta('autopilotNext', null);
        return null;
      }
    } catch {
      return next;
    }
    return next;
  }

  /**
   * What autopilot would take next in every enabled project, in priority order, and what holds each card back:
   * the first `limit` cards of each This week get a dry decision (nothing it does along the way is done). It is
   * asked for on every board change, so an answer is kept for a moment unless a board file or the request changed.
   */
  queue(limit = 3): QueueView {
    const projects = this.c.db.listProjects().filter((p) => p.enabled);
    const stamp = (p: Project) => {
      try {
        const f = this.boardFile(p);
        return `${p.id}:${f ? statSync(f).mtimeMs : 0}`;
      } catch {
        return `${p.id}:?`;
      }
    };
    const key = [limit, this.busy ? this.status.current?.taskId : 0, JSON.stringify(this.c.db.getMeta('autopilotNext', null)), ...projects.map(stamp)].join('|');
    const now = Date.now();
    if (this.queueMemo && this.queueMemo.key === key && now - this.queueMemo.at < QUEUE_MEMO_MS) return this.queueMemo.view;
    const next = this.c.db.getMeta<{ projectId: number; cardId: string } | null>('autopilotNext', null);
    const view: QueueView = { projects: projects.map((p) => this.queueOf(p, limit)), next };
    this.queueMemo = { at: now, key, view };
    return view;
  }

  private queueOf(p: Project, limit: number): QueueProject {
    const out = (problem: string | null, items: QueueItem[] = [], total = 0): QueueProject => ({ projectId: p.id, problem, items, total });
    const file = this.boardFile(p);
    if (!file) return out(p.kanbanPath ? 'board not found' : 'no board');
    let cards: { card: CardView; index: number }[];
    try {
      const lane = this.c.store.view(file).lanes.find((l) => l.name === 'This week');
      cards = (lane?.cards ?? []).map((card, index) => ({ card, index })).filter(({ card }) => card.title && !card.checked);
    } catch (e) {
      return out(`board error: ${(e as Error).message}`);
    }
    const problem = !isDir(p.dir) ? 'project folder missing' : this.held.has(p.id) ? 'held for review work' : (this.problems.get(p.id) ?? this.dailyLimitReached(p));
    const mode = this.modeOf(p);
    const current = this.busy && this.status.current?.taskId ? this.tasks.get(this.status.current.taskId) : undefined;
    const bare = (card: CardView, index: number, running = false): QueueItem => ({ index, id: card.id, title: card.title, running, provider: null, pick: null, why: null, est: null, wait: null });
    const items = cards.slice(0, Math.max(limit, MAX_QUEUE_ITEMS)).map(({ card, index }, at): QueueItem => {
      const item = bare(card, index, !!current && current.project_id === p.id && !!card.id && current.card_id === card.id);
      // Only the first few are planned: each plan is an estimate, and the rest are shown by name.
      if (at >= limit) return item;
      try {
        const d = this.decide(p, file, card, mode, true);
        const w = d.plan.est.window;
        return {
          ...item,
          provider: d.provider,
          pick: `${d.plan.choice.model}/${d.plan.choice.effort}`,
          why: d.plan.route.why,
          est: w ? { lo: w.lo, hi: w.hi } : null,
          wait: d.gate ? { reason: d.gate.reason, until: d.gate.manual ? null : d.gate.until } : null,
        };
      } catch {
        return item;
      }
    });
    return out(problem, items, cards.length);
  }

  /** The lanes autopilot moves cards through that this board lacks (Done only matters when cards go there by themselves). */
  private missingLanes(p: Project, file: string): string[] {
    const need = ['This week', 'Doing', 'Blocked', 'Testing', ...(p.autoDone ? ['Done'] : [])];
    return missingLanes(this.c.store.read(file).board).filter((l) => need.includes(l));
  }

  private async preflight(p: Project, file: string): Promise<string | null> {
    try {
      // A card can't be moved without its lanes: it would be committed and then fail to move, over and over.
      const lanes = this.missingLanes(p, file);
      if (lanes.length) return `the board has no ${lanes.join(', ')} lane (use "Add missing lanes" in the project settings)`;
    } catch (e) {
      return `board error: ${(e as Error).message}`;
    }
    try {
      if (!(await isRepo(p.dir))) return 'project folder is not a git repository';
      if (!(await hasIdentity(p.dir))) return NO_IDENTITY;
      const dirty = await dirtyFiles(p.dir, await ownPaths(p.dir, [file]));
      if (dirty.length) {
        const list = dirty.slice(0, 3).join(', ') + (dirty.length > 3 ? ` +${dirty.length - 3} more` : '');
        // A failed commit leaves a card's work unsaved on its branch: say whose work it is and how to keep it.
        const branch = await currentBranch(p.dir);
        if (branch.startsWith('clauto/')) {
          return `a card's work is uncommitted on ${branch} (${list}); keep it with \`git add -A\` and \`git commit -m wip\` there, then move its card back to This week`;
        }
        return `uncommitted changes in the repo (${list}); commit or stash them to continue`;
      }
      return null;
    } catch (e) {
      return `git error: ${(e as Error).message}`;
    }
  }

  /**
   * Everything decided about a card before it starts, for a project on `provider`: its size, what it runs on
   * and why (see route), what it is expected to cost, and what the whole task may need of the window. The
   * pick follows a card's tag, else the project's pinned model and effort, else the project's dial sizing the
   * card up; what recent cards of its size taught and how its last round went move it, and autopilot's effort
   * and the week's pace lean it from there.
   */
  plan(p: Project, file: string, card: CardView, provider: Provider, mode: ProviderMode = this.modeOf(p)): Plan {
    const s = this.c.settings();
    const ps = providerSettings(s, provider);
    const { prompt, tag: found, own, notes } = taskPrompt(card, ps.ladder, file);
    // A tag or pin naming another provider's model has no say here (on Auto it would have picked that provider),
    // and Codex runs a "max" effort as its strongest one.
    const foreign = (model?: string) => {
      const mp = model ? modelProvider(s, model) : null;
      return mp !== null && mp !== provider;
    };
    const tag = found && !foreign(found.model) ? { model: found.model, ...(found.effort && { effort: codexSafe(found.effort, provider) }) } : null;
    const pin = { model: foreign(p.model) ? undefined : p.model, effort: p.effort && codexSafe(p.effort, provider) };
    const size = sizeCard(own, notes);
    const prev = card.id ? this.tasks.latestForCard(p.id, card.id) : undefined;
    // A card that failed or was sent back last round starts this one a rung above what that round ran on.
    const floor =
      s.escalate && prev?.model && prev.effort && (prev.outcome === 'F' || prev.outcome === 'R')
        ? { rung: { model: prev.model, effort: prev.effort as Effort }, why: prev.outcome === 'F' ? 'it was blocked' : 'it was sent back' }
        : null;
    const rt = route({
      provider,
      ladder: ps.ladder,
      economyNote: s.economyNote,
      dial: p.dial,
      pin,
      tag,
      cx: size.cx,
      sizeWhy: size.why,
      stop: this.status.effort,
      offset: s.calibrate ? this.c.calibrator.offset(p.id, size.cx, ps.ladder) : null,
      floor,
      pace: this.paceOf(provider),
      range: ps.range,
    });
    const est = this.c.estimator.estimate(features(prompt, rt.choice, 'task', p.id), rt.choice.model, provider);
    const workflow: ProviderMode = mode === 'both' ? 'both' : provider;
    let secondNeed = 0;
    if (workflow === 'both') {
      // The other provider reviews: what its run may need is checked against its own limits. Only the effort of a tag or pin carries over.
      const other = otherProvider(provider, s.providers);
      const os = providerSettings(s, other);
      const review = route({
        provider: other, ladder: os.ladder, economyNote: s.economyNote, dial: p.dial,
        pin: { effort: p.effort && codexSafe(p.effort, other) }, tag: found?.effort ? { model: found.model, effort: codexSafe(found.effort, other) } : null,
        cx: size.cx, sizeWhy: size.why, stop: this.status.effort, pace: this.paceOf(other), role: 'review', range: os.range,
      });
      secondNeed = windowNeed(this.c.estimator.estimate(features(prompt, review.choice, 'task', p.id), review.choice.model, other), taskMultiplier(this.c.db, other, workflow));
    }
    return { route: rt, choice: rt.choice, est, size, need: windowNeed(est, taskMultiplier(this.c.db, provider, workflow)), secondNeed };
  }

  private paceOf(provider: Provider) {
    return paceFor(this.c.db, provider, this.c.runner.usageFor(provider).state(), this.c.settings(), Date.now());
  }

  /** The gate for starting a planned card: the implementing provider's, and for a paired project the reviewing provider's on its own need. */
  private gateFor(mode: ProviderMode, provider: Provider, plan: Plan, dry = false): Gate | null {
    const check = (need: number, of: Provider) => (dry ? this.peekGate(need, of) : this.gate(need, of));
    return check(plan.need, provider) ?? (mode === 'both' ? check(plan.secondNeed, otherProvider(provider, this.c.settings().providers)) : null);
  }

  /**
   * What a card runs on, and whether it may start now. A single provider or a pair is fixed. On Auto the
   * account a card's tag or the project's pinned model names runs it; otherwise, of the accounts that may
   * start it now, the one with more room left under its own limits (the default provider when they are
   * about even), or, when neither may, the one that can soonest. Auto's reason joins the pick's.
   * `dry` looks at the gates without any of their effects (see peekGate), for showing the decision.
   */
  decide(p: Project, file: string, card: CardView, mode: ProviderMode = this.modeOf(p), dry = false): Decision {
    if (mode !== 'auto') {
      const provider = mode === 'both' ? p.leadProvider : mode;
      const plan = this.plan(p, file, card, provider, mode);
      return { provider, plan, gate: this.gateFor(mode, provider, plan, dry) };
    }
    const s = this.c.settings();
    // A tag or pin naming a provider you didn't add has no say: Auto picks among the ones you did.
    const known = (v: Provider | null) => (v && added(s, v) ? v : null);
    const tagged = known(tagProvider(s, card.body.trim() ? `${card.title}\n\n${card.body}` : card.title));
    const pinned = !tagged && p.model ? known(modelProvider(s, p.model)) : null;
    const named = tagged ?? pinned;
    const options: Decision[] = (named ? [named] : this.autoAccounts()).map((provider) => {
      const plan = this.plan(p, file, card, provider, mode);
      return { provider, plan, gate: this.gateFor(mode, provider, plan, dry) };
    });
    const open = options.filter((o) => !o.gate);
    const name = (d: Decision) => PROVIDER_SHORT[d.provider];
    let pick: Decision;
    let why: string;
    if (named) {
      pick = options[0];
      why = `${name(pick)}: ${tagged ? "the card's tag names its model" : 'the project pins its model'}`;
    } else if (!open.length) {
      const first = soonest(options.map((o) => o.gate!));
      pick = options.find((o) => o.gate === first)!;
      why = name(pick);
    } else if (open.length === 1) {
      pick = open[0];
      const held = options.find((o) => o.gate);
      const unset = s.providers.find((a) => !options.some((o) => o.provider === a));
      why = held
        ? `${name(pick)}: ${name(held)} ${HELD[held.gate!.kind]}`
        : unset ? `${name(pick)}: ${PROVIDER_SHORT[unset]} isn't set up` : `${name(pick)}: the only provider added`;
    } else {
      // The most room left wins, or the default provider when it is about even with that.
      const ranked = open.map((o) => ({ o, room: this.room(o.provider, o.plan.need) })).sort((a, b) => b.room - a.room);
      const top = ranked[0];
      const fallback = ranked.find((r) => r.o.provider === s.defaultProvider && top.room - r.room < EVEN_ROOM);
      const best = fallback ?? top;
      const even = ranked.find((r) => r !== best && Math.abs(best.room - r.room) < EVEN_ROOM);
      const rest = even ?? ranked.find((r) => r !== best)!;
      const left = (r: number) => `${Math.round(Math.max(0, r) * 100)}%`;
      pick = best.o;
      why = fallback && even
        ? `${name(pick)}: the default provider, with about as much room left as ${name(rest.o)}`
        : `${name(pick)}: more room left (${left(best.room)} of its limits, ${name(rest.o)} ${left(rest.room)})`;
    }
    const [first, ...more] = pick.plan.route.why.split(' · ');
    const joined = [first, `auto → ${why}`, ...more].join(' · ');
    return { ...pick, plan: { ...pick.plan, route: { ...pick.plan.route, why: joined.length > 200 ? `${joined.slice(0, 199)}…` : joined } } };
  }

  /**
   * How much of its limits an account would have left after a card needing `need`% of its window, 0..1:
   * the lesser of the window budget's share and today's weekly cap's share still unused.
   */
  private room(provider: Provider, need: number): number {
    const s = providerSettings(this.c.settings(), provider);
    const st = this.c.runner.usageFor(provider).state();
    const window = (s.windowBudgetPct - (st.window.usedPct ?? 0) - need) / s.windowBudgetPct;
    const week = (weekCapToday(s, new Date(), st.week.resetsAt) - (st.week.usedPct ?? 0)) / s.weeklyCapPct;
    return Math.min(window, week);
  }

  /**
   * The top card doesn't fit what is left of the window budget: the first of the next `n` cards that does
   * runs now, with a note on the card saying so. The top card is looked at first on the next pass too.
   */
  private lookahead(p: Project, file: string, top: CardView, topDecision: Decision, mode: ProviderMode, n: number): ({ card: CardView & { id: string }; note: string } & Decision) | null {
    let behind: CardView[];
    try {
      behind = this.c.store.topCards(file, 'This week', 1 + n).slice(1);
    } catch {
      return null;
    }
    for (const [i, c] of behind.entries()) {
      const prev = c.id ? this.tasks.latestForCard(p.id, c.id) : undefined;
      if (prev && ACTIVE_STATES.includes(prev.state)) continue;
      const decision = this.decide(p, file, c, mode);
      if (decision.gate) continue;
      // Only the card that runs gets its Clauto id.
      const card = this.c.store.claim(file, 'This week', i + 1, c.title);
      this.c.watcher.acknowledge(p.id, file);
      if (!card) continue;
      const { provider } = topDecision;
      const left = Math.max(0, providerSettings(this.c.settings(), provider).windowBudgetPct - (this.c.runner.usageFor(provider).state().window.usedPct ?? 0));
      return { card, ...decision, note: `ran ahead of "${top.title}": needs ~${fmtPct(topDecision.plan.need)}, ${fmtPct(left)} left` };
    }
    return null;
  }

  /**
   * Budget checks. Returns why and until when to wait, and what kind of wait it is, or null
   * if a run needing `needPct` of the window may start now.
   */
  gate(needPct: number, provider: Provider = 'claude'): Gate | null {
    const { gate, effects } = this.evalGate(needPct, provider);
    for (const run of effects) run();
    return gate;
  }

  /** The same answer as gate() with none of what it does along the way (notices, meta, a check of a provider that is down). */
  peekGate(needPct: number, provider: Provider = 'claude'): Gate | null {
    return this.evalGate(needPct, provider).gate;
  }

  /** The gate, and what gate() does besides answering, as closures to run (or not): they are applied in order. */
  private evalGate(needPct: number, provider: Provider): { gate: Gate | null; effects: (() => void)[] } {
    const effects: (() => void)[] = [];
    const out = (gate: Gate | null) => ({ gate, effects });
    // The provider's own limits, when limited apart from Claude.
    const s = providerSettings(this.c.settings(), provider);
    const name = PROVIDER_NAMES[provider];
    const usage = this.c.runner.usageFor(provider);
    let st = usage.state();
    const now = Date.now();
    const soon = (t: number | null) => t ?? now + s.probeIntervalMin * 60_000;
    // Adding the provider in Settings wakes autopilot, so this only waits for that.
    if (!added(s, provider)) return out({ kind: 'off', reason: notAdded(provider), until: now + 3600_000, manual: true });

    if (st.weeklyCapHit && s.resumeOnWeeklyReset && (st.week.usedPct ?? 0) < s.weeklyCapPct) {
      effects.push(() => usage.setWeeklyCapHit(false));
      st = { ...st, weeklyCapHit: false };
    }
    const capped = (): Gate => {
      // With auto-resume, sleep until the remembered weekly reset; otherwise the user has to change the limits.
      if (s.resumeOnWeeklyReset && st.week.resetsAt) {
        effects.push(() => this.awaitingReset.add(provider));
        return { kind: 'cap', reason: `${name} weekly cap of ${s.weeklyCapPct}% reached — resumes after the weekly reset ${fmtWhen(st.week.resetsAt)}`, until: st.week.resetsAt };
      }
      return { kind: 'cap', reason: `${name} weekly cap of ${s.weeklyCapPct}% reached — change the limits to continue`, until: now + 3600_000, manual: true };
    };
    if (st.weeklyCapHit) return out(capped());
    if (st.week.usedPct !== null && st.week.usedPct >= s.weeklyCapPct) {
      const used = st.week.usedPct;
      effects.push(() => {
        usage.setWeeklyCapHit(true);
        const until = s.resumeOnWeeklyReset && st.week.resetsAt ? `the weekly reset ${fmtWhen(st.week.resetsAt)}` : 'you change the limits';
        this.c.notifier.send('limits', 'Weekly cap reached', `${provider} is at ${fmtPct(used)} of the week. Autopilot stops until ${until}.`);
      });
      return out(capped());
    }
    // Planned by day, using up today's share of the cap is a pause that lifts on its own when the next plan day
    // starts: at midnight, or, once the weekly reset time is known, 24 hours on from it (days count from the reset).
    const date = new Date(now);
    const today = weekCapToday(s, date, st.week.resetsAt);
    if (today < s.weeklyCapPct && st.week.usedPct !== null && st.week.usedPct >= today) {
      const until = nextPlanDay(date, st.week.resetsAt);
      return out({ kind: 'day', reason: `${name}: today's share of the weekly cap used (${fmtPct(st.week.usedPct)} of the ${today}% planned through ${planDayName(date, st.week.resetsAt)}) — continues ${fmtWhen(until)}`, until });
    }
    const down = this.down(provider);
    if (down) {
      if (now >= down.nextCheckAt) effects.push(() => void this.checkProvider(provider).catch((e) => console.error('[autopilot]', e)));
      const next = down.nextCheckAt > now ? `next check ${fmtWhen(down.nextCheckAt)}` : 'checking now';
      return out({ kind: 'down', reason: `${provider} is unavailable (${down.error.slice(0, 80)}) · ${next}`, until: down.nextCheckAt });
    }
    if (st.rateLimitedUntil) {
      effects.push(() => this.awaitingReset.add(provider));
      return out({ kind: 'limit', reason: `${provider} usage limit hit, resets ${fmtWhen(st.rateLimitedUntil)}`, until: st.rateLimitedUntil });
    }
    const limitKey = metaKey('limitHitUnknown', provider);
    const hitAt = this.c.db.getMeta<number | null>(limitKey, null);
    if (hitAt) {
      // Claude didn't say when the limit resets. A 5-hour window ends at most 5 hours after the hit, so check then
      // (Claude's usage report, when readable, lifts the wait sooner).
      const at = hitAt + WINDOW_MS;
      if (now < at) {
        effects.push(() => this.awaitingReset.add(provider));
        return out({ kind: 'limit', reason: `${provider} usage limit hit, checking again ${fmtWhen(at)}`, until: at });
      }
      effects.push(() => this.c.db.setMeta(limitKey, null));
    }
    if (this.awaitingReset.has(provider)) {
      effects.push(() => {
        this.awaitingReset.delete(provider);
        // With usage alerts telling resets, they say it (once, with the numbers).
        const ua = this.c.settings();
        if (!(ua.notifications.usage && (ua.usageAlerts.windowReset || ua.usageAlerts.weekReset))) {
          this.c.notifier.send('limits', 'Usage limit reset', `${provider} is available again. Autopilot continues.`);
        }
      });
    }
    // On a window schedule, work that would start a window running past a goal waits for that goal's window.
    // Work inside a window that is already running never moves the clock, so it never waits for this.
    const all = this.c.settings();
    if (all.windowStartHold) {
      const push = pushesGoal(scheduleFor(all, provider), now, this.c.windowEndsAt ? this.c.windowEndsAt(provider) : windowEndsAt(st, now));
      if (push) {
        const g = push.anchor.goal;
        const goal = `${goalText(g)}${g.label ? `, ${g.label}` : ''}`;
        return out({ kind: 'plan', reason: `${name}: keeping your ${fmtWhen(push.anchor.start)} window (${goal}); work now would start a window until ${fmtWhen(push.until)}`, until: Math.min(push.anchor.start, now + 5 * 60_000) });
      }
    }
    const used = st.window.usedPct ?? 0;
    if (used >= s.windowBudgetPct) {
      return out({ kind: 'budget', reason: `${name} ${provider === 'claude' ? '5-hour' : 'window'} budget used (${fmtPct(used)} of ${s.windowBudgetPct}%)`, until: soon(st.window.resetsAt) });
    }
    // Would this task overshoot the budget? In a fresh window run anyway, or nothing big would ever run.
    if (used > 5 && used + needPct > s.windowBudgetPct) {
      return out({ kind: 'fit', reason: `${name}: next task (~${fmtPct(needPct)}) would exceed the ${provider === 'claude' ? '5-hour' : 'window'} budget`, until: soon(st.window.resetsAt) });
    }
    return out(null);
  }

  /**
   * Read the limits from Claude's usage report (or Codex / Antigravity). Costs no usage, so it runs every few minutes regardless.
   * False when it can't be read (no CLI login on this machine, or API billing).
   */
  async syncUsage(provider: Provider = 'claude'): Promise<boolean> {
    if (!added(this.c.settings(), provider)) return false;
    if (provider === 'codex' || provider === 'antigravity') {
      const usage = this.c.runner.usageFor(provider);
      const before = usage.state();
      const ok = provider === 'codex' ? await this.c.runner.syncCodexUsage() : await this.c.runner.syncAntigravityUsage();
      if (!ok) return false;
      this.c.db.setMeta(metaKey('limitHitUnknown', provider), null);
      const after = usage.state();
      if (this.status.enabled && !this.busy && (before.rateLimitedUntil !== after.rateLimitedUntil || before.window.usedPct !== after.window.usedPct || before.week.usedPct !== after.week.usedPct)) this.wake(1000);
      return true;
    }
    if (this.c.settings().billing === 'api') return false;
    // The transcripts are read up to the same moment, so the reading is compared with everything spent before it.
    const [rate] = await Promise.all([fetchClaudeUsage(), this.c.usage.refreshSpend()]);
    if (!rate) return false;
    const wait = () => `${this.c.usage.state().rateLimitedUntil}:${this.c.db.getMeta<number | null>('limitHitUnknown', null)}`;
    const before = wait();
    this.c.usage.applyRate(rate);
    if (rate.status === 'allowed' || this.c.usage.state().rateLimitedUntil) this.c.db.setMeta('limitHitUnknown', null);
    // Free again, or the reset time is known now: let autopilot re-plan instead of sleeping on the old guess.
    if (wait() !== before && this.status.enabled && !this.busy) this.wake(1000);
    return true;
  }

  /**
   * Right before work starts: current limits from Claude's usage report, or, when that can't be read,
   * from the cheapest possible prompt, but only if the numbers are stale (a run just now reported them).
   */
  private async checkUsage(provider: Provider = 'claude') {
    this.busy = true;
    try {
      if (await this.syncUsage(provider)) return;
      if (provider !== 'claude') return;
      if (this.c.settings().billing === 'api') return;
      const st = this.c.usage.state();
      if (st.updatedAt && Date.now() - st.updatedAt < USAGE_FRESH_MS) return;
      const r = await this.probeRun();
      if (!r) return;
      if (r.result.unavailable) this.markDown(r.result.error);
      else if (r.result.rateLimited && !this.c.usage.state().rateLimitedUntil) this.c.db.setMeta('limitHitUnknown', Date.now());
    } finally {
      this.busy = false;
      if (this.stopping) {
        this.stopping = false;
        await this.stopTasks();
      }
    }
  }

  private down(provider: Provider = 'claude'): ProviderDown | null {
    return this.c.db.getMeta<ProviderDown | null>(metaKey('providerDown', provider), null);
  }

  /** Remember that a provider is unreachable and when to check again, backing off each time it still is. */
  private markDown(error: string | null, provider: Provider = 'claude') {
    const prev = this.down(provider);
    const checks = prev ? prev.checks + 1 : 0;
    const wait = Math.min(OUTAGE_FIRST_CHECK_MS * 2 ** checks, this.c.settings().probeIntervalMin * 60_000);
    const now = Date.now();
    const text = (error ?? 'no response').replace(/\s+/g, ' ').trim();
    this.c.db.setMeta(metaKey('providerDown', provider), { since: prev?.since ?? now, error: text, checks, nextCheckAt: now + wait });
    if (!prev) this.c.notifier.send('errors', `${provider} is unavailable`, `Autopilot pauses without blocking cards and checks again every few minutes. ${text}`);
  }

  /** Cheapest possible run, only to learn whether a provider answers again after an outage. */
  private async checkProvider(provider: Provider = 'claude') {
    if (this.checking || this.busy) return;
    this.checking = true;
    if (provider !== 'claude') {
      try {
        if (await this.syncUsage(provider)) {
          this.c.db.setMeta(metaKey('providerDown', provider), null);
          this.wake(1000);
        } else this.markDown(this.c.runner.providerErrors[provider], provider);
      } finally { this.checking = false; }
      return;
    }
    let r;
    try {
      r = await this.probeRun();
    } finally {
      this.checking = false;
    }
    if (!r) return;
    if (r.result.unavailable) return this.markDown(r.result.error);
    // Any other answer, even a usage limit, means Claude is reachable; the usual limit checks take it from here.
    this.c.db.setMeta('providerDown', null);
    this.c.notifier.send('info', 'Claude is back', 'Autopilot continues.');
    this.wake(1000);
  }

  private async probeRun() {
    const rung = this.c.settings().ladder[0];
    const cwd = dataDir();
    if (!existsSync(cwd)) return null;
    return this.c.runner.run({
      kind: 'probe',
      projectId: null,
      taskId: null,
      choice: { model: rung.model, effort: 'low', appendNote: '', complexity: 0, preset: 'low' },
      prompt: 'Reply with just: ok',
      append: '',
      cwd,
      estimate: null,
      features: null,
    });
  }

  /** Only ever called from a pass, and never while something else runs: two CLI runs must not share one working tree. */
  private async runExclusive(fn: () => Promise<Outcome>, resumed?: TaskRow, provider: Provider = 'claude') {
    if (this.busy) throw new Error('autopilot is already running something');
    this.busy = true;
    this.abort = new AbortController();
    this.tasks.interrupt = null;
    if (resumed) this.c.notifier.send('info', 'Resuming task', resumed.title);
    let retryIn = 2000;
    const before = new Set(this.tasks.waiting().map((t) => t.id));
    // The task this run resumed or started, once there is one.
    const started = () => resumed ?? this.tasks.waiting().find((t) => !before.has(t.id));
    try {
      const outcome = await fn();
      // The task that just ran, if it is still unfinished: the one resumed, or the one this run started.
      let waiting = resumed ? this.tasks.waiting().find((t) => t.id === resumed.id) : started();
      // Stop or Skip asked while the task was already stepping back (for a pause, a limit) still means what it says.
      const late = this.tasks.interrupt;
      const at = waiting && this.where(waiting);
      if (waiting && at && WAITING[outcome] && (late === 'stop' || late === 'skip')) {
        if (late === 'stop') await this.tasks.block(at.p, at.file, this.tasks.get(waiting.id), 'Stopped by user.');
        else await this.tasks.skip(at.p, at.file, this.tasks.get(waiting.id));
        waiting = undefined;
      }
      provider = waiting ? taskProvider(waiting, this.c.settings().providers) : provider;
      if (outcome === 'unavailable') this.markDown(waiting ? this.tasks.unavailableError : this.ideas.unavailableError, provider);
      if (outcome === 'rate-limited') {
        if (!this.c.runner.usageFor(provider).state().rateLimitedUntil) this.c.db.setMeta(metaKey('limitHitUnknown', provider), Date.now());
        if (waiting) {
          // This says it already: the next pass sets the task aside without telling again.
          this.warned.add(`aside:${waiting.id}`);
          this.c.notifier.send('limits', 'Usage limit hit', 'Autopilot sets this task aside until the limit resets, and works on cards another provider can run meanwhile.');
        }
      }
      // The task waits (pause, limit, outage, budget): its edits go on the branch and the user's checkout is theirs again.
      const why = WAITING[outcome];
      if (waiting && why) await this.park(waiting, why);
    } catch (e) {
      retryIn = await this.failed(e, started());
    } finally {
      this.busy = false;
      this.abort = null;
      this.tasks.interrupt = null;
      this.set({ current: null });
    }
    // An expired login or a flag the CLI no longer knows fails every card the same way: stop after a few
    // instead of sending the whole lane to Blocked, one card after another.
    const systemic = this.tasks.systemicFailure();
    if (systemic) {
      this.c.notifier.send('errors', 'Autopilot paused: runs keep failing', `The last cards all ended in run errors, so autopilot stopped before blocking more. Last error: ${systemic}. Fix that (for example, sign in to the CLI again), then press Start.`);
      this.pause();
    }
    if (!this.status.enabled) {
      const finished = this.pauseAfter;
      this.rest();
      // A task that stepped aside for a limit instead of finishing is said to be waiting, as it is.
      if (finished && !this.tasks.pending()) this.set({ reason: 'paused after finishing the task' });
      return;
    }
    this.schedule(retryIn);
  }

  /**
   * An unexpected error escaped a run. The same card failing again and again is blocked with the error
   * instead of being retried forever; an error that isn't tied to a card is retried less and less often.
   * Returns how long to wait before the next pass.
   */
  private async failed(e: unknown, task?: TaskRow): Promise<number> {
    const msg = (e as Error)?.message ?? String(e);
    console.error('[autopilot]', e);
    const key = task ? `${task.project_id}:${task.card_id}` : 'run';
    const now = Date.now();
    const times = [...(this.failures.get(key) ?? []).filter((t) => now - t < FAILURE_WINDOW_MS), now];
    this.failures.set(key, times);
    if (task && times.length >= MAX_FAILURES) {
      this.failures.delete(key);
      await this.tasks.giveUp(task, `Autopilot failed ${times.length} times on this card: ${msg}`);
      return 2000;
    }
    if (times.length === 1) this.c.notifier.send('errors', 'Autopilot error', msg);
    if (task) return 2000;
    const wait = ERROR_BACKOFF_MS[Math.min(times.length - 1, ERROR_BACKOFF_MS.length - 1)];
    this.set({ mode: 'waiting', reason: `error: ${msg.slice(0, 120)} · trying again in ${wait / 60_000} min`, nextWakeAt: now + wait });
    return wait;
  }

  /** Step a waiting task aside (see TaskRunner.park); a failure is told once, not on every pass. */
  private async park(task: TaskRow, why: string): Promise<boolean> {
    const err = await this.tasks.park(task, why);
    const key = `park:${task.id}`;
    if (!err) {
      this.warned.delete(key);
      return true;
    }
    if (this.warned.has(key)) return false;
    this.warned.add(key);
    this.c.notifier.send('errors', `Could not step aside: ${task.title}`, `${err}. Its changes stay in your checkout on ${task.branch} until it continues.`);
    return false;
  }

  /** What a task runs on and why, for the status, and the card whose chat it continues. */
  private pickOf(t: TaskRow): { pick?: string; why?: string; provider: Provider; chatOf?: string; phase: TaskPhase; note?: string } {
    const parent = t.chat_parent ? this.tasks.get(t.chat_parent) : undefined;
    const note = this.tasks.noteOf(t);
    return {
      ...(t.model && t.effort && { pick: `${t.model}/${t.effort}` }),
      ...(t.why && { why: t.why }),
      provider: taskProvider(t, this.c.settings().providers),
      ...(parent?.title && { chatOf: parent.title }),
      phase: this.phaseOf(t),
      ...(note ? { note } : { note: undefined }),
    };
  }

  /** Where a task is in its run (see TaskPhase). */
  private phaseOf(t: TaskRow): TaskPhase {
    if (t.state === 'picked') return 'starting';
    if (t.state === 'reviewing') return 'reviewing';
    if (t.state === 'verifying') return this.tasks.checking === t.id ? 'checking' : 'testing';
    return t.state === 'committing' ? 'committing' : 'working';
  }

  private boardFile(p: Project): string | null {
    try {
      const f = p.kanbanPath ? resolveBoardFile(p.kanbanPath, this.c.guard) : null;
      return f && existsSync(f) ? f : null;
    } catch {
      return null;
    }
  }
}

/** Codex takes no "max": it runs its strongest effort instead. */
const codexSafe = (e: Effort, provider: Provider): Effort => (e === 'max' && provider === 'codex' ? 'xhigh' : e);

/** The wait that lifts first; one that lifts by itself before one that waits for the user to change the limits. */
function soonest(gates: Gate[]): Gate {
  return gates.reduce((a, b) => (!a.manual !== !b.manual ? (a.manual ? b : a) : b.until < a.until ? b : a));
}

/** A reset time: the clock time today, with the weekday when it's further out. */
function fmtWhen(t: number): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return t - Date.now() < 20 * 3600_000 ? `at ${time}` : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}
