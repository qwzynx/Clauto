import { AUTOPILOT_EFFORTS, PROVIDER_NAMES, type AutopilotEffort, type AutopilotStatus, type Choice, type Project, type Provider } from '../../../shared/types.ts';
import type { Ctx, Outcome, TaskRow } from './task.ts';
import { TaskRunner, taskPrompt, taskProvider, fmtPct } from './task.ts';
import { projectProvider, providerSettings, otherProvider, unknownEstimate } from '../providers.ts';
import { IdeaKeeper, IDEA_LANE } from './ideas.ts';
import { inActiveHours, nextActiveStart, nextMidnight } from './hours.ts';
import { WEEKDAYS, weekCapToday, weekdayIndex } from '../../../shared/limits.ts';
import { cardComplexity, choose, isAuto, tagOverride, type Tag } from '../usage/presets.ts';
import { features } from '../usage/estimator.ts';
import { lean, LEAN } from '../usage/lean.ts';
import { resolveBoardFile, isDir } from '../paths.ts';
import { dataDir } from '../db.ts';
import { WINDOW_MS } from '../usage/limits.ts';
import { fetchClaudeUsage } from '../claude/usage-api.ts';
import { existsSync } from 'node:fs';
import { isRepo, hasIdentity, NO_IDENTITY, dirtyFiles, ownPaths, currentBranch } from './git.ts';

const IDLE_POLL_MS = 60_000;
/** Long waits are re-checked against the clock this often: timers stall while the computer sleeps, reset times don't. */
const CLOCK_CHECK_MS = 60_000;
/** After an outage the first check comes this soon, then the wait doubles up to the probe interval. */
const OUTAGE_FIRST_CHECK_MS = 60_000;
/** Without Claude's usage report, limits older than this are checked with a prompt before work starts. */
const USAGE_FRESH_MS = 5 * 60_000;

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
  private busy = false;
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
  onChange: (s: AutopilotStatus) => void = () => {};

  constructor(ctx: Ctx) {
    this.c = ctx;
    this.tasks = new TaskRunner(ctx);
    this.ideas = new IdeaKeeper(ctx, this.tasks);
    const enabled = ctx.db.getMeta<boolean>('autopilotEnabled', false);
    this.paused = !enabled && ctx.db.getMeta<boolean>('autopilotPaused', false);
    const mode = enabled ? 'idle' : this.paused ? 'paused' : 'off';
    const saved = ctx.db.getMeta<AutopilotEffort>('autopilotEffort', 'auto');
    const effort = AUTOPILOT_EFFORTS.includes(saved) ? saved : 'auto';
    this.status = { enabled, mode, reason: enabled ? 'starting' : this.paused ? 'paused' : 'stopped', nextWakeAt: null, current: null, effort };
    this.tasks.onStep = (t, step) => {
      this.set({
        mode: this.status.enabled ? 'working' : this.paused ? 'paused' : 'pausing',
        reason: step,
        current: { taskId: t.id, projectId: t.project_id, title: t.title, step, startedAt: this.status.current?.startedAt ?? Date.now() },
      });
    };
  }

  /** Called once at boot: continue where we stopped (an unfinished task is resumed first). */
  boot() {
    if (this.status.enabled) this.wake(1500);
    else this.rest();
  }

  /** Start, or resume after a pause: an unfinished task continues first. */
  start() {
    this.pauseAfter = false;
    this.setPaused(false);
    // Starting again is a good moment to see whether Claude is back.
    for (const provider of ['claude', 'codex'] as const) {
      const down = this.down(provider);
      if (down) this.c.db.setMeta(provider === 'claude' ? 'providerDown' : 'providerDown:codex', { ...down, nextCheckAt: Date.now() });
    }
    this.c.db.setMeta('autopilotEnabled', true);
    this.set({ enabled: true, mode: this.busy ? 'working' : 'idle', reason: this.busy ? this.status.reason : 'starting' });
    // A paused run that is still winding down wakes autopilot itself when it ends.
    if (!this.busy) this.wake();
  }

  /** Stop what is running right away without failing it: the task stays unfinished and continues on start. */
  pause() {
    this.pauseAfter = false;
    this.setPaused(true);
    this.c.db.setMeta('autopilotEnabled', false);
    this.clearTimer();
    this.set({ enabled: false, mode: 'paused', reason: 'paused', nextWakeAt: null });
    if (this.busy) this.abort?.abort('pause');
    else this.rest();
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
      this.abort?.abort('stop');
      return;
    }
    this.set({ enabled: false });
    const task = this.tasks.pending();
    const p = task && this.c.db.getProject(task.project_id);
    const file = p && this.boardFile(p);
    if (task && p && file) await this.tasks.block(p, file, task, 'Stopped by user.');
    this.rest();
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
        current: task ? { taskId: task.id, projectId: task.project_id, title: task.title, step: 'paused', startedAt: task.created_at } : null,
      });
    } else {
      this.set({ mode: 'off', reason: task ? 'an interrupted task will resume when autopilot starts' : 'stopped', nextWakeAt: null, current: null });
    }
  }

  /** Applies from the next card on; a running task keeps the model it started with. */
  setEffort(effort: AutopilotEffort) {
    this.c.db.setMeta('autopilotEffort', effort);
    this.set({ effort });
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
    return (this.busy && this.status.current?.projectId === projectId) || this.tasks.pending()?.project_id === projectId;
  }

  drain() {
    this.draining = true;
  }

  /** A task is running. */
  get working(): boolean {
    return this.busy;
  }

  wake(delay = 0) {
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
    this.status = { ...this.status, ...patch };
    this.onChange(this.status);
  }

  private sleepUntil(t: number, reason: string) {
    const at = Math.max(Date.now() + 5000, t);
    this.set({ mode: 'waiting', reason, nextWakeAt: at, current: null });
    this.wake(at - Date.now());
  }

  private async tick() {
    if (this.busy || this.draining) return;
    if (!this.status.enabled) return this.rest();
    const settings = this.c.settings();
    if (!inActiveHours(settings.activeHours)) {
      return this.sleepUntil(nextActiveStart(settings.activeHours), `outside active hours (${settings.activeHours.start}–${settings.activeHours.end})`);
    }

    // 1. An unfinished task always goes first, so nothing is ever started twice.
    const pending = this.tasks.pending();
    if (pending) {
      if (this.held.has(pending.project_id)) return this.sleepUntil(Date.now() + 5000, 'waiting for a merge to finish');
      const provider = taskProvider(pending);
      let gate = this.gate(0, provider);
      if (!gate) {
        await this.checkUsage(provider);
        // Paused or stopped while the limits were being read.
        if (!this.status.enabled) return this.rest();
        gate = this.gate(0, provider);
      }
      if (gate) return this.sleepUntil(gate.until, gate.reason);
      return this.runExclusive(() => this.tasks.resume(pending, this.abort!.signal), pending);
    }

    // 2. Otherwise the top card of This week, projects in priority order.
    let earliest = Date.now() + IDLE_POLL_MS;
    const reasons: string[] = [];
    let checked = false;
    for (const p of this.c.db.listProjects()) {
      if (!p.enabled || this.held.has(p.id)) continue;
      const file = this.boardFile(p);
      if (!file) {
        reasons.push(`${p.name}: board not found`);
        continue;
      }
      if (!isDir(p.dir)) {
        reasons.push(`${p.name}: project folder missing`);
        continue;
      }
      // Repo problems belong to the project, not to a card: skip it instead of blocking cards one by one.
      const problem = await this.preflight(p, file);
      // A merge may have started while the repo was being checked.
      if (this.held.has(p.id)) continue;
      if (problem) {
        reasons.push(`${p.name}: ${problem}`);
        const key = `${p.id}:${problem}`;
        if (!this.warned.has(key)) {
          this.warned.add(key);
          this.c.notifier.send('errors', `${p.name} is on hold`, problem);
        }
        continue;
      }
      for (const k of [...this.warned]) if (k.startsWith(`${p.id}:`)) this.warned.delete(k);

      const provider = projectProvider(p);
      const preGate = this.gate(0, provider) ?? (p.provider === 'both' ? this.gate(0, otherProvider(provider)) : null);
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

      const { prompt, tag } = taskPrompt(card, providerSettings(settings, provider).ladder, file);
      const choice = this.choiceFor(p, prompt, tag);
      const est = provider === 'codex' ? unknownEstimate() : this.c.estimator.estimate(features(prompt, choice, 'task', p.id), choice.model);
      // About to start work: first make sure the limits are current (this also confirms a reset that just passed).
      if (!checked || provider === 'codex' || p.provider === 'both') {
        checked = true;
        await this.checkUsage(provider);
        if (p.provider === 'both') await this.checkUsage(otherProvider(provider));
        if (!this.status.enabled) return this.rest();
        if (this.held.has(p.id)) continue;
      }
      const gate = this.gate(est.window?.hi ?? 0, provider) ?? (p.provider === 'both' ? this.gate(0, otherProvider(provider)) : null);
      if (gate) {
        reasons.push(`${p.name}: ${gate.reason}`);
        earliest = Math.min(earliest, gate.until);
        continue;
      }
      // The Icebox gets its ideas first. After one attempt the card goes ahead even if it fell short,
      // so a run that returns no usable ideas can't hold up the board; a limit or outage waits and tries again.
      if (!this.ideasTried.has(p.id) && this.ideas.missing(p, file) > 0) {
        const step = `adding ideas to the ${IDEA_LANE}`;
        this.set({ mode: 'working', reason: step, current: { taskId: 0, projectId: p.id, title: `${p.name} ${IDEA_LANE}`, step, startedAt: Date.now() } });
        return this.runExclusive(async () => {
          const outcome = await this.ideas.fill(p, file, this.abort!.signal);
          if (outcome === 'finished' || outcome === 'blocked') this.ideasTried.add(p.id);
          return outcome;
        }, undefined, provider);
      }
      this.ideasTried.delete(p.id);
      this.set({ current: { taskId: 0, projectId: p.id, title: card.title, step: 'starting', startedAt: Date.now() } });
      return this.runExclusive(() => this.tasks.start(p, file, card, choice, est, this.abort!.signal), undefined, provider);
    }

    // Held back by a limit (budget, cap, reset) rather than simply having nothing to do.
    const waiting = reasons.length > 0;
    this.set({
      mode: waiting ? 'waiting' : 'idle',
      reason: reasons[0] ?? 'no cards in This week',
      nextWakeAt: earliest,
      current: null,
    });
    this.wake(Math.max(5000, earliest - Date.now()));
  }

  private async preflight(p: Project, file: string): Promise<string | null> {
    try {
      if (!(await isRepo(p.dir))) return 'project folder is not a git repository';
      if (!(await hasIdentity(p.dir))) return NO_IDENTITY;
      const dirty = await dirtyFiles(p.dir, ownPaths(p.dir, [file]));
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
   * First what Auto runs the card on: a card's tag wins over the project's pinned model and effort,
   * which win over the project's dial sizing the card up. The autopilot effort then spends less or
   * more than that on the same card (see lean), keeping a pinned or tagged model. A tag that names
   * its effort always runs as written.
   */
  choiceFor(p: Project, prompt: string, tag: Tag | null): Choice {
    const provider = projectProvider(p);
    const settings = providerSettings(this.c.settings(), provider);
    const auto = isAuto(p.dial);
    const cx = cardComplexity(prompt);
    const manual = tag ? tagOverride(settings.ladder, tag, p.dial, cx, auto) : { model: p.model || undefined, effort: p.effort };
    const base = { ...choose(settings, p.dial, prompt, manual, auto, cx), provider };
    const effort = this.status.effort;
    if (effort === 'auto' || tag?.effort) return base;
    const down = LEAN[effort] < 1;
    return {
      ...base,
      ...lean(settings.ladder, base, effort, !!(tag || p.model)),
      preset: down ? 'low' : 'max',
      appendNote: down ? settings.economyNote : '',
    };
  }

  /**
   * Budget checks. Returns why and until when to wait, or null
   * if a run needing `needPct` of the window may start now.
   */
  gate(needPct: number, provider: Provider = 'claude'): { reason: string; until: number } | null {
    const s = this.c.settings();
    const name = PROVIDER_NAMES[provider];
    const usage = this.c.runner.usageFor(provider);
    let st = usage.state();
    const now = Date.now();
    const soon = (t: number | null) => t ?? now + s.probeIntervalMin * 60_000;

    if (st.weeklyCapHit && s.resumeOnWeeklyReset && (st.week.usedPct ?? 0) < s.weeklyCapPct) {
      usage.setWeeklyCapHit(false);
      st = usage.state();
    }
    const capped = (): { reason: string; until: number } => {
      // With auto-resume, sleep until the remembered weekly reset; otherwise the user has to change the limits.
      if (s.resumeOnWeeklyReset && st.week.resetsAt) {
        this.awaitingReset.add(provider);
        return { reason: `${name} weekly cap of ${s.weeklyCapPct}% reached — resumes after the weekly reset ${fmtWhen(st.week.resetsAt)}`, until: st.week.resetsAt };
      }
      return { reason: `${name} weekly cap of ${s.weeklyCapPct}% reached — change the limits to continue`, until: now + 3600_000 };
    };
    if (st.weeklyCapHit) return capped();
    if (st.week.usedPct !== null && st.week.usedPct >= s.weeklyCapPct) {
      usage.setWeeklyCapHit(true);
      const until = s.resumeOnWeeklyReset && st.week.resetsAt ? `the weekly reset ${fmtWhen(st.week.resetsAt)}` : 'you change the limits';
      this.c.notifier.send('limits', 'Weekly cap reached', `${provider} is at ${fmtPct(st.week.usedPct)} of the week. Autopilot stops until ${until}.`);
      return capped();
    }
    // Planned by day, using up today's share of the cap is a pause that lifts on its own at midnight.
    const today = weekCapToday(s);
    if (today < s.weeklyCapPct && st.week.usedPct !== null && st.week.usedPct >= today) {
      const day = WEEKDAYS[weekdayIndex(new Date(now))];
      return { reason: `${name}: today's share of the weekly cap used (${fmtPct(st.week.usedPct)} of the ${today}% planned through ${day}) — continues tomorrow`, until: nextMidnight() };
    }
    const down = this.down(provider);
    if (down) {
      if (now >= down.nextCheckAt) void this.checkProvider(provider);
      const next = down.nextCheckAt > now ? `next check ${fmtWhen(down.nextCheckAt)}` : 'checking now';
      return { reason: `${provider} is unavailable (${down.error.slice(0, 80)}) · ${next}`, until: down.nextCheckAt };
    }
    if (st.rateLimitedUntil) {
      this.awaitingReset.add(provider);
      return { reason: `${provider} usage limit hit, resets ${fmtWhen(st.rateLimitedUntil)}`, until: st.rateLimitedUntil };
    }
    const limitKey = provider === 'claude' ? 'limitHitUnknown' : 'limitHitUnknown:codex';
    const hitAt = this.c.db.getMeta<number | null>(limitKey, null);
    if (hitAt) {
      // Claude didn't say when the limit resets. A 5-hour window ends at most 5 hours after the hit, so check then
      // (Claude's usage report, when readable, lifts the wait sooner).
      const at = hitAt + WINDOW_MS;
      if (now < at) {
        this.awaitingReset.add(provider);
        return { reason: `${provider} usage limit hit, checking again ${fmtWhen(at)}`, until: at };
      }
      this.c.db.setMeta(limitKey, null);
    }
    if (this.awaitingReset.has(provider)) {
      this.awaitingReset.delete(provider);
      this.c.notifier.send('limits', 'Usage limit reset', `${provider} is available again. Autopilot continues.`);
    }
    const used = st.window.usedPct ?? 0;
    if (used >= s.windowBudgetPct) {
      return { reason: `${name} ${provider === 'claude' ? '5-hour' : 'window'} budget used (${fmtPct(used)} of ${s.windowBudgetPct}%)`, until: soon(st.window.resetsAt) };
    }
    // Would this task overshoot the budget? In a fresh window run anyway, or nothing big would ever run.
    if (used > 5 && used + needPct > s.windowBudgetPct) {
      return { reason: `next task (~${fmtPct(needPct)}) would exceed the 5-hour budget`, until: soon(st.window.resetsAt) };
    }
    return null;
  }

  /**
   * Read the limits from Claude's usage report. Costs no usage, so it runs every few minutes regardless.
   * False when it can't be read (no Claude login on this machine, or API billing).
   */
  async syncUsage(provider: Provider = 'claude'): Promise<boolean> {
    if (provider === 'codex') {
      const usage = this.c.runner.usageFor(provider);
      const before = usage.state();
      const ok = await this.c.runner.syncCodexUsage();
      if (!ok) return false;
      this.c.db.setMeta('limitHitUnknown:codex', null);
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
      if (provider === 'codex') return;
      if (this.c.settings().billing === 'api') return;
      const st = this.c.usage.state();
      if (st.updatedAt && Date.now() - st.updatedAt < USAGE_FRESH_MS) return;
      const r = await this.probeRun();
      if (!r) return;
      if (r.result.unavailable) this.markDown(r.result.error);
      else if (r.result.rateLimited && !this.c.usage.state().rateLimitedUntil) this.c.db.setMeta('limitHitUnknown', Date.now());
    } finally {
      this.busy = false;
    }
  }

  private down(provider: Provider = 'claude'): ProviderDown | null {
    return this.c.db.getMeta<ProviderDown | null>(provider === 'claude' ? 'providerDown' : 'providerDown:codex', null);
  }

  /** Remember that Claude is unreachable and when to check again, backing off each time it still is. */
  private markDown(error: string | null, provider: Provider = 'claude') {
    const prev = this.down(provider);
    const checks = prev ? prev.checks + 1 : 0;
    const wait = Math.min(OUTAGE_FIRST_CHECK_MS * 2 ** checks, this.c.settings().probeIntervalMin * 60_000);
    const now = Date.now();
    const text = (error ?? 'no response').replace(/\s+/g, ' ').trim();
    this.c.db.setMeta(provider === 'claude' ? 'providerDown' : 'providerDown:codex', { since: prev?.since ?? now, error: text, checks, nextCheckAt: now + wait });
    if (!prev) this.c.notifier.send('errors', `${provider} is unavailable`, `Autopilot pauses without blocking cards and checks again every few minutes. ${text}`);
  }

  /** Cheapest possible run, only to learn whether Claude answers again after an outage. */
  private async checkProvider(provider: Provider = 'claude') {
    if (this.checking || this.busy) return;
    this.checking = true;
    if (provider === 'codex') {
      try {
        if (await this.syncUsage(provider)) {
          this.c.db.setMeta('providerDown:codex', null);
          this.wake(1000);
        } else this.markDown(this.c.runner.providerErrors.codex, provider);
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

  private async runExclusive(fn: () => Promise<Outcome>, resumed?: TaskRow, provider: Provider = 'claude') {
    this.busy = true;
    this.abort = new AbortController();
    if (resumed) this.c.notifier.send('info', 'Resuming task', resumed.title);
    try {
      const outcome = await fn();
      const waiting = this.tasks.pending();
      provider = waiting ? taskProvider(waiting) : provider;
      if (outcome === 'unavailable') this.markDown(waiting ? this.tasks.unavailableError : this.ideas.unavailableError, provider);
      if (outcome === 'rate-limited') {
        if (!this.c.runner.usageFor(provider).state().rateLimitedUntil) this.c.db.setMeta(provider === 'claude' ? 'limitHitUnknown' : 'limitHitUnknown:codex', Date.now());
        if (waiting) this.c.notifier.send('limits', 'Usage limit hit', 'Autopilot will continue this task after the limit resets.');
      }
    } catch (e) {
      this.c.notifier.send('errors', 'Autopilot error', (e as Error).message);
      console.error('[autopilot]', e);
    } finally {
      this.busy = false;
      this.abort = null;
      this.set({ current: null });
    }
    if (!this.status.enabled) {
      const finished = this.pauseAfter;
      this.rest();
      if (finished) this.set({ reason: 'paused after finishing the task' });
      return;
    }
    this.wake(2000);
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

/** A reset time: the clock time today, with the weekday when it's further out. */
function fmtWhen(t: number): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return t - Date.now() < 20 * 3600_000 ? `at ${time}` : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}
