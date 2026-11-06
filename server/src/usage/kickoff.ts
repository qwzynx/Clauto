import { existsSync } from 'node:fs';
import type { Db } from '../db.ts';
import type { Runner } from '../runner.ts';
import type { Choice, ModelOption, ModelOptions, Provider, Settings } from '../../../shared/types.ts';
import { added, metaKey } from '../providers.ts';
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

/**
 * A 5-hour window only starts with the first message after the last one ended, so time nobody uses
 * right after a reset is lost. With startNextWindow on, the moment a provider's window is over, the
 * cheapest message it takes (its weakest model at its lowest effort) is sent so the next window's
 * clock starts right away.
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

  /** `antigravityModels`: stands in for `agy models` in tests. */
  constructor(
    db: Db,
    runner: Pick<Runner, 'run' | 'usageFor'>,
    settings: () => Settings,
    now: () => number = Date.now,
    antigravityModels: () => Promise<ModelOptions> = () => fetchAntigravityModels(),
  ) {
    this.db = db;
    this.runner = runner;
    this.settings = settings;
    this.now = now;
    this.antigravityModels = antigravityModels;
  }

  /** Look at these providers (every added one by default), right after their usage was read. */
  checkAll(providers: readonly Provider[] = this.settings().providers) {
    for (const p of providers) void this.check(p);
  }

  /** Resolves true when a ping was sent. */
  async check(p: Provider): Promise<boolean> {
    const s = this.settings();
    if (!s.startNextWindow || !added(s, p) || billsApi(s, p) || this.running.has(p)) return false;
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
      return false;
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
        console.log(`[usage] ${p}'s usage window had reset; sent a short message to start the next one`);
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
