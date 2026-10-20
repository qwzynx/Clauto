import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import spawn from 'cross-spawn';
import { killTree } from '../platform.ts';
import { dataDir } from '../db.ts';
import { claudeBin } from './claude.ts';
import type { RateInfo } from './types.ts';

/** What Claude Code's own /usage screen reads. Costs no usage, unlike a prompt. */
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const TIMEOUT_MS = 10_000;
/**
 * How long renewing the login may take, and how long after the CLI ends the renewed login may take to be saved.
 * A renewal is tried at most once a minute, well inside the 5 minutes a failed usage read waits, so every retry
 * also retries the renewal.
 */
const RENEW_TIMEOUT_MS = 30_000;
const RENEW_SAVE_MS = 5_000;
const RENEW_GAP_MS = 60_000;

interface OAuth {
  accessToken?: string;
  expiresAt?: number;
}

function keychain(): Promise<string | null> {
  return new Promise((res) =>
    execFile('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 5000 }, (err, out) => res(err ? null : out)),
  );
}

/** The login Claude Code saved, or null when there is none. */
async function readLogin(): Promise<OAuth | null> {
  const custom = process.env.CLAUDE_CONFIG_DIR;
  let raw: string | null = null;
  try {
    raw = await readFile(join(custom ?? join(homedir(), '.claude'), '.credentials.json'), 'utf8');
  } catch {}
  if (!raw && process.platform === 'darwin' && !custom) raw = await keychain();
  if (!raw) return null;
  try {
    const o: OAuth | undefined = JSON.parse(raw).claudeAiOauth;
    return o?.accessToken ? o : null;
  } catch {
    return null;
  }
}

const expired = (o: OAuth) => !!o.expiresAt && o.expiresAt < Date.now() + 60_000;

/**
 * Claude Code's access token lasts some hours and the CLI renews it only when it talks to Claude, so with no
 * Claude Code session in a while the usage report can't be read. Its own /usage screen, run in print mode, renews
 * it and costs nothing: it is answered by the CLI, without a model turn (`claude auth status` only reads the
 * saved login and renews nothing). Resolves once the saved login has changed from `old`, or when it doesn't in
 * time (signed out, offline).
 */
const RENEW_ARGS = ['-p', '/usage', '--no-session-persistence', '--output-format', 'json'];
let renewing: Promise<void> | null = null;
let renewedAt = 0;
let reported: string | null = null;
function renewLogin(old: string): Promise<void> {
  if (renewing) return renewing;
  if (Date.now() - renewedAt < RENEW_GAP_MS) return Promise.resolve();
  renewedAt = Date.now();
  renewing = (async () => {
    await new Promise<void>((done) => {
      // cross-spawn: `claude` is a .cmd shim on Windows. Run from Clauto's own folder, like its other checks.
      const child = spawn(claudeBin(), RENEW_ARGS, { cwd: dataDir(), stdio: 'ignore', windowsHide: true, env: { ...process.env, CLAUTO: '1' } });
      const timer = setTimeout(() => killTree(child), RENEW_TIMEOUT_MS);
      const end = () => {
        clearTimeout(timer);
        done();
      };
      child.on('error', end);
      child.on('close', end);
    });
    const until = Date.now() + RENEW_SAVE_MS;
    while ((await readLogin())?.accessToken === old) {
      if (Date.now() >= until) {
        // Once per login that won't renew, not every minute.
        if (reported !== old) console.error("[usage] Claude's login has expired and Claude Code didn't renew it; usage is read again once it is renewed.");
        reported = old;
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  })().finally(() => (renewing = null));
  return renewing;
}

/** A login that works: renewed first when it has expired (or Claude turned it away), or null when it can't be. */
async function login(renew: boolean): Promise<string | null> {
  let o = await readLogin();
  if (o && (renew || expired(o))) {
    const before = o.accessToken!;
    await renewLogin(before);
    o = await readLogin();
    if (renew && o?.accessToken === before) return null;
  }
  return o && !expired(o) ? o.accessToken! : null;
}

export function parseUsage(d: Record<string, any>): RateInfo | null {
  const win = (w: any) => (w && typeof w.utilization === 'number' ? { pct: Math.round(w.utilization * 10) / 10, at: w.resets_at ? Date.parse(w.resets_at) || null : null } : null);
  const five = win(d.five_hour);
  const seven = win(d.seven_day);
  if (!five && !seven) return null;
  // Per-model weekly limits block runs too; extra usage, when on, carries on past the plan limits.
  const full = Object.values(d).some((w: any) => typeof w?.utilization === 'number' && w.utilization >= 100 && 'resets_at' in w);
  const extra = d.extra_usage?.is_enabled && !d.extra_usage?.spend_limit_reached;
  return {
    status: full && !extra ? 'rejected' : 'allowed',
    windowPct: five?.pct ?? null,
    windowResetsAt: five?.at ?? null,
    weekPct: seven?.pct ?? null,
    weekResetsAt: seven?.at ?? null,
  };
}

/** Current plan usage straight from Claude, or null when it can't be read (no login, one that can't be renewed, offline). */
export async function fetchClaudeUsage(): Promise<RateInfo | null> {
  try {
    for (const renew of [false, true]) {
      const token = await login(renew);
      if (!token) return null;
      const r = await fetch(USAGE_URL, {
        headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'clauto' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // Turned away although it hasn't expired yet (signed in again elsewhere): renew it once and ask again.
      if (r.status === 401 && !renew) continue;
      if (!r.ok) return null;
      return parseUsage((await r.json()) as Record<string, any>);
    }
  } catch {}
  return null;
}
