import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { providerEfforts, type BranchChange, type CardFate, type ChangesView, type Choice, type CommitInfo, type ManualOverride, type MergeConflict, type Project, type RefineJob, type ShipJob } from '../../../shared/types.ts';
import type { Autopilot } from './loop.ts';
import type { Ctx, TaskRow } from './task.ts';
import type { ExecuteResult } from '../runner.ts';
import { ACTIVE_STATES, allowedToolsFor, completionProblem, GIT_WRITE_TOOLS, headTail, parsePlan, RESULT_SCHEMA, runProjectTests, SESSION_GONE, stamp, taskInstructions, taskPrompt, tryJson } from './task.ts';
import { isDir } from '../paths.ts';
import { presetOf } from '../usage/presets.ts';
import { added, providerSettings } from '../providers.ts';
import * as g from './git.ts';
import { reviewSummary } from '../../../shared/review.ts';
import { rememberReviewWork, recordPushedReview, type ReviewWork } from './report.ts';
import { baseOnly, CONFLICT_SCHEMA, conflictInstructions, conflictPrompt, conflictRung, countHunks, filesWithMarkers, strongerRung } from './resolve.ts';

/** A branch whose commits keep conflicting one after another this many times is left to the user. */
const MAX_CONFLICT_STOPS = 20;
/** How often a queued follow-up looks whether the project's checkout is free yet. */
const QUEUE_POLL_MS = 1000;
const AUTOPILOT_BUSY = 'Autopilot is working in this project. Pause it or wait for the card to finish.';
/** Without a remote, the most merged commits the review lists as still revertable. */
const MAX_LOCAL_COMMITS = 40;

/** The user cancelled the merge. */
class Cancelled extends Error {}

/**
 * What the last merge did, kept until something is pushed or committed on top of it, so it can be taken back
 * whole: the base branch goes back to `before`, each branch comes back at `tip`, and its cards return to review.
 */
interface UndoRecord {
  base: string;
  before: string;
  after: string;
  at: number;
  /** The review_work rows this merge wrote, by head. */
  heads: string[];
  branches: UndoBranch[];
}

interface UndoBranch {
  branch: string;
  /** Where the branch ended on the base branch once it was merged. */
  tip: string;
  /**
   * For a branch this merge replayed: where the base branch stood right before it (so `prev..tip` are its own
   * commits) and the branch as it was before the merge. A branch that was only swept up has neither.
   */
  prev?: string;
  orig?: string;
  tasks: { id: number; state: string }[];
  cards: { cardId: string; title: string; lane: string | null }[];
}

/** Where a merged branch stood: see UndoBranch. */
interface MergedAt {
  tip: string;
  prev: string;
  orig: string;
}

/** A follow-up that is waiting to run or running: nothing else may change the project's repo meanwhile. */
const live = (j: RefineJob | null): j is RefineJob => j?.state === 'queued' || j?.state === 'running';

/**
 * The review-and-push flow for a project, which works like a pull request: list the
 * finished clauto/* branches, then merge the chosen ones into the base branch (as a
 * linear history, without merge commits, so every card's own commits stay visible) and
 * run the tests. Pushing the base branch can be a step of its own, so the merged result
 * can be tried first.
 */
export class Shipper {
  private c: Ctx;
  private autopilot: Autopilot;
  private jobs = new Map<number, ShipJob>();
  private editing = new Set<number>();
  /** How a running merge is cancelled, until its result stands (see run). */
  private aborts = new Map<number, AbortController>();
  /** The latest follow-up prompt per project (see refine). */
  private refines = new Map<number, RefineJob>();
  /** Ends the wait of a queued follow-up before its next look at the checkout (see startWhenFree). */
  private wakeQueued = new Map<number, () => void>();

  private hold(projectId: number) {
    if (live(this.refineJob(projectId))) throw new Error('A follow-up prompt is running on a card. Wait for it or stop it first.');
    if (this.editing.has(projectId) || this.job(projectId)?.state === 'running') throw new Error('A review operation is already running.');
    this.editing.add(projectId);
    this.autopilot.hold(projectId);
  }

  private release(projectId: number) {
    this.editing.delete(projectId);
    this.autopilot.release(projectId);
  }

  constructor(ctx: Ctx, autopilot: Autopilot) {
    this.c = ctx;
    this.autopilot = autopilot;
  }

  /** A merge and push, or a follow-up prompt, is in progress in some project. */
  get running(): boolean {
    return this.editing.size > 0 || [...this.jobs.values()].some((j) => j.state === 'running') || [...this.refines.values()].some(live);
  }

  job(projectId: number): ShipJob | null {
    return this.jobs.get(projectId) ?? null;
  }

  refineJob(projectId: number): RefineJob | null {
    return this.refines.get(projectId) ?? null;
  }

  private conflicts(projectId: number): Record<string, MergeConflict> {
    return this.c.db.getMeta(`ship-conflicts:${projectId}`, {});
  }

  private saveConflict(projectId: number, branch: string, conflict: MergeConflict | null) {
    const saved = this.conflicts(projectId);
    if (conflict) saved[branch] = conflict;
    else delete saved[branch];
    this.c.db.setMeta(`ship-conflicts:${projectId}`, saved);
  }

  /** Count the finished branches that still have work visible in review, including merges made outside Clauto. */
  async readyCount(projectId: number): Promise<number> {
    const p = this.c.db.getProject(projectId);
    if (!p || !isDir(p.dir)) return 0;
    const tasks = this.tasksByBranch(projectId);
    if (![...tasks.values()].some((on) => on.every((t) => ['testing', 'done'].includes(t.state)))) return 0;
    try {
      const branches = await g.taskBranches(p.dir);
      if (!branches.length) return 0;
      const { ref } = await this.comparison(p);
      return (await this.reviewBranches(p, ref, branches)).filter((b) => b.ready).length;
    } catch {
      // An unavailable repository or comparison branch cannot offer work for review.
      return 0;
    }
  }

  /** `own`: the follow-up asking, which doesn't stand in its own way. */
  async changes(p: Project, own?: RefineJob): Promise<ChangesView> {
    const job = this.job(p.id);
    const refine = this.refineJob(p.id);
    const empty = (blocker: string): ChangesView => ({ base: p.pushBranch || p.baseBranch, startsFrom: null, remote: null, unpushed: [], undo: null, branches: [], blocker, refineBlocker: blocker, refineWait: null, job, refine });
    if (!isDir(p.dir)) return empty('Project folder does not exist.');
    if (!(await g.isRepo(p.dir))) return empty('Project folder is not a git repository.');

    const { base, remote, ref, startsFrom } = await this.comparison(p);
    const tracking = remote ? `refs/remotes/${remote}/${base}` : null;
    let unpushed: ChangesView['unpushed'] = [];
    if (!startsFrom && tracking) {
      unpushed = await g.commits(p.dir, (await g.refExists(p.dir, tracking)) ? `${tracking}..${base}` : base);
    } else if (!startsFrom && !remote) unpushed = await this.mergedHere(p, base);
    const last = startsFrom ? null : await this.undoable(p, base, remote);
    const undo = last ? { cards: last.branches.flatMap((b) => b.cards.map((c) => c.title)), commits: await g.aheadCount(p.dir, last.before, last.after), at: last.at } : null;

    const conflicts = this.conflicts(p.id);
    const branches: (BranchChange & { order: number })[] = [];
    for (const { branch, on, commits, cards, wip, ready, hold } of await this.reviewBranches(p, ref)) {
      // The latest card ran the tests on everything the branch holds.
      const last = on.at(-1);
      const files = await g.changedFiles(p.dir, ref, branch);
      branches.push({
        branch,
        cardId: on[0]?.card_id ?? null,
        title: on.map((t) => t.title).join(' + ') || branch,
        cards,
        lane: cards[0]?.lane ?? null,
        taskState: last?.state ?? null,
        refineChoice: last?.model ? { provider: last.provider, model: last.model, effort: (last.effort as Choice['effort']) ?? 'medium' } : null,
        conflict: conflicts[branch]?.base === base && !(await g.isAncestor(p.dir, ref, branch)) ? conflicts[branch] : null,
        summary: on.length > 1 ? null : (last?.summary ?? null),
        testsPassed: last?.tests_passed === 1 ? true : last?.tests_passed === 0 ? false : null,
        commits,
        files,
        added: files.reduce((n, f) => n + (f.added ?? 0), 0),
        removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
        wip,
        ready,
        hold,
        order: on[0]?.created_at ?? Number.MAX_SAFE_INTEGER,
      });
    }
    branches.sort((a, b) => a.order - b.order);
    return { base, startsFrom, remote, unpushed, undo, branches: branches.map(({ order: _o, ...b }) => b), ...(await this.blockers(p, own)), job, refine };
  }

  /**
   * Without a remote nothing is ever "not pushed yet": the commits Clauto merged that are still on the base
   * branch stand in for them, so a merged result can be tried and a commit reverted there too.
   */
  private async mergedHere(p: Project, base: string): Promise<CommitInfo[]> {
    const rows = this.c.db.sql.prepare('SELECT commits FROM review_work WHERE project_id = ? ORDER BY rowid DESC LIMIT 20').all(p.id) as { commits: string }[];
    const out: CommitInfo[] = [];
    for (const r of rows.reverse()) {
      for (const c of JSON.parse(r.commits) as CommitInfo[]) if (await g.isAncestor(p.dir, c.sha, base)) out.push(c);
    }
    return out.slice(-MAX_LOCAL_COMMITS);
  }

  /** The last merge, while taking it back loses nothing: the base branch still ends at it and it isn't on the remote. */
  private async undoable(p: Project, base: string, remote: string | null): Promise<UndoRecord | null> {
    const u = this.c.db.getMeta<UndoRecord | null>(`ship-undo:${p.id}`, null);
    if (!u || u.base !== base) return null;
    try {
      if ((await g.revParse(p.dir, base)) !== u.after) return null;
      const tracking = `refs/remotes/${remote}/${base}`;
      if (remote && (await g.refExists(p.dir, tracking)) && (await g.isAncestor(p.dir, u.after, tracking))) return null;
      return u;
    } catch {
      return null;
    }
  }

  /** The same comparison target for both the review list and its badge. */
  private async comparison(p: Project) {
    const base = p.pushBranch || (await g.resolveBase(p.dir, p.baseBranch));
    const remote = await g.pushRemote(p.dir);
    const exists = await g.branchExists(p.dir, base);
    const ref = exists ? base : await this.startPoint(p, base, remote);
    const startsFrom = exists ? null : ref === `refs/remotes/${remote}/${base}` ? `${remote}/${base}` : ref;
    return { base, remote, ref, startsFrom };
  }

  /** Reviewable work and readiness without the file diffs or merge blockers needed only by the dialog. */
  private async reviewBranches(p: Project, ref: string, names?: string[]) {
    const tasks = this.tasksByBranch(p.id);
    const file = this.boardFile(p);
    const branches = [];
    for (const branch of names ?? await g.taskBranches(p.dir)) {
      const commits = await g.commits(p.dir, `${ref}..${branch}`);
      if (!commits.length) continue;
      const on = tasks.get(branch) ?? [];
      const cards = on.map((t) => ({ cardId: t.card_id, title: t.title, lane: this.lane(file, t.card_id), summary: t.summary }));
      const wip = commits.some((c) => c.subject.startsWith('clauto(wip):'));
      // A card the user moved elsewhere (back to This week, say) isn't finished: merging would move it to Done.
      // One that is gone from the board doesn't stand in the way.
      const ready = on.length > 0 && on.every((t) => ['testing', 'done'].includes(t.state)) && !wip && cards.every((c) => c.lane === null || ['testing', 'done'].includes(c.lane.toLowerCase()));
      branches.push({ branch, on, commits, cards, wip, ready, hold: this.holdOf(on, cards, wip) });
    }
    return branches;
  }

  /**
   * Why a branch must not be merged yet, or null: merging moves its cards to Done, so unfinished work (a card
   * autopilot is on, a blocked or skipped one, work in progress) and a card the user took back have to wait.
   */
  private holdOf(on: TaskRow[], cards: { title: string; lane: string | null }[], wip: boolean): string | null {
    const active = on.find((t) => ACTIVE_STATES.includes(t.state));
    if (active) return `autopilot has not finished "${active.title}" yet`;
    const open = on.find((t) => t.state === 'blocked' || t.state === 'abandoned');
    if (open) return `"${open.title}" ${open.state === 'blocked' ? 'is blocked' : 'was set aside'}, so its work here is unfinished`;
    if (wip) return 'it holds work in progress from a round that did not finish';
    const moved = cards.find((c) => c.lane !== null && !['testing', 'done'].includes(c.lane.toLowerCase()));
    if (moved) return `"${moved.title}" is in ${moved.lane}, not in Testing or Done`;
    return null;
  }

  /** What a push branch that doesn't exist here yet is created from: its remote copy, else the base branch. */
  private async startPoint(p: Project, branch: string, remote: string | null): Promise<string> {
    const tracking = `refs/remotes/${remote}/${branch}`;
    if (remote && (await g.refExists(p.dir, tracking))) return tracking;
    return g.resolveBase(p.dir, p.baseBranch);
  }

  /**
   * Why the project can't be merged right now (`blocker`), why no follow-up can be sent (`refineBlocker`), and
   * what a follow-up sent now would wait for (`refineWait`). Autopilot's card or a prompt only make a follow-up
   * wait its turn, and a task set aside at its provider's limit (its edits parked on its own branch) doesn't hold
   * one up at all: refining a finished card never has to wait for autopilot to run out of work or usage.
   */
  private async blockers(p: Project, own?: RefineJob): Promise<Pick<ChangesView, 'blocker' | 'refineBlocker' | 'refineWait'>> {
    const refine = this.refineJob(p.id);
    const busy = this.job(p.id)?.state === 'running'
      ? 'A merge is already running.'
      : live(refine) && refine !== own ?`A follow-up prompt is ${refine.state === 'queued' ? 'waiting to run' : 'running'} on ${refine.branch}.` : null;
    if (busy) return { blocker: busy, refineBlocker: busy, refineWait: null };
    const user = this.checkoutUser(p.id);
    if (user) return { blocker: user.blocker, refineBlocker: null, refineWait: user.wait };
    const repo = await this.repoBlocker(p);
    return { blocker: this.autopilot.busyIn(p.id) ? AUTOPILOT_BUSY : repo, refineBlocker: repo, refineWait: null };
  }

  /** Who is working in the project's checkout right now: autopilot on a card, or a prompt. Null when no one is. */
  private checkoutUser(projectId: number): { blocker: string; wait: string } | null {
    const current = this.autopilot.status.current;
    if (this.autopilot.working && current?.projectId === projectId) return { blocker: AUTOPILOT_BUSY, wait: `autopilot to finish "${current.title}"` };
    const prompt = this.c.db.sql.prepare("SELECT 1 FROM runs WHERE kind = 'prompt' AND project_id = ? AND status = 'running'").get(projectId);
    if (prompt && this.c.runner.activeCount > 0) return { blocker: 'A prompt is running in this project.', wait: 'the prompt running in this project' };
    return null;
  }

  /** Why the repo itself can't be changed right now: a Git operation in progress or the user's own uncommitted changes. */
  private async repoBlocker(p: Project): Promise<string | null> {
    const operation = await g.gitOperation(p.dir);
    if (operation) return `A Git ${operation} is in progress. Finish or abort it in the repo, then refresh this review.`;
    const file = this.boardFile(p);
    const dirty = await g.dirtyFiles(p.dir, await g.ownPaths(p.dir, [file]));
    if (dirty.length) {
      const list = dirty.slice(0, 3).join(', ') + (dirty.length > 3 ? ` +${dirty.length - 3} more` : '');
      return `Uncommitted changes in the repo (${list}). Commit or stash them first.`;
    }
    return null;
  }

  /**
   * Validate, then merge in the background and, when `push` is set, push the base branch afterwards (with nothing
   * selected, only push). Progress arrives as 'ship' events.
   */
  async start(p: Project, selected: string[], push = true): Promise<ShipJob> {
    // Hold first, then check: autopilot can't pick up a card in between.
    this.hold(p.id);
    try {
      const view = await this.changes(p);
      if (view.blocker) throw new Error(view.blocker);
      const branches = view.branches.filter((b) => selected.includes(b.branch));
      if (!branches.length && !(push && view.remote && view.unpushed.length)) throw new Error(push ? 'Nothing to merge or push.' : 'Pick the cards to merge.');
      // Merging sends a branch's cards to Done: unfinished work never gets there by a stray tick or a stale page.
      const held = branches.find((b) => b.hold);
      if (held) throw new Error(`${held.title} can't be merged yet: ${held.hold}.`);
      const job: ShipJob = { projectId: p.id, state: 'running', step: 'starting', startedAt: Date.now(), push: push && !!view.remote, merged: [], resolved: [], conflicts: [], pushed: false, error: null, output: null };
      this.jobs.set(p.id, job);
      this.emit(job);
      const abort = new AbortController();
      this.aborts.set(p.id, abort);
      void this.run(p, view, branches, job, abort.signal).finally(() => {
        this.aborts.delete(p.id);
        this.release(p.id);
      });
      return job;
    } catch (e) {
      this.release(p.id);
      throw e;
    }
  }

  /**
   * Throw a card branch's work away instead of merging it. Its cards go back to This week for
   * another round, to the Backlog, or off the board. Pushed copies are deleted too.
   */
  async discard(p: Project, branch: string, fate: CardFate = 'backlog'): Promise<ChangesView> {
    return this.discardMany(p, [branch], fate);
  }

  /** Validate every selected branch before discarding any, holding autopilot for the whole batch. */
  async discardMany(p: Project, branches: string[], fate: CardFate = 'backlog'): Promise<ChangesView> {
    return this.editBranches(p, branches, async (selected) => {
      for (const b of selected) await this.discardWork(p, b, fate);
    });
  }

  private async discardWork(p: Project, b: BranchChange, fate: CardFate) {
    const branch = b.branch;
    if ((await g.currentBranch(p.dir).catch(() => null)) === branch) await g.checkout(p.dir, await g.resolveBase(p.dir, p.baseBranch));
    await g.discardBranch(p.dir, branch);
    this.saveConflict(p.id, branch, null);
    this.c.db.sql.prepare("UPDATE tasks SET state = 'discarded', updated_at = ? WHERE project_id = ? AND branch = ?").run(Date.now(), p.id, branch);
    const file = this.boardFile(p);
    if (!file) return;
    for (const card of b.cards) {
      // Every card on the branch goes with it: each note says which others it shared the branch with.
      const others = b.cards.filter((c) => c.cardId !== card.cardId).map((c) => `"${c.title}"`);
      const what = `work discarded in review · ${b.commits.length} commit${b.commits.length === 1 ? '' : 's'} on ${branch}${others.length ? ` (shared with ${others.join(', ')})` : ''}`;
      try {
        let from: string | null;
        const to = fate === 'requeue' ? 'This week' : fate === 'backlog' ? 'Backlog' : 'Deleted';
        if (fate === 'delete') from = this.c.store.remove(file, card.cardId);
        else from = this.c.store.card(file, card.cardId) ? this.c.store.move(file, card.cardId, to, `${stamp()} · ${what}`).from : null;
        this.c.watcher.acknowledge(p.id, file);
        if (from === null) continue;
        this.autopilot.tasks.logEvent({ projectId: p.id, cardId: card.cardId, title: card.title, fromLane: from, toLane: to, actor: 'user', note: what, usagePct: null, model: null, effort: null, split: null });
      } catch {
        // the board may have moved on; the branch is gone either way
      }
    }
  }

  /**
   * Prompt more on a finished card before merging it: the follow-up runs on the card's branch in the project
   * folder (autopilot held meanwhile), continuing the card's own session when it can. What the AI changes is
   * committed on the branch and the tests run again; the card stays where it is, ready to try again.
   * Returns at once with the run's id; progress arrives as 'refine' events and the run's own log.
   */
  async refine(p: Project, branch: string, prompt: string, manual: ManualOverride = {}): Promise<RefineJob> {
    const ask = prompt.trim();
    if (!ask) throw new Error('Say what to change.');
    // Held from here on, also while queued: autopilot starts no other card in the project, so the follow-up is next.
    this.hold(p.id);
    try {
      const view = await this.changes(p);
      if (view.refineBlocker) throw new Error(view.refineBlocker);
      // A mistake in the request is told now, not once the wait is over.
      this.followUpOn(p, view, branch, manual);
      const job: RefineJob = { projectId: p.id, branch, runId: 0, state: 'queued', step: '', startedAt: Date.now(), summary: null, testsPassed: null, commits: 0, error: null };
      const started = view.refineWait ? null : await this.launch(p, branch, ask, manual, job);
      if (started) {
        void started.finished.finally(() => this.release(p.id));
        return { ...job };
      }
      job.step = `waiting for ${view.refineWait ?? 'the project to be free'}`;
      this.refines.set(p.id, job);
      this.emit(job);
      void this.startWhenFree(p, branch, ask, manual, job).finally(() => this.release(p.id));
      return { ...job };
    } catch (e) {
      this.release(p.id);
      throw e;
    }
  }

  /** Stop a follow-up: a queued one is called off, a running one's run is stopped (what it changed is kept as work in progress). */
  stopRefine(projectId: number): boolean {
    const job = this.refineJob(projectId);
    if (job?.state === 'queued') {
      Object.assign(job, { state: 'error', step: 'finished', error: 'Cancelled before it started.' });
      this.emit(job);
      this.wakeQueued.get(projectId)?.();
      return true;
    }
    return job?.state === 'running' ? this.c.runner.stop(job.runId) : false;
  }

  /** The card a follow-up on `branch` continues and what it runs on, or why there is none. */
  private followUpOn(p: Project, view: ChangesView, branch: string, manual: ManualOverride): { task: TaskRow; choice: Choice } {
    const b = view.branches.find((x) => x.branch === branch);
    if (!b) throw new Error(`The branch ${branch} is no longer waiting for review.`);
    const on = this.tasksByBranch(p.id).get(branch) ?? [];
    if (on.some((t) => ACTIVE_STATES.includes(t.state))) throw new Error('Autopilot has not finished this card yet. Refine it once its work is done.');
    const task = on.at(-1);
    if (!task?.model) throw new Error('No card is on this branch to continue.');
    if (!added(this.c.settings(), task.provider)) throw new Error(`The card ran on ${task.provider}, which is no longer added. Add it again, or discard the work instead.`);
    const effort = manual.effort ?? (task.effort as Choice['effort']) ?? 'medium';
    if (!providerEfforts(task.provider).includes(effort)) throw new Error(`Effort ${effort} is not supported by ${task.provider}.`);
    const choice: Choice = {
      provider: task.provider,
      model: manual.model ?? task.model,
      effort,
      appendNote: '',
      complexity: task.size ?? 0.5,
      preset: presetOf(p.dial),
    };
    return { task, choice };
  }

  /** A queued follow-up starts once autopilot's card (or the prompt) in the project is done, unless it was called off first. */
  private async startWhenFree(p: Project, branch: string, ask: string, manual: ManualOverride, job: RefineJob): Promise<void> {
    try {
      while (job.state === 'queued') {
        const user = this.checkoutUser(p.id);
        if (!user) {
          // The project as it is now: its settings may have changed while the follow-up waited.
          const now = this.c.db.getProject(p.id);
          if (!now) throw new Error('The project was removed.');
          const started = await this.launch(now, branch, ask, manual, job);
          if (started) return await started.finished;
        } else if (job.step !== `waiting for ${user.wait}`) {
          job.step = `waiting for ${user.wait}`;
          this.emit(job);
        }
        // Calling it off ends the wait at once, so the project is free again right away.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, QUEUE_POLL_MS);
          this.wakeQueued.set(p.id, () => {
            clearTimeout(timer);
            resolve();
          });
        });
        this.wakeQueued.delete(p.id);
      }
    } catch (e) {
      if (job.state !== 'queued') return;
      Object.assign(job, { state: 'error', step: 'finished', error: (e as Error).message });
      this.emit(job);
      this.c.notifier.send('errors', `Follow-up on ${branch} didn't start`, `${p.name} · ${job.error}`, { project: p.name, path: `/projects/${p.id}` });
    }
  }

  /**
   * Check the branch out and start the follow-up run in the project folder. Resolves once it has started, with the
   * promise of it finishing; null when the checkout is taken again, so the follow-up has to wait.
   */
  private async launch(p: Project, branch: string, ask: string, manual: ManualOverride, job: RefineJob): Promise<{ finished: Promise<void> } | null> {
    const view = await this.changes(p, job);
    if (view.refineWait) return null;
    if (view.refineBlocker) throw new Error(view.refineBlocker);
    const { task, choice } = this.followUpOn(p, view, branch, manual);
    // Called off while the repo was being looked at.
    if (job.state !== 'queued') return { finished: Promise.resolve() };
    const file = this.boardFile(p);
    const original = await g.position(p.dir);
    await g.checkout(p.dir, branch);
    const card = file ? this.cardText(file, task) : task.title;
    const followUp = (fresh: boolean) =>
      [
        fresh ? `Earlier you worked on this card, and that work is committed on the branch you are on (see \`git log ${task.base ?? 'HEAD'}..HEAD\`).\n\nCard:\n${card}` : '',
        `The user reviewed your work on this card and asks for more changes:\n\n${ask}`,
        "Make these changes on top of what is already on the branch, and keep everything else the card asked for working. Then return status \"done\" with a one-sentence summary of what you changed this time, and propose commits for this round's changes only.",
      ].filter(Boolean).join('\n\n');
    const run = (fresh: boolean) =>
      this.c.runner.start({
        kind: 'task', projectId: p.id, taskId: task.id, choice, prompt: followUp(fresh), append: taskInstructions(p, choice), cwd: p.dir,
        allowedTools: allowedToolsFor(p), disallowedTools: GIT_WRITE_TOOLS, autoPermissions: p.autoPermissions, jsonSchema: RESULT_SCHEMA,
        resumeId: fresh ? null : task.session_id, env: p.env, estimate: null, features: null,
      });
    const first = run(!task.session_id);
    Object.assign(job, { runId: first.runId, state: 'running', step: 'AI is working', startedAt: Date.now() });
    this.refines.set(p.id, job);
    this.emit(job);
    return { finished: this.finishRefine(p, file, task, original, job, first.done, () => run(true)) };
  }

  /** The card as the AI was first given it, read from the board again; its title when the board can't be read. */
  private cardText(file: string, task: TaskRow): string {
    try {
      const where = this.c.store.card(file, task.card_id);
      if (where) return taskPrompt(where.card, providerSettings(this.c.settings(), task.provider).ladder, file).prompt;
    } catch {
      // an unreadable board falls back to the title
    }
    return task.title;
  }

  private async finishRefine(
    p: Project,
    file: string | null,
    task: TaskRow,
    original: string,
    job: RefineJob,
    done: Promise<ExecuteResult>,
    startOver: () => { runId: number; done: Promise<ExecuteResult> },
  ) {
    const step = (s: string) => {
      job.step = s;
      this.emit(job);
    };
    let finished = false;
    try {
      const own = await g.ownPaths(p.dir, [file]);
      let exec = await done;
      // The CLI no longer has the card's session: start a new one from the card, with the same request.
      if (!exec.result.ok && !exec.result.killed && task.session_id && SESSION_GONE.test(exec.result.error ?? '')) {
        const again = startOver();
        job.runId = again.runId;
        step('starting a new session');
        exec = await again.done;
      }
      const r = exec.result;
      const structured = r.structured ?? tryJson(r.text);
      // Only Claude's runs are counted in % on the task, as for autopilot's own runs.
      if (task.provider === 'claude' && exec.actual.window) this.c.db.sql.prepare('UPDATE tasks SET usage_pct = usage_pct + ?, updated_at = ? WHERE id = ?').run(exec.actual.window, Date.now(), task.id);
      if (r.sessionId) this.c.db.sql.prepare('UPDATE tasks SET session_id = ?, updated_at = ? WHERE id = ?').run(r.sessionId, Date.now(), task.id);
      const problem = completionProblem(structured);
      finished = r.ok && !problem;
      if (!finished) {
        job.error = r.killed
          ? 'Stopped.'
          : (r.error ?? problem ?? 'The run failed.').replace(/\s+/g, ' ').trim().slice(0, 300);
        // Whatever it changed before it stopped is kept as work in progress, which review lets you drop.
        step('keeping what changed');
        if ((await g.dirtyFiles(p.dir, own)).length && (await g.commitAll(p.dir, g.wipMessage(task.title, `follow-up: ${job.error}`, task.card_id), own, true))) job.commits = 1;
      } else {
        job.summary = String(structured?.summary || r.text.trim().split('\n')[0] || 'done').slice(0, 300);
        let tests = { ok: true, skipped: true };
        if (p.testCommand.trim()) {
          step('running tests');
          tests = await runProjectTests(p);
        }
        job.testsPassed = tests.skipped ? null : tests.ok;
        step('committing');
        const { shas } = await g.commitPlan(p.dir, parsePlan(structured?.commits) ?? [], `${g.subjectFrom(task.title)}\n\n${job.summary}`, `Card: ${task.card_id}`, own);
        job.commits = shas.length;
        // The tests ran on everything the branch now holds, so that is the result for every card on it.
        this.c.db.sql
          .prepare('UPDATE tasks SET tests_passed = ?, updated_at = ? WHERE id IN (SELECT MAX(id) FROM tasks WHERE project_id = ? AND branch = ? GROUP BY card_id)')
          .run(job.testsPassed === null ? null : job.testsPassed ? 1 : 0, Date.now(), p.id, job.branch);
        this.c.db.sql.prepare('UPDATE tasks SET summary = ?, updated_at = ? WHERE id = ?').run(`${task.summary ? `${task.summary} · ` : ''}then: ${job.summary}`.slice(0, 1000), Date.now(), task.id);
        if (job.testsPassed === false) job.error = 'The tests failed after this change. Prompt again to fix it, or drop the commit.';
      }
    } catch (e) {
      finished = false;
      job.error = e instanceof g.CommitRefused ? `The repository refused the commit: ${e.output.replace(/\s+/g, ' ').trim().slice(0, 300)}` : `Git error: ${(e as Error).message}`;
      // What could not be committed properly is still kept on the branch, as work in progress: never left loose in the checkout.
      try {
        const own = await g.ownPaths(p.dir, [file]);
        if ((await g.currentBranch(p.dir)) === job.branch && (await g.dirtyFiles(p.dir, own)).length && (await g.commitAll(p.dir, g.wipMessage(task.title, `follow-up: ${job.error}`, task.card_id), own, true))) job.commits += 1;
      } catch {
        // the review then says the repo has uncommitted changes
      }
    }
    if (file) {
      const tests = job.testsPassed === true ? ' · tests pass' : job.testsPassed === false ? ' · tests failed' : '';
      const what = finished ? `refined in review: ${job.summary}${tests} · ${job.commits} commit${job.commits === 1 ? '' : 's'}` : `follow-up in review didn't finish: ${job.error}`;
      try {
        this.c.store.note(file, task.card_id, `${stamp()} · ${what}`);
        this.c.watcher.acknowledge(p.id, file);
      } catch {
        // the board may have moved on; the work is on the branch either way
      }
    }
    await g.goBack(p.dir, original);
    job.state = finished && job.testsPassed !== false ? 'done' : 'error';
    job.step = 'finished';
    this.emit(job);
    if (job.state === 'done') this.c.notifier.send('testing', `Refined: ${task.title}`, `${p.name} · ${job.summary ?? ''}`, { project: p.name, path: `/projects/${p.id}` });
    else this.c.notifier.send('errors', `Follow-up on ${task.title} didn't finish`, `${p.name} · ${job.error ?? ''}`, { project: p.name, path: `/projects/${p.id}` });
  }

  /** Take one commit out of a card branch. Commits already on a remote are never rewritten. */
  async dropCommit(p: Project, branch: string, sha: string): Promise<ChangesView> {
    return this.editBranch(p, branch, async (b) => {
      const commit = b.commits.find((c) => c.sha === sha);
      if (!commit) throw new Error('That commit is no longer on the branch.');
      if (b.commits.length === 1) throw new Error('It is the only commit on the branch. Discard the card instead.');
      if (await g.onRemote(p.dir, sha)) throw new Error('That commit is already pushed, so it is left as it is.');
      if (!(await g.dropCommit(p.dir, branch, sha))) throw new Error('The commits after it build on it, so it can’t be taken out on its own.');
      // The tests ran on what the branch held before.
      this.c.db.sql.prepare('UPDATE tasks SET tests_passed = NULL, updated_at = ? WHERE project_id = ? AND branch = ?').run(Date.now(), p.id, branch);
      const file = this.boardFile(p);
      if (!file) return;
      for (const card of b.cards) {
        try {
          this.c.store.note(file, card.cardId, `${stamp()} · dropped commit ${sha} (${commit.subject}) in review`);
          this.c.watcher.acknowledge(p.id, file);
        } catch {
          // the board may have moved on; the commit is gone either way
        }
      }
    });
  }

  /** Run `fn` on a branch waiting for review while autopilot is held, then go back to where the repo was. */
  private async editBranch(p: Project, branch: string, fn: (b: BranchChange) => Promise<void>): Promise<ChangesView> {
    return this.editBranches(p, [branch], async (branches) => fn(branches[0]));
  }

  private async editBranches(p: Project, branches: string[], fn: (b: BranchChange[]) => Promise<void>): Promise<ChangesView> {
    this.hold(p.id);
    try {
      const view = await this.changes(p);
      if (view.blocker) throw new Error(view.blocker);
      if (!branches.length) throw new Error('Select at least one branch.');
      const selected = [...new Set(branches)].map((branch) => {
        const b = view.branches.find((x) => x.branch === branch);
        if (!b) throw new Error(`The branch ${branch} is no longer waiting for review.`);
        return b;
      });
      const original = await g.position(p.dir).catch(() => null);
      try {
        await fn(selected);
      } finally {
        await g.goBack(p.dir, original);
      }
      return await this.changes(p);
    } finally {
      this.release(p.id);
    }
  }

  /** Revert only a commit currently shown as unpushed on the configured destination branch. */
  async revertCommit(p: Project, sha: string): Promise<ChangesView> {
    this.hold(p.id);
    try {
      const view = await this.changes(p);
      if (view.blocker) throw new Error(view.blocker);
      const commit = view.unpushed.find((c) => c.sha === sha);
      if (!commit) throw new Error('That commit is no longer waiting to be pushed. Refresh the review.');
      const original = await g.revParse(p.dir, 'HEAD');
      const branch = await g.currentBranch(p.dir);
      const own = await g.ownPaths(p.dir, [this.boardFile(p)]);
      try {
        if (branch !== view.base) await g.checkout(p.dir, view.base);
        await g.revertCommit(p.dir, commit.sha, own);
      } finally {
        if (branch !== view.base) await g.checkout(p.dir, branch === 'HEAD' ? original : branch);
      }
      return await this.changes(p);
    } finally {
      this.release(p.id);
    }
  }

  /**
   * Stop a merge that is running: what it merged so far is taken back and the cards stay in review. False when
   * no merge runs, or its result already stands (the tests passed and it is pushing or tidying up).
   */
  cancel(projectId: number): boolean {
    const job = this.job(projectId);
    const abort = this.aborts.get(projectId);
    if (job?.state !== 'running' || !abort) return false;
    job.cancelling = true;
    this.emit(job);
    abort.abort();
    return true;
  }

  private async run(p: Project, view: ChangesView, branches: BranchChange[], job: ShipJob, signal: AbortSignal) {
    const dir = p.dir;
    const { base, remote } = view;
    const step = (s: string) => {
      job.step = s;
      this.emit(job);
    };
    const original = await g.position(dir).catch(() => base);
    const own = await g.ownPaths(dir, [this.boardFile(p)]).catch(() => [] as string[]);
    /** Where the base branch stood before anything was merged, once it is known. */
    let start: string | null = null;
    /** Each branch as it was before it was replayed onto the base branch. */
    const tips = new Map<string, string>();
    /** The merge stands: the tests passed on it (or there are none). Until then any failure puts everything back. */
    let settled = false;
    const stopIfCancelled = () => {
      if (signal.aborted) throw new Cancelled();
    };
    try {
      if (remote) {
        step(`fetching ${remote}/${base}`);
        const f = await g.git(dir, ['fetch', '-q', remote, base]);
        if (f.code !== 0 && !/couldn't find remote ref/i.test(f.err)) throw new Error(`Could not fetch from ${remote}: ${f.err || f.out}`);
      }
      if (!(await g.branchExists(dir, base))) {
        const from = await this.startPoint(p, base, remote);
        step(`creating ${base}`);
        await g.gitOk(dir, ['branch', '-q', '--no-track', base, from]);
      }
      if (original !== base) await g.checkout(dir, base);

      if (remote) {
        const tracking = `refs/remotes/${remote}/${base}`;
        if ((await g.refExists(dir, tracking)) && !(await g.isAncestor(dir, tracking, base))) {
          if (!(await g.isAncestor(dir, base, tracking))) {
            throw new Error(`${base} and ${remote}/${base} have diverged. Pull and sort that out in the repo first.`);
          }
          step(`updating ${base} from ${remote}`);
          await g.gitOk(dir, ['merge', '-q', '--ff-only', tracking]);
        }
      }

      start = await g.revParse(dir, base);
      const work: ReviewWork[] = [];
      const at = new Map<string, MergedAt>();
      /** What the AI did about each branch's conflicts, for its cards' notes. */
      const resolutions = new Map<string, string>();
      for (const b of branches) {
        stopIfCancelled();
        step(`merging ${b.title}`);
        tips.set(b.branch, await g.revParse(dir, b.branch));
        if (!(await g.isAncestor(dir, base, b.branch))) {
          const loose = new Set(await g.untrackedFiles(dir));
          // Replay the branch on top of the current base so the history stays linear.
          const r = await g.git(dir, [...g.AUTOSTASH, 'rebase', '-q', base, b.branch]);
          const first = r.code !== 0 ? await g.unmergedFiles(dir) : [];
          // A hook, permissions problem or other Git failure is not a merge conflict.
          if (r.code !== 0 && !first.length) throw new Error(`Could not rebase ${b.title} onto ${base}: ${r.err || r.out}`);
          const outcome = r.code !== 0 ? await this.resolveConflicts(p, b, base, step, signal) : null;
          if (outcome && !outcome.ok) {
            if (await g.gitOperation(dir)) await g.gitOk(dir, ['rebase', '--abort']);
            await g.checkout(dir, base);
            stopIfCancelled();
            const files = outcome.files.length ? outcome.files : first;
            // What the AI left lying around while it tried counts as uncommitted changes from here on: say whose they are.
            const left = (await g.untrackedFiles(dir).catch(() => [] as string[])).filter((f) => !loose.has(f));
            const litter = left.length ? ` The attempt left ${left.length === 1 ? 'a file' : 'files'} behind (${left.slice(0, 3).join(', ')}${left.length > 3 ? ` +${left.length - 3} more` : ''}): delete ${left.length === 1 ? 'it' : 'them'} before merging again.` : '';
            const reason = `${outcome.tried
              ? `Conflicts with changes already on ${base} that the AI could not resolve: ${outcome.why}`
              : `Conflicts with changes already on ${base}, which the AI did not get to resolve: ${outcome.why}`}${litter}`;
            const conflict: MergeConflict = { branch: b.branch, title: b.title, base, reason, files };
            this.saveConflict(p.id, b.branch, conflict);
            job.conflicts.push(conflict);
            this.emit(job);
            continue;
          }
          if (outcome?.ok) {
            job.resolved.push(b.branch);
            resolutions.set(b.branch, outcome.note);
          }
          await g.checkout(dir, base);
        }
        const before = await g.revParse(dir, base);
        await g.gitOk(dir, ['merge', '-q', '--ff-only', b.branch]);
        job.merged.push(b.branch);
        const head = await g.revParse(dir, base);
        at.set(b.branch, { tip: head, prev: before, orig: tips.get(b.branch)! });
        work.push({ head, items: reviewSummary([b]), commits: await g.commits(dir, `${before}..${base}`) });
      }

      stopIfCancelled();
      if (job.merged.length && p.testCommand.trim()) {
        step('running tests on the merged result');
        const test = await runProjectTests(p, signal);
        stopIfCancelled();
        if (!test.ok) {
          job.output = headTail(test.output, 1500, 4000);
          const last = test.output.trim().split('\n').slice(-3).join(' | ');
          throw new Error(`Tests failed after merging, so ${job.push ? 'nothing was pushed and ' : ''}${base} is back where it was. ${last}`);
        }
      }
      // From here on the merge stands and can no longer be cancelled.
      settled = true;
      this.aborts.delete(p.id);

      rememberReviewWork(this.c.db, p.id, work);

      if (remote && job.push && (job.merged.length || view.unpushed.length)) {
        const tracking = `refs/remotes/${remote}/${base}`;
        const commits = await g.commits(dir, (await g.refExists(dir, tracking)) ? `${tracking}..${base}` : base);
        const head = await g.revParse(dir, base);
        step(`pushing ${base} to ${remote}`);
        // Never with --force: if the remote moved on, the push fails and nothing is lost.
        const r = await g.git(dir, ['push', '-q', remote, base]);
        if (r.code === 0) {
          job.pushed = true;
          if (commits.length) recordPushedReview(this.c.db, p.id, { pushedAt: Date.now(), base, remote, head, commits });
        } else job.error = `Merged into ${base}, but the push failed: ${(r.err || r.out).split('\n').slice(-2).join(' ')}`;
      }

      const undone = await this.finishCards(p, base, branches, job, resolutions, at);
      // What was pushed can only be reverted; what wasn't can be taken back whole while nothing is put on top of it.
      const undo: UndoRecord | null = job.merged.length && !job.pushed ? { base, before: start, after: await g.revParse(dir, base), at: Date.now(), heads: work.map((w) => w.head), branches: undone } : null;
      if (undo || job.pushed) this.c.db.setMeta(`ship-undo:${p.id}`, undo);
      if (job.pushed && remote) await this.dropMergedRemoteCopies(p, remote);
      step('finished');
      job.state = job.error || job.conflicts.length ? 'error' : 'done';
    } catch (e) {
      const cancelled = e instanceof Cancelled || (!settled && signal.aborted);
      job.error = (e as Error).message;
      if (!settled) {
        // Nothing of a merge that failed or was cancelled before its tests passed is kept: no half-merged selection.
        const stuck = await this.rollback(dir, base, start, tips, own);
        const had = job.merged.length > 0;
        job.merged = [];
        job.resolved = [];
        for (const c of job.conflicts) this.saveConflict(p.id, c.branch, null);
        job.conflicts = [];
        if (cancelled) job.error = had ? `Cancelled. ${base} is back where it was and the cards are still waiting for review.` : 'Cancelled before anything was merged.';
        else if (had && !/is back where it was/.test(job.error)) job.error += ` Nothing was merged: ${base} is back where it was.`;
        if (stuck) job.error += ` Clauto could not put everything back (${stuck}); check the repo.`;
      } else if ((await g.currentBranch(dir).catch(() => base)) !== base) await g.checkout(dir, base).catch(() => {});
    }
    if (original !== base) await g.goBack(dir, original);
    job.cancelling = false;
    // Only now is it over: whoever waits for the job to end finds the repo already put back.
    if (job.state === 'running') job.state = 'error';
    this.emit(job);
    const what = `${job.merged.length} card${job.merged.length === 1 ? '' : 's'} merged${job.pushed ? ' and pushed' : ''}`;
    if (job.conflicts.length) this.c.notifier.send('errors', `${p.name}: merge conflicts need attention`, `${what}. ${job.conflicts.map((c) => c.title).join(', ')} could not be merged. Open Review & push and choose Resolve conflicts.${job.error ? ` ${job.error}` : ''}`, { project: p.name, path: `/projects/${p.id}` });
    else if (job.state === 'done') this.c.notifier.send('info', `${p.name}: ${what}`, '', { project: p.name, path: `/projects/${p.id}` });
    else if (!job.error?.startsWith('Cancelled')) this.c.notifier.send('errors', `${p.name}: ${job.push ? 'merge and push' : 'merge'} failed`, job.error ?? '', { project: p.name, path: `/projects/${p.id}` });
  }

  /**
   * Put the base branch, and every card branch this merge replayed, back where they were before it started.
   * Returns what could not be put back, or null.
   */
  private async rollback(dir: string, base: string, start: string | null, tips: Map<string, string>, own: string[]): Promise<string | null> {
    try {
      if ((await g.gitOperation(dir)) === 'rebase') await g.git(dir, ['rebase', '--abort']);
      // The base branch was never reached: there is nothing of ours to take back.
      if (!start) return null;
      if ((await g.currentBranch(dir)) !== base) await g.checkout(dir, base);
      if ((await g.revParse(dir, base)) !== start) await g.resetKeeping(dir, start, own);
      for (const [branch, tip] of tips) {
        if ((await g.branchExists(dir, branch)) && (await g.revParse(dir, branch)) !== tip) await g.gitOk(dir, ['update-ref', `refs/heads/${branch}`, tip]);
      }
      return null;
    } catch (e) {
      return (e as Error).message.replace(/\s+/g, ' ').trim().slice(0, 200);
    }
  }

  /**
   * Card branches Clauto pushed (with "Allow pushing") whose cards are merged: once the base branch itself is
   * pushed, their copies on the remote have nothing left to say and go. Best effort: one that can't be deleted stays.
   */
  private async dropMergedRemoteCopies(p: Project, remote: string) {
    try {
      const names = (await g.git(p.dir, ['for-each-ref', '--format=%(refname:lstrip=3)', `refs/remotes/${remote}/clauto/`])).out.split('\n').filter(Boolean);
      for (const branch of names) {
        if (await g.branchExists(p.dir, branch)) continue;
        const states = this.c.db.sql.prepare('SELECT DISTINCT state FROM tasks WHERE project_id = ? AND branch = ?').all(p.id, branch) as { state: string }[];
        if (!states.length || states.some((r) => r.state !== 'merged')) continue;
        await g.deleteRemoteCopy(p.dir, remote, branch).catch(() => {});
      }
    } catch {
      // nothing depends on it
    }
  }

  /**
   * Take the last merge back, whole: the base branch returns to where it was, the merged branches come back and
   * their cards return to review. Only while nothing was pushed or committed after it (see undoable).
   */
  async undoMerge(p: Project): Promise<ChangesView> {
    this.hold(p.id);
    try {
      const view = await this.changes(p);
      if (view.blocker) throw new Error(view.blocker);
      const u = await this.undoable(p, view.base, view.remote);
      if (!u) throw new Error('That merge can no longer be undone: something was pushed or committed after it. Revert its commits instead.');
      const original = await g.position(p.dir);
      const file = this.boardFile(p);
      const own = await g.ownPaths(p.dir, [file]);
      try {
        if ((await g.currentBranch(p.dir)) !== view.base) await g.checkout(p.dir, view.base);
        await g.resetKeeping(p.dir, u.before, own);
        for (const b of u.branches) {
          if (await g.branchExists(p.dir, b.branch)) continue;
          await g.gitOk(p.dir, ['branch', '-q', '--no-track', b.branch, b.tip]);
          await this.standAlone(p.dir, b, u.before);
        }
        if ((await g.currentBranch(p.dir)) !== view.base) await g.checkout(p.dir, view.base);
      } finally {
        await g.goBack(p.dir, original);
      }
      for (const b of u.branches) {
        for (const t of b.tasks) this.c.db.sql.prepare("UPDATE tasks SET state = ?, updated_at = ? WHERE id = ? AND state = 'merged'").run(t.state, Date.now(), t.id);
        if (!file) continue;
        const what = `merge undone · back in review on ${b.branch}`;
        for (const card of b.cards) {
          try {
            const where = this.c.store.card(file, card.cardId);
            if (!where) continue;
            // Only a card the merge itself moved to Done goes back; one that was already there keeps its place.
            if (where.lane.toLowerCase() === 'done' && card.lane && card.lane.toLowerCase() !== 'done') {
              const { from } = this.c.store.move(file, card.cardId, card.lane, `${stamp()} · ${what}`);
              this.autopilot.tasks.logEvent({ projectId: p.id, cardId: card.cardId, title: card.title, fromLane: from, toLane: card.lane, actor: 'user', note: what, usagePct: null, model: null, effort: null, split: null });
            } else this.c.store.note(file, card.cardId, `${stamp()} · ${what}`);
            this.c.watcher.acknowledge(p.id, file);
          } catch {
            // the board may have moved on; the branches are back either way
          }
        }
      }
      for (const head of u.heads) this.c.db.sql.prepare('DELETE FROM review_work WHERE project_id = ? AND head = ?').run(p.id, head);
      this.c.db.setMeta(`ship-undo:${p.id}`, null);
      // The finished job said "merged": it no longer is.
      this.jobs.delete(p.id);
      return await this.changes(p);
    } finally {
      this.release(p.id);
    }
  }

  /**
   * A branch merged after another one ends on top of that one's commits. Brought back like that, merging it
   * alone (after discarding the first, say) would bring the first card's work along. So it is put back on its
   * own: its commits replayed onto where the base branch stood before the merge, or, when they no longer apply
   * there, the branch as it was before the merge. If neither works it stays as it is, which loses nothing.
   */
  private async standAlone(dir: string, b: UndoBranch, before: string) {
    if (!b.prev || b.prev === before) return;
    try {
      const r = await g.git(dir, [...g.AUTOSTASH, 'rebase', '-q', '--onto', before, b.prev, b.branch]);
      if (r.code === 0) return;
      if (await g.gitOperation(dir)) await g.git(dir, ['rebase', '--abort']);
      if (b.orig && (await g.refExists(dir, `${b.orig}^{commit}`))) {
        if ((await g.currentBranch(dir)) === b.branch) await g.git(dir, ['checkout', '-q', '--detach']);
        await g.gitOk(dir, ['update-ref', `refs/heads/${b.branch}`, b.orig]);
      }
    } catch {
      // it stays on top of the earlier card's commits
    }
  }

  /** One file's changes on a card branch, against the branch it will be merged into. */
  async diff(p: Project, branch: string, file: string): Promise<{ diff: string; truncated: boolean }> {
    if (!branch.startsWith('clauto/')) throw new Error('branch must be a card branch');
    if (!(await g.branchExists(p.dir, branch))) throw new Error(`The branch ${branch} is gone. Refresh the review.`);
    const { ref } = await this.comparison(p);
    return g.fileDiff(p.dir, ref, branch, file);
  }

  /** A commit's message as its author wrote it, without the `Card:` line Clauto adds. */
  async commitText(p: Project, sha: string): Promise<string> {
    const text = await g.commitMessage(p.dir, sha);
    return text.split('\n').filter((l) => !/^Card: \S+$/.test(l.trim())).join('\n').trim();
  }

  /** Change the message of a commit on a card branch. Commits already on a remote are never rewritten. */
  async reword(p: Project, branch: string, sha: string, message: string): Promise<ChangesView> {
    return this.editBranch(p, branch, async (b) => {
      if (!b.commits.some((c) => c.sha === sha)) throw new Error('That commit is no longer on the branch.');
      if (await g.onRemote(p.dir, sha)) throw new Error('That commit is already pushed, so it is left as it is.');
      await g.rewordCommit(p.dir, branch, sha, message);
    });
  }

  /**
   * Finish a rebase of `b` onto `base` that stopped on conflicts, with no one at the keyboard: README files keep
   * the base branch's side (card work never changes them), the AI merges the rest on a cheap but capable model
   * (see conflictRung), one stronger retry when markers are left, and the rebase goes on commit by commit. On
   * failure the rebase is left for the caller to abort, with the files that were still in conflict.
   */
  private async resolveConflicts(p: Project, b: BranchChange, base: string, step: (s: string) => void, signal?: AbortSignal): Promise<{ ok: true; note: string } | { ok: false; why: string; files: string[]; tried: boolean }> {
    const dir = p.dir;
    const root = await g.topLevel(dir);
    const own = await g.ownPaths(dir, [this.boardFile(p)]);
    const settings = this.c.settings();
    const on = this.tasksByBranch(p.id).get(b.branch) ?? [];
    const task = on.at(-1);
    const provider = task && added(settings, task.provider) ? task.provider : settings.providers[0];
    if (!provider) return { ok: false, tried: false, why: 'no provider is added to run the AI on', files: await g.unmergedFiles(dir) };
    const ps = providerSettings(settings, provider);
    const efforts = providerEfforts(provider);
    const used = new Set<string>();
    /** An AI run got as far as answering: a failure after that is the AI's, not a limit, an outage or a cancel. */
    let tried = false;
    let readmes = 0;
    for (let stop = 0; stop < MAX_CONFLICT_STOPS; stop++) {
      const unmerged = await g.unmergedFiles(dir);
      if (unmerged.length) {
        const { keepBase, forAi } = baseOnly(unmerged);
        for (const f of keepBase) {
          // During a rebase "ours" is the base branch; a README the card deleted or the base never had goes.
          if ((await g.git(root, ['--literal-pathspecs', 'checkout', '--ours', '--', f])).code === 0) await g.gitOk(root, ['--literal-pathspecs', 'add', '--', f]);
          else await g.git(root, ['--literal-pathspecs', 'rm', '-q', '-f', '--', f]);
          readmes++;
        }
        if (forAi.length) {
          let rung = conflictRung(ps.ladder, ps.range, efforts, forAi.length, countHunks(root, forAi));
          const commit = (await g.git(root, ['log', '-1', '--format=%h %s', 'REBASE_HEAD'])).out || 'unknown';
          let problem = '';
          for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt) rung = strongerRung(ps.ladder, ps.range, efforts, rung);
            used.add(`${rung.model} ${rung.effort}`);
            step(`resolving conflicts in ${b.title} with ${rung.model} at ${rung.effort} effort`);
            const choice: Choice = { provider, model: rung.model, effort: rung.effort, appendNote: '', complexity: 0.5, preset: presetOf(p.dial) };
            const prompt = conflictPrompt({ branch: b.branch, base, cards: b.cards.map((c) => ({ title: c.title, summary: c.summary ?? null })), commit, files: forAi });
            const exec = await this.c.runner.run({
              kind: 'task', projectId: p.id, taskId: task?.id ?? null, choice,
              prompt: attempt ? `${prompt}\n\nAn earlier attempt left this unresolved: ${problem}` : prompt,
              append: conflictInstructions(p), cwd: dir,
              allowedTools: allowedToolsFor(p), disallowedTools: GIT_WRITE_TOOLS, autoPermissions: p.autoPermissions, jsonSchema: CONFLICT_SCHEMA, env: p.env,
              estimate: null, features: null, signal,
            });
            const r = exec.result;
            if (!r.killed && !r.rateLimited && !r.unavailable) tried = true;
            if (task && provider === 'claude' && exec.actual.window) this.c.db.sql.prepare('UPDATE tasks SET usage_pct = usage_pct + ?, updated_at = ? WHERE id = ?').run(exec.actual.window, Date.now(), task.id);
            const structured = r.structured ?? tryJson(r.text);
            const left = filesWithMarkers(root, forAi);
            if (r.ok && structured?.status === 'resolved' && !left.length) {
              problem = '';
              break;
            }
            problem = !r.ok
              ? (r.error ?? 'the run failed')
              : structured?.status !== 'resolved' ? String(structured?.summary || 'the AI reported the conflicts unresolved') : `conflict markers are left in ${left.join(', ')}`;
            problem = problem.replace(/\s+/g, ' ').trim().slice(0, 300);
            // Waiting out a limit or an outage is not worth holding the merge for: the user can retry.
            if (r.killed || r.rateLimited || r.unavailable) break;
          }
          if (problem) return { ok: false, tried, why: problem, files: unmerged };
        }
        // Whatever the AI did to README files beyond the conflicts is undone: back to the index's version, or gone when it made a new one.
        for (const f of (await g.dirtyFiles(root, own)).filter(g.isProtected)) {
          if ((await g.git(root, ['--literal-pathspecs', 'checkout', '--', f])).code === 0) continue;
          if ((await g.git(root, ['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', f])).code !== 0) rmSync(join(root, f), { force: true });
        }
        await g.gitOk(root, ['add', '-A']);
        for (const f of own) await g.git(root, ['--literal-pathspecs', 'reset', '-q', '--', f]);
      }
      const c = await g.git(root, ['-c', 'core.editor=true', 'rebase', '--continue']);
      if (c.code !== 0 && !(await g.unmergedFiles(dir)).length) {
        // The resolution left nothing of this commit (the base already had it): drop it and go on.
        const empty = (await g.git(root, ['diff', '--cached', '--quiet'])).code === 0;
        const skip = empty ? await g.git(root, ['rebase', '--skip']) : c;
        if (skip.code !== 0 && !(await g.unmergedFiles(dir)).length) return { ok: false, tried, why: `git could not continue the rebase: ${(skip.err || skip.out).split('\n').slice(-2).join(' ')}`, files: unmerged };
      }
      if (!(await g.gitOperation(dir))) {
        const how = [used.size ? `conflicts resolved by AI (${[...used].join(', then ')})` : '', readmes ? 'README kept as on the base branch' : ''].filter(Boolean).join(' · ');
        return { ok: true, note: how || 'conflicts resolved' };
      }
    }
    return { ok: false, tried, why: `more than ${MAX_CONFLICT_STOPS} card commits conflicted`, files: await g.unmergedFiles(dir) };
  }

  /**
   * Merged cards go to Done and their branches are deleted. `heads`: where each merged branch ended on the base
   * branch. Returns what an undo of this merge has to bring back (see UndoRecord).
   */
  private async finishCards(p: Project, base: string, branches: BranchChange[], job: ShipJob, resolutions: Map<string, string>, heads: Map<string, MergedAt>): Promise<UndoBranch[]> {
    const file = this.boardFile(p);
    const tasks = this.tasksByBranch(p.id);
    const undo: UndoBranch[] = [];
    for (const name of job.merged) {
      const b = branches.find((x) => x.branch === name)!;
      const on = tasks.get(name) ?? [];
      const where = heads.get(name);
      if (where) undo.push({ branch: name, ...where, tasks: on.map((t) => ({ id: t.id, state: t.state })), cards: b.cards.map((c) => ({ cardId: c.cardId, title: c.title, lane: c.lane })) });
      for (const task of on) this.c.db.sql.prepare("UPDATE tasks SET state = 'merged', updated_at = ? WHERE id = ?").run(Date.now(), task.id);
      // Not `branch -d`: that asks the branch's upstream, and a branch Clauto pushed before replaying it never matches its old copy.
      await g.deleteMergedBranch(p.dir, name, base).catch(() => {});
      this.saveConflict(p.id, name, null);
      if (!file) continue;
      const resolved = resolutions.get(name);
      const what = `merged into ${base}${job.pushed ? ' and pushed' : ''} · ${b.commits.length} commit${b.commits.length === 1 ? '' : 's'}${resolved ? ` · ${resolved}` : ''}`;
      this.cardsDone(p, file, b.cards, what);
    }
    if (job.merged.length) undo.push(...(await this.sweepMerged(p, base, file, job)));
    return undo;
  }

  /**
   * A card that went on after another, on a branch of its own (see TaskRunner.block), carries the earlier card's
   * commits: merging it merges those too, which leaves the earlier branch with nothing of its own. It is cleaned
   * up like a merged branch, so its card doesn't wait in Testing for a review that has nothing left to show.
   */
  private async sweepMerged(p: Project, base: string, file: string | null, job: ShipJob): Promise<UndoBranch[]> {
    const tasks = this.tasksByBranch(p.id);
    const undo: UndoBranch[] = [];
    for (const branch of await g.taskBranches(p.dir)) {
      const on = tasks.get(branch) ?? [];
      if (job.merged.includes(branch) || !on.length || on.some((t) => !['testing', 'done'].includes(t.state))) continue;
      if (await g.aheadCount(p.dir, base, branch)) continue;
      undo.push({ branch, tip: await g.revParse(p.dir, branch), tasks: on.map((t) => ({ id: t.id, state: t.state })), cards: on.map((t) => ({ cardId: t.card_id, title: t.title, lane: this.lane(file, t.card_id) })) });
      for (const task of on) this.c.db.sql.prepare("UPDATE tasks SET state = 'merged', updated_at = ? WHERE id = ?").run(Date.now(), task.id);
      await g.deleteMergedBranch(p.dir, branch, base).catch(() => {});
      this.saveConflict(p.id, branch, null);
      if (file) this.cardsDone(p, file, on.map((t) => ({ cardId: t.card_id, title: t.title })), `merged into ${base}${job.pushed ? ' and pushed' : ''} · along with a later card's branch (${branch} had nothing left of its own)`, true);
    }
    return undo;
  }

  /** Move merged cards to Done with the note; one already there only gets the note. `onlyTesting`: leave cards the user moved elsewhere where they are. */
  private cardsDone(p: Project, file: string, cards: { cardId: string; title: string }[], what: string, onlyTesting = false) {
    const note = `${stamp()} · ${what}`;
    for (const card of cards) {
      try {
        const where = this.c.store.card(file, card.cardId);
        if (!where) continue;
        const lane = where.lane.toLowerCase();
        if (lane === 'done') {
          this.c.store.note(file, card.cardId, note);
          this.c.watcher.acknowledge(p.id, file);
          continue;
        }
        if (onlyTesting && lane !== 'testing') continue;
        const { from } = this.c.store.move(file, card.cardId, 'Done', note);
        this.c.watcher.acknowledge(p.id, file);
        this.autopilot.tasks.logEvent({ projectId: p.id, cardId: card.cardId, title: card.title, fromLane: from, toLane: 'Done', actor: 'user', note: what, usagePct: null, model: null, effort: null, split: null });
      } catch {
        // the board may have moved on; the merge itself is done
      }
    }
  }

  /** The cards on each branch (their latest rounds), oldest first: more than one when related cards share it. */
  private tasksByBranch(projectId: number): Map<string, TaskRow[]> {
    const map = new Map<string, TaskRow[]>();
    for (const t of this.autopilot.tasks.onBranches(projectId)) map.set(t.branch!, [...(map.get(t.branch!) ?? []), t]);
    return map;
  }

  private lane(file: string | null, cardId: string): string | null {
    if (!file) return null;
    try {
      return this.c.store.card(file, cardId)?.lane ?? null;
    } catch {
      return null;
    }
  }

  private boardFile(p: Project): string | null {
    return this.autopilot.tasks.boardFile(p);
  }

  private emit(job: ShipJob | RefineJob) {
    if ('runId' in job) this.c.hub.send({ type: 'refine', job: { ...job } });
    else this.c.hub.send({ type: 'ship', job: { ...job, merged: [...job.merged], resolved: [...job.resolved], conflicts: [...job.conflicts] } });
  }
}
