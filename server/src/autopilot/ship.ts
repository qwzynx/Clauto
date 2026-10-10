import type { BranchChange, CardFate, ChangesView, Project, ShipJob } from '../../../shared/types.ts';
import type { Autopilot } from './loop.ts';
import type { Ctx, TaskRow } from './task.ts';
import { runTests, stamp } from './task.ts';
import { isDir } from '../paths.ts';
import * as g from './git.ts';
import { reviewSummary } from '../../../shared/review.ts';
import { rememberReviewWork, recordPushedReview, type ReviewWork } from './report.ts';

/**
 * The review-and-push flow for a project, which works like a pull request: list the
 * finished clauto/* branches, then merge the chosen ones into the base branch (as a
 * linear history, without merge commits), run the tests and push the base branch.
 */
export class Shipper {
  private c: Ctx;
  private autopilot: Autopilot;
  private jobs = new Map<number, ShipJob>();
  private editing = new Set<number>();

  private hold(projectId: number) {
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

  /** A merge and push is in progress in some project. */
  get running(): boolean {
    return this.editing.size > 0 || [...this.jobs.values()].some((j) => j.state === 'running');
  }

  job(projectId: number): ShipJob | null {
    return this.jobs.get(projectId) ?? null;
  }

  /** Finished task branches not merged yet. Read from the DB, so it's cheap enough for every state push. */
  readyCount(projectId: number): number {
    // Related cards share a branch, which is ready only once all of them are.
    const r = this.c.db.sql
      .prepare(
        `SELECT COUNT(DISTINCT t.branch) - COUNT(DISTINCT CASE WHEN t.state NOT IN ('testing', 'done') THEN t.branch END) AS n
         FROM tasks t WHERE t.project_id = ? AND t.branch IS NOT NULL
         AND t.round = (SELECT MAX(round) FROM tasks WHERE project_id = t.project_id AND card_id = t.card_id)`,
      )
      .get(projectId) as { n: number };
    return r.n;
  }

  async changes(p: Project): Promise<ChangesView> {
    const job = this.job(p.id);
    const empty = (blocker: string): ChangesView => ({ base: p.pushBranch || p.baseBranch, startsFrom: null, remote: null, unpushed: [], branches: [], blocker, job });
    if (!isDir(p.dir)) return empty('Project folder does not exist.');
    if (!(await g.isRepo(p.dir))) return empty('Project folder is not a git repository.');

    const base = p.pushBranch || (await g.resolveBase(p.dir, p.baseBranch));
    const remote = await g.pushRemote(p.dir);
    const tracking = remote ? `refs/remotes/${remote}/${base}` : null;
    // Cards are compared against what the branch holds, or will hold once the merge creates it.
    let ref = base;
    let startsFrom: string | null = null;
    let unpushed: ChangesView['unpushed'] = [];
    if (!(await g.branchExists(p.dir, base))) {
      ref = await this.startPoint(p, base, remote);
      startsFrom = ref === tracking ? `${remote}/${base}` : ref;
    } else if (tracking) {
      unpushed = await g.commits(p.dir, (await g.refExists(p.dir, tracking)) ? `${tracking}..${base}` : base);
    }

    const tasks = this.tasksByBranch(p.id);
    const file = this.boardFile(p);
    const branches: (BranchChange & { order: number })[] = [];
    for (const branch of await g.taskBranches(p.dir)) {
      if ((await g.aheadCount(p.dir, ref, branch)) === 0) continue;
      const on = tasks.get(branch) ?? [];
      // The latest card ran the tests on everything the branch holds.
      const last = on.at(-1);
      const commits = await g.commits(p.dir, `${ref}..${branch}`);
      const files = await g.changedFiles(p.dir, ref, branch);
      const cards = on.map((t) => ({ cardId: t.card_id, title: t.title, lane: this.lane(file, t.card_id), summary: t.summary }));
      const wip = commits.some((c) => c.subject.startsWith('clauto(wip):'));
      branches.push({
        branch,
        cardId: on[0]?.card_id ?? null,
        title: on.map((t) => t.title).join(' + ') || branch,
        cards,
        lane: cards[0]?.lane ?? null,
        taskState: last?.state ?? null,
        summary: on.length > 1 ? null : (last?.summary ?? null),
        testsPassed: last?.tests_passed === 1 ? true : last?.tests_passed === 0 ? false : null,
        commits,
        files,
        added: files.reduce((n, f) => n + (f.added ?? 0), 0),
        removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
        wip,
        ready: on.length > 0 && on.every((t) => ['testing', 'done'].includes(t.state)) && !wip && cards.every((c) => c.lane?.toLowerCase() !== 'blocked'),
        order: on[0]?.created_at ?? Number.MAX_SAFE_INTEGER,
      });
    }
    branches.sort((a, b) => a.order - b.order);
    return { base, startsFrom, remote, unpushed, branches: branches.map(({ order: _o, ...b }) => b), blocker: await this.blocker(p), job };
  }

  /** What a push branch that doesn't exist here yet is created from: its remote copy, else the base branch. */
  private async startPoint(p: Project, branch: string, remote: string | null): Promise<string> {
    const tracking = `refs/remotes/${remote}/${branch}`;
    if (remote && (await g.refExists(p.dir, tracking))) return tracking;
    return g.resolveBase(p.dir, p.baseBranch);
  }

  /** Why the project can't be merged right now, or null. */
  private async blocker(p: Project): Promise<string | null> {
    if (this.job(p.id)?.state === 'running') return 'A merge is already running.';
    if (this.autopilot.busyIn(p.id)) return 'Autopilot is working in this project. Pause it or wait for the card to finish.';
    const prompt = this.c.db.sql.prepare("SELECT 1 FROM runs WHERE kind = 'prompt' AND project_id = ? AND status = 'running'").get(p.id);
    if (prompt && this.c.runner.activeCount > 0) return 'A prompt is running in this project.';
    const file = this.boardFile(p);
    const dirty = await g.dirtyFiles(p.dir, await g.ownPaths(p.dir, [file]));
    if (dirty.length) {
      const list = dirty.slice(0, 3).join(', ') + (dirty.length > 3 ? ` +${dirty.length - 3} more` : '');
      return `Uncommitted changes in the repo (${list}). Commit or stash them first.`;
    }
    return null;
  }

  /** Validate, then merge and push in the background. Progress arrives as 'ship' events. */
  async start(p: Project, selected: string[]): Promise<ShipJob> {
    // Hold first, then check: autopilot can't pick up a card in between.
    this.hold(p.id);
    try {
      const view = await this.changes(p);
      if (view.blocker) throw new Error(view.blocker);
      const branches = view.branches.filter((b) => selected.includes(b.branch));
      if (!branches.length && !(view.remote && view.unpushed.length)) throw new Error('Nothing to merge or push.');
      const job: ShipJob = { projectId: p.id, state: 'running', step: 'starting', startedAt: Date.now(), merged: [], conflicts: [], pushed: false, error: null };
      this.jobs.set(p.id, job);
      this.emit(job);
      void this.run(p, view, branches, job).finally(() => this.release(p.id));
      return job;
    } catch (e) {
      this.release(p.id);
      throw e;
    }
  }

  /**
   * Throw a card branch's work away instead of merging it. Its cards go back to This week for
   * another round, to the Backlog, or off the board. A copy pushed to the remote stays there.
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
    this.c.db.sql.prepare("UPDATE tasks SET state = 'discarded', updated_at = ? WHERE project_id = ? AND branch = ?").run(Date.now(), p.id, branch);
    const file = this.boardFile(p);
    if (!file) return;
    const what = `work discarded in review · ${b.commits.length} commit${b.commits.length === 1 ? '' : 's'} on ${branch}`;
    for (const card of b.cards) {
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
      if (!branches.length) throw new Error('Select at least one branch to discard.');
      const selected = [...new Set(branches)].map((branch) => {
        const b = view.branches.find((x) => x.branch === branch);
        if (!b) throw new Error(`The branch ${branch} is no longer waiting for review.`);
        return b;
      });
      const original = await g.currentBranch(p.dir).catch(() => null);
      try {
        await fn(selected);
      } finally {
        const now = await g.currentBranch(p.dir).catch(() => null);
        if (original && now !== original && (await g.branchExists(p.dir, original))) await g.checkout(p.dir, original).catch(() => {});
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
      try {
        if (branch !== view.base) await g.checkout(p.dir, view.base);
        await g.revertCommit(p.dir, commit.sha);
      } finally {
        if (branch !== view.base) await g.checkout(p.dir, branch === 'HEAD' ? original : branch);
      }
      return await this.changes(p);
    } finally {
      this.release(p.id);
    }
  }

  private async run(p: Project, view: ChangesView, branches: BranchChange[], job: ShipJob) {
    const dir = p.dir;
    const { base, remote } = view;
    const step = (s: string) => {
      job.step = s;
      this.emit(job);
    };
    const original = await g.currentBranch(dir).catch(() => base);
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

      const start = await g.revParse(dir, base);
      const work: ReviewWork[] = [];
      for (const b of branches) {
        step(`merging ${b.title}`);
        if (!(await g.isAncestor(dir, base, b.branch))) {
          // Replay the branch on top of the current base so the history stays linear.
          const r = await g.git(dir, ['rebase', '-q', base, b.branch]);
          if (r.code !== 0) {
            await g.git(dir, ['rebase', '--abort']);
            await g.checkout(dir, base);
            job.conflicts.push({ branch: b.branch, reason: `conflicts with changes already on ${base}` });
            continue;
          }
          await g.checkout(dir, base);
        }
        const before = await g.revParse(dir, base);
        await g.gitOk(dir, ['merge', '-q', '--ff-only', b.branch]);
        job.merged.push(b.branch);
        work.push({ head: await g.revParse(dir, base), items: reviewSummary([b]), commits: await g.commits(dir, `${before}..${base}`) });
      }

      if (job.merged.length && p.testCommand.trim()) {
        step('running tests on the merged result');
        const test = await runTests(dir, p.testCommand);
        if (!test.ok) {
          await g.gitOk(dir, ['reset', '-q', '--hard', start]);
          const last = test.output.trim().split('\n').slice(-3).join(' | ');
          job.merged = [];
          throw new Error(`Tests failed after merging, so nothing was pushed and ${base} is back where it was. ${last}`);
        }
      }

      rememberReviewWork(this.c.db, p.id, work);

      if (remote && (job.merged.length || view.unpushed.length)) {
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

      await this.finishCards(p, base, branches, job);
      step('finished');
      job.state = job.error ? 'error' : 'done';
    } catch (e) {
      job.state = 'error';
      job.error = (e as Error).message;
      if ((await g.currentBranch(dir).catch(() => base)) !== base) await g.checkout(dir, base).catch(() => {});
    }
    if (original !== base && (await g.branchExists(dir, original))) await g.checkout(dir, original).catch(() => {});
    this.emit(job);
    const what = `${job.merged.length} card${job.merged.length === 1 ? '' : 's'} merged${job.pushed ? ' and pushed' : ''}`;
    if (job.state === 'done') this.c.notifier.send('info', `${p.name}: ${what}`, job.conflicts.length ? `${job.conflicts.length} skipped because of conflicts` : '');
    else this.c.notifier.send('errors', `${p.name}: merge and push failed`, job.error ?? '');
  }

  /** Merged cards go to Done and their branches are deleted. */
  private async finishCards(p: Project, base: string, branches: BranchChange[], job: ShipJob) {
    const file = this.boardFile(p);
    const tasks = this.tasksByBranch(p.id);
    for (const name of job.merged) {
      const b = branches.find((x) => x.branch === name)!;
      for (const task of tasks.get(name) ?? []) this.c.db.sql.prepare("UPDATE tasks SET state = 'merged', updated_at = ? WHERE id = ?").run(Date.now(), task.id);
      await g.deleteBranch(p.dir, name).catch(() => {});
      if (!file) continue;
      const what = `merged into ${base}${job.pushed ? ' and pushed' : ''} · ${b.commits.length} commit${b.commits.length === 1 ? '' : 's'}`;
      const note = `${stamp()} · ${what}`;
      for (const card of b.cards) {
        try {
          const where = this.c.store.card(file, card.cardId);
          if (!where) continue;
          if (where.lane.toLowerCase() === 'done') {
            this.c.store.note(file, card.cardId, note);
            this.c.watcher.acknowledge(p.id, file);
            continue;
          }
          const { from } = this.c.store.move(file, card.cardId, 'Done', note);
          this.c.watcher.acknowledge(p.id, file);
          this.autopilot.tasks.logEvent({ projectId: p.id, cardId: card.cardId, title: card.title, fromLane: from, toLane: 'Done', actor: 'user', note: what, usagePct: null, model: null, effort: null, split: null });
        } catch {
          // the board may have moved on; the merge itself is done
        }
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

  private emit(job: ShipJob) {
    this.c.hub.send({ type: 'ship', job: { ...job, merged: [...job.merged], conflicts: [...job.conflicts] } });
  }
}
