import { existsSync } from 'node:fs';
import type { Db } from '../db.ts';
import type { Runner } from '../runner.ts';
import { PROVIDER_INFO, type Choice, type ModelOption, type ModelOptions, type Provider, type Settings, type WindowSchedule } from '../../../shared/types.ts';
import { EARLY_MS, LATE_MS, goalText, planChain, scheduleFor, type Anchor, type PlannedWindow } from '../../../shared/windowPlan.ts';
import { added, metaKey } from '../providers.ts';
import { systemClock, when, type Clock } from '../ntfyStatus.ts';
import type { UsageMore } from '../usageAlerts.ts';
import { billsApi } from '../billing.ts';
import { dataDir } from '../db.ts';
import { WINDOW_MS } from './limits.ts';
import { fetchAntigravityModels } from '../antigravity/models.ts';

/** After a ping that didn't start a window (offline, turned away), wait this long before the next one. */
const RETRY_MS = 15 * 60_000;
/** A reset at least this close to a whole window away (4:57 or more left) is one that hasn't started counting down. */
const FULL_SLACK_MS = 3 * 60_000;
/** A run this recent on a provider means its window has started, whatever the reading says. */
const RECENT_RUN_MS = 10 * 60_000;
const PROMPT = 'Reply with just: ok';
/** How many past starts the rounding lead is learned from, and the most it may be. */
const LEAD_SAMPLES = 5;
const MAX_LEAD_MS = 10 * 60_000;

/** A usage alert about the schedule (Settings → Notifications → Usage alerts). */
export type KickNotify = (title: string, body: string, more: UsageMore) => void;

/**
 * A 5-hour window only starts with the first message after the last one ended, so time nobody uses
 * right after a reset is lost. In 'reset' mode, the moment a provider's window is over, the cheapest
 * message it takes (its weakest model at its lowest effort) is sent so the next window's clock starts
 * right away. In 'schedule' mode the message waits for the next start your goals call for (see
 * shared/windowPlan.ts), and a window something else started that pushes a goal back is told.
 */
export class WindowKicker {
  /** The last future reset each provider reported, to see when that window has ended. */
  private seen = new Map<Provider, number>();
  /** Providers whose last ping didn't start a window: their window is idle until a reading says otherwise. */
  private retry = new Set<Provider>();
  private nextTry = new Map<Provider, number>();
  private running = new Set<Provider>();
  private db: Db;
  private runner: Pick<Runner, 'run' | 'usageFor'>;
  private settings: () => Settings;
  private now: () => number;

  private antigravityModels: () => Promise<ModelOptions>;
  private notify: KickNotify | null;
  private clock: (now: number) => Clock;

  /** `antigravityModels`: stands in for `agy models` in tests. `notify`: sends a usage alert. */
  constructor(
    db: Db,
    runner: Pick<Runner, 'run' | 'usageFor'>,
    settings: () => Settings,
    now: () => number = Date.now,
    antigravityModels: () => Promise<ModelOptions> = () => fetchAntigravityModels(),
    notify: KickNotify | null = null,
    clock: (now: number) => Clock = systemClock,
  ) {
    this.db = db;
    this.runner = runner;
    this.settings = settings;
    this.now = now;
    this.antigravityModels = antigravityModels;
    this.notify = notify;
    this.clock = clock;
  }

  /**
   * When the window running on the provider ends, or null with none running. A window that has just started still
   * reads like an unused one for a few minutes, so anything that ran on it in the last 10 minutes means it is running.
   */
  endsAt(p: Provider): number | null {
    const now = this.now();
    const w = this.runner.usageFor(p).state().window;
    if (w.resetsAt === null || w.resetsAt <= now) return null;
    const full = w.resetsAt - now >= WINDOW_MS - FULL_SLACK_MS;
    if (w.usedPct === 0 && full && !this.ranSince(p, now - RECENT_RUN_MS)) return null;
    return w.resetsAt;
  }

  /** How much earlier than planned a scheduled message goes: what the provider's resets have run late by, learned. */
  lead(p: Provider): number {
    const seen = this.db.getMeta<number[]>(metaKey('windowLead', p), []).filter((x) => Number.isFinite(x));
    if (!seen.length) return 0;
    const sorted = [...seen].sort((a, b) => a - b);
    return Math.max(0, Math.min(MAX_LEAD_MS, sorted[Math.floor(sorted.length / 2)]));
  }

  /** Look at these providers (every added one by default), right after their usage was read. */
  checkAll(providers: readonly Provider[] = this.settings().providers) {
    for (const p of providers) void this.check(p);
  }

  /** Resolves true when a ping was sent. */
  async check(p: Provider): Promise<boolean> {
    const s = this.settings();
    const sched = scheduleFor(s, p);
    if (sched.mode === 'off' || !added(s, p) || billsApi(s, p) || this.running.has(p)) return false;
    const now = this.now();
    const st = this.runner.usageFor(p).state();
    // Nothing read yet, so nothing to go by; a full week or a limit hit would only turn the message away.
    if (st.source !== 'server' && st.source !== 'local') return false;
    if (st.rateLimitedUntil && st.rateLimitedUntil > now) return false;
    if (st.week.usedPct !== null && st.week.usedPct >= 100) return false;
    if (this.db.getMeta(metaKey('providerDown', p), null)) return false;

    const w = st.window;
    const prev = this.seen.get(p);
    if (w.resetsAt !== null && w.resetsAt > now) this.seen.set(p, w.resetsAt);
    // Some providers report a reset even for a window nothing has used yet, always a full window from now
    // (4:59 left): nothing used with a whole window to go counts as not started, as does a known window that
    // ended with nothing used since. A window that really did just start looks the same for a few minutes,
    // which RETRY_MS covers: by the next try its reset has stayed put and is no longer a full window away.
    const ended = prev !== undefined && prev <= now;
    const full = w.resetsAt !== null && w.resetsAt - now >= WINDOW_MS - FULL_SLACK_MS;
    const idle = w.resetsAt === null || w.resetsAt <= now || (w.usedPct === 0 && (full || ended || this.retry.has(p)));
    if (!idle) {
      this.retry.delete(p);
      if (sched.mode === 'schedule' && w.resetsAt !== null) this.watchSlip(p, sched, w.resetsAt, now);
      return false;
    }
    // On a schedule, only when the next planned start comes, sent a little early: a window that starts early ends
    // early, so it never runs into the goal after it, while a minute late could.
    let planned: { window: PlannedWindow; goal: Anchor | null } | null = null;
    if (sched.mode === 'schedule') {
      const chain = planChain(sched, now, null);
      const next = chain.windows.find((x) => x.kind !== 'current');
      if (!next || next.start - now > EARLY_MS + this.lead(p)) return false;
      planned = { window: next, goal: next.anchor ?? chain.windows.find((x) => x.kind === 'goal' && x.start >= next.end)?.anchor ?? null };
    }
    if (now < (this.nextTry.get(p) ?? 0)) return false;
    // Anything that ran on it just now (a prompt, a card, a usage check) started the window already, though
    // for a few minutes that window still looks like a full one nothing has used.
    if (this.ranSince(p, now - RECENT_RUN_MS)) return false;
    const cwd = dataDir();
    if (!existsSync(cwd)) return false;

    this.nextTry.set(p, now + RETRY_MS);
    this.running.add(p);
    try {
      const r = await this.runner.run({
        kind: 'probe',
        projectId: null,
        taskId: null,
        choice: cheapest(s, p, p === 'antigravity' ? (await this.antigravityModels().catch(() => null))?.models : undefined),
        prompt: PROMPT,
        append: '',
        cwd,
        estimate: null,
        features: null,
      });
      if (r.result.ok) {
        this.retry.delete(p);
        if (planned) {
          this.learnLead(p, now);
          this.tellStarted(p, planned.window, planned.goal, now);
          console.log(`[usage] started ${p}'s usage window on your schedule`);
        } else console.log(`[usage] ${p}'s usage window had reset; sent a short message to start the next one`);
      } else {
        this.retry.add(p);
        console.error(`[usage] couldn't start ${p}'s next usage window: ${r.result.error ?? 'no reply'}`);
      }
    } catch (e) {
      this.retry.add(p);
      console.error(`[usage] couldn't start ${p}'s next usage window:`, e);
    } finally {
      this.running.delete(p);
    }
    return true;
  }

  /** The reset the provider reported for a window started at `sentAt`, against a whole window from then: how late its resets run. */
  private learnLead(p: Provider, sentAt: number) {
    const reset = this.runner.usageFor(p).state().window.resetsAt;
    if (reset === null) return;
    const off = reset - (sentAt + WINDOW_MS);
    // Far off means the reading isn't this window's (or the clock moved): nothing to learn from it.
    if (Math.abs(off) > 30 * 60_000) return;
    const key = metaKey('windowLead', p);
    this.db.setMeta(key, [...this.db.getMeta<number[]>(key, []), Math.round(off)].slice(-LEAD_SAMPLES));
  }

  private alertsOn(k: 'windowStarted' | 'scheduleSlipped') {
    const s = this.settings();
    return !!this.notify && s.notifications.usage && s.usageAlerts[k];
  }

  private tellStarted(p: Provider, w: PlannedWindow, goal: Anchor | null, sentAt: number) {
    if (!this.alertsOn('windowStarted')) return;
    const c = this.clock(sentAt);
    const name = PROVIDER_INFO[p].short;
    const reset = this.runner.usageFor(p).state().window.resetsAt ?? sentAt + WINDOW_MS;
    const label = (a: Anchor) => `${goalText(a.goal)}${a.goal.label ? ` (${a.goal.label})` : ''}`;
    const why = w.kind === 'goal' && w.anchor ? `For your goal: ${label(w.anchor)}.` : goal ? `Lined up so the window for ${label(goal)} starts on time.` : 'Lined up with your schedule.';
    const body = `${why} Resets ${when(reset, c)}.`;
    this.notify!(`${name}'s window started on your schedule`, body, { emoji: 'calendar', priority: 2, event: 'start', tags: [name], path: '/', lines: [body] });
  }

  /**
   * A window running past a goal's start pushes it back: told once for each goal, unless it is only a few minutes
   * (a provider rounding its reset), which the goal's window simply starts after.
   */
  private watchSlip(p: Provider, sched: WindowSchedule, endsAt: number, now: number) {
    const miss = planChain(sched, now, endsAt).missed.find((m) => m.by === 'current' && m.until - m.anchor.start > LATE_MS);
    if (!miss) return;
    const key = metaKey('windowSlip', p);
    if (this.db.getMeta<number | null>(key, null) === miss.anchor.start) return;
    this.db.setMeta(key, miss.anchor.start);
    if (!this.alertsOn('scheduleSlipped')) return;
    const c = this.clock(now);
    const name = PROVIDER_INFO[p].short;
    const started = endsAt - WINDOW_MS;
    const g = miss.anchor.goal;
    const title = `${name}'s schedule slipped`;
    const body = `A window started ${when(started, c)}${this.cause(p, started)} and runs until ${when(endsAt, c)}, past your ${when(miss.anchor.start, c)} window (${goalText(g)}${g.label ? `, ${g.label}` : ''}). The schedule carries on from ${when(endsAt, c)}.`;
    this.notify!(title, body, { emoji: 'warning', priority: 3, event: 'slip', tags: [name], path: '/settings#windows', lines: [body] });
  }

  /** What started a window, from the run nearest its start: " by your prompt", " by autopilot", or nothing found (outside Clauto). */
  private cause(p: Provider, started: number): string {
    const r = this.db.sql
      .prepare(`SELECT kind FROM runs WHERE provider = ? AND started_at BETWEEN ? AND ? AND status != 'error' ORDER BY ABS(started_at - ?) LIMIT 1`)
      .get(p, started - 5 * 60_000, started + 65 * 60_000, started) as { kind: string } | undefined;
    if (!r) return ' outside Clauto';
    return r.kind === 'prompt' ? ' with your prompt' : r.kind === 'probe' ? ' by Clauto' : ' with autopilot';
  }

  /** Whether a run that is going or got an answer started on the provider after `t`; a failed one may never have reached it. */
  private ranSince(p: Provider, t: number): boolean {
    return !!this.db.sql.prepare(`SELECT 1 FROM runs WHERE provider = ? AND started_at > ? AND status != 'error' LIMIT 1`).get(p, t);
  }
}

/**
 * The weakest model at the lowest effort: Haiku for Claude, Gemini Flash for Antigravity, the cheapest rung's model
 * on Codex's ladder. Antigravity's 5-hour windows belong to its quota groups, and its default model (Argon) sits in
 * a group with only a weekly limit, so a message on it starts no window at all; Flash is in the group whose 5-hour
 * window is the one shown. `models`: what `agy models` lists, to find Flash's current id.
 */
export function cheapest(s: Settings, p: Provider, models?: readonly ModelOption[]): Choice {
  const flash = p === 'antigravity' ? models?.find((m) => /flash/i.test(m.id))?.id : undefined;
  const model = p === 'claude' ? 'haiku' : flash ?? ((p === 'codex' ? s.codexLadder : s.antigravityLadder)[0]?.model ?? 'default');
  return { provider: p, model, effort: 'low', appendNote: '', complexity: 0, preset: 'low' };
}
