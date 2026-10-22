import spawn from 'cross-spawn';
import type { RateInfo } from '../claude/types.ts';
import { killTree } from '../platform.ts';
import { antigravityBin, antigravityEnv } from './antigravity.ts';

interface AgyBucket {
  window?: string;
  remaining_fraction?: number;
  remaining_percent?: string;
  used_percent?: number;
  reset_time?: string;
  resets_at?: number;
}

interface AgyGroup {
  id?: string;
  name?: string;
  buckets?: AgyBucket[];
}

function usedPctOf(b: AgyBucket | undefined): number | null {
  if (!b) return null;
  if (typeof b.used_percent === 'number' && Number.isFinite(b.used_percent)) {
    return Math.round(Math.max(0, Math.min(100, b.used_percent)) * 10) / 10;
  }
  if (typeof b.remaining_fraction === 'number' && Number.isFinite(b.remaining_fraction)) {
    return Math.round(Math.max(0, Math.min(100, (1 - b.remaining_fraction) * 100)) * 10) / 10;
  }
  if (typeof b.remaining_percent === 'string') {
    const rem = Number.parseFloat(b.remaining_percent);
    if (Number.isFinite(rem)) return Math.round(Math.max(0, Math.min(100, 100 - rem)) * 10) / 10;
  }
  return null;
}

function resetTimeOf(b: AgyBucket | undefined): number | null {
  if (!b) return null;
  if (typeof b.reset_time === 'string' && b.reset_time) {
    const t = Date.parse(b.reset_time);
    if (Number.isFinite(t)) return t;
  }
  if (typeof b.resets_at === 'number' && Number.isFinite(b.resets_at)) {
    return b.resets_at > 1e12 ? b.resets_at : b.resets_at * 1000;
  }
  return null;
}

/**
 * Parses the `/usage` JSON report from `agy --output-format json -p /usage` into Clauto's `RateInfo`.
 * Uses the `gemini` quota group (or the first group with buckets) and maps its `5h` and `weekly` windows.
 */
export function parseAntigravityRate(raw: unknown): RateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, any>;
  const groups: AgyGroup[] | undefined = obj.command?.data?.groups ?? obj.data?.groups ?? obj.groups;
  if (!Array.isArray(groups) || !groups.length) return null;
  const group =
    groups.find((g) => g?.id === 'gemini' && Array.isArray(g.buckets) && g.buckets.length > 0) ??
    groups.find((g) => Array.isArray(g?.buckets) && g.buckets.length > 0);
  if (!group?.buckets?.length) return null;
  const buckets = group.buckets;
  const win = buckets.find((b) => b?.window === '5h' || b?.window === 'window') ?? buckets[0];
  const wk = buckets.find((b) => b?.window === 'weekly' || b?.window === 'week' || b?.window === '7d') ?? (buckets.length > 1 ? buckets[1] : undefined);
  const windowPct = usedPctOf(win);
  const weekPct = usedPctOf(wk);
  if (windowPct === null && weekPct === null) return null;
  const exhausted = (windowPct !== null && windowPct >= 100) || (weekPct !== null && weekPct >= 100);
  return {
    status: exhausted ? 'rejected' : 'allowed',
    windowPct,
    windowResetsAt: resetTimeOf(win),
    weekPct,
    weekResetsAt: resetTimeOf(wk),
  };
}

/** Reads Antigravity's 5-hour and weekly quota percentages via `agy --output-format json -p /usage` without spending tokens. */
export async function fetchAntigravityUsage(timeoutMs = 15_000): Promise<{ rate: RateInfo | null; error: string | null }> {
  return new Promise((resolve) => {
    const child = spawn(antigravityBin(), ['--output-format', 'json', '--disable-slash-commands', '-p', '/usage'], {
      env: antigravityEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let settled = false;
    let stdout = '';
    let stderr = '';
    const done = (rate: RateInfo | null, error: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killTree(child);
      resolve({ rate, error });
    };
    const timer = setTimeout(() => {
      done(null, 'Antigravity usage check timed out.');
    }, timeoutMs);

    child.on('error', (err: NodeJS.ErrnoException) => {
      done(
        null,
        err.code === 'ENOENT'
          ? 'Antigravity CLI (agy) is not installed.'
          : `Antigravity usage is unavailable: ${err.message}`,
      );
    });
    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf8');
    });
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });
    child.on('close', () => {
      const text = stdout.trim();
      for (const line of text.split(/\r?\n/).reverse()) {
        if (!line.trim().startsWith('{')) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.status === 'error' || parsed.error) {
            const msg = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message;
            done(null, msg || 'Antigravity usage is unavailable. Check your Antigravity CLI installation and Google login.');
            return;
          }
          const rate = parseAntigravityRate(parsed);
          if (rate) {
            done(rate, null);
            return;
          }
        } catch {
          /* continue */
        }
      }
      try {
        const parsed = JSON.parse(text);
        const rate = parseAntigravityRate(parsed);
        if (rate) {
          done(rate, null);
          return;
        }
      } catch {
        /* fall through */
      }
      done(
        null,
        stderr.trim() || 'Antigravity usage is unavailable. Check your Antigravity CLI installation and Google login.',
      );
    });
  });
}
