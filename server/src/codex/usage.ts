import type { RateInfo } from '../claude/types.ts';
import { appServerCall } from './appServer.ts';

export function parseCodexRate(result: any): RateInfo | null {
  const buckets = result?.rateLimitsByLimitId;
  const r = buckets ? buckets.codex ?? (Object.keys(buckets).length === 1 ? Object.values(buckets)[0] : null) : result?.rateLimits;
  if (!r) return null;
  const windows = [r.primary, r.secondary].filter(Boolean);
  const week = windows.find((w) => w.windowDurationMins === 10080);
  const short = windows.find((w) => w !== week);
  const pct = (w: any) => typeof w?.usedPercent === 'number' && Number.isFinite(w.usedPercent) ? Math.max(0, Math.min(100, w.usedPercent)) : null;
  const reset = (w: any) => typeof w?.resetsAt === 'number' && Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null;
  if (pct(short) === null && pct(week) === null) return null;
  return { status: windows.some((w) => (pct(w) ?? 0) >= 100) || r.rateLimitReachedType ? 'rejected' : 'allowed', windowPct: pct(short), windowResetsAt: reset(short), weekPct: pct(week), weekResetsAt: reset(week) };
}

/** Read-only RPC: no inference, token-file scraping or paid usage probe. */
export async function fetchCodexUsage(): Promise<{ rate: RateInfo | null; error: string | null }> {
  const r = await appServerCall('account/rateLimits/read');
  if ('failure' in r) {
    const f = r.failure;
    const error =
      f.kind === 'timeout' ? 'Codex usage check timed out. Run codex login and try again.'
      : f.kind === 'missing' ? 'Codex CLI is unavailable. Install @openai/codex and run codex login.'
      : f.kind === 'closed' ? 'Codex usage is unavailable. Run codex login with your ChatGPT account.'
      : f.message || 'Codex usage is unavailable';
    return { rate: null, error };
  }
  const rate = parseCodexRate(r.result);
  return { rate, error: rate ? null : 'No ChatGPT quota reported. Sign in with codex login.' };
}
