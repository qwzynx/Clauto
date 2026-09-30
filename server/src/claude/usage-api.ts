import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RateInfo } from './types.ts';

/** What Claude Code's own /usage screen reads. Costs no usage, unlike a prompt. */
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const TIMEOUT_MS = 10_000;

interface OAuth {
  accessToken?: string;
  expiresAt?: number;
}

function keychain(): Promise<string | null> {
  return new Promise((res) =>
    execFile('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 5000 }, (err, out) => res(err ? null : out)),
  );
}

/** The token Claude Code logged in with. Null when there is none or it has expired (the CLI renews it on its next run). */
async function oauthToken(): Promise<string | null> {
  const custom = process.env.CLAUDE_CONFIG_DIR;
  let raw: string | null = null;
  try {
    raw = await readFile(join(custom ?? join(homedir(), '.claude'), '.credentials.json'), 'utf8');
  } catch {}
  if (!raw && process.platform === 'darwin' && !custom) raw = await keychain();
  if (!raw) return null;
  try {
    const o: OAuth | undefined = JSON.parse(raw).claudeAiOauth;
    if (!o?.accessToken) return null;
    if (o.expiresAt && o.expiresAt < Date.now() + 60_000) return null;
    return o.accessToken;
  } catch {
    return null;
  }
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

/** Current plan usage straight from Claude, or null when it can't be read (no login, expired token, offline). */
export async function fetchClaudeUsage(): Promise<RateInfo | null> {
  const token = await oauthToken();
  if (!token) return null;
  try {
    const r = await fetch(USAGE_URL, {
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'clauto' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) return null;
    return parseUsage((await r.json()) as Record<string, any>);
  } catch {
    return null;
  }
}
