import spawn from 'cross-spawn';
import type { RateInfo } from '../claude/types.ts';
import { killTree } from '../platform.ts';
import { antigravityBin, antigravityEnv } from './antigravity.ts';

interface AgyBucket {
  id?: string;
  name?: string;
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

function isFiveHour(b: AgyBucket): boolean {
  const w = (b.window ?? '').toLowerCase();
  if (w === '5h' || w === 'window') return true;
  return /5h|five[- ]?hour/i.test(`${b.id ?? ''} ${b.name ?? ''}`);
}

function isWeekly(b: AgyBucket): boolean {
  const w = (b.window ?? '').toLowerCase();
  if (w === 'weekly' || w === 'week' || w === '7d') return true;
  return /week/i.test(`${b.id ?? ''} ${b.name ?? ''}`);
}

/**
 * Parses the `/usage` JSON report from `agy --output-format json -p /usage` into Clauto's `RateInfo`.
 * Inspects the quota groups (such as "Gemini Models" and "Gemini 4 Argon") and picks the most-used
 * `5h` and `weekly` buckets so Pro-plan Argon weekly limits and 5-hour limits are both reflected.
 */
export function parseAntigravityRate(raw: unknown): RateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, any>;
  const groups: AgyGroup[] | undefined = obj.command?.data?.groups ?? obj.data?.groups ?? obj.groups;

  const tagged: { bucket: AgyBucket; primary: boolean }[] = [];
  if (Array.isArray(groups)) {
    for (const g of groups) {
      if (!Array.isArray(g?.buckets)) continue;
      const primary = /gemini|argon/i.test(`${g.id ?? ''} ${g.name ?? ''}`);
      for (const b of g.buckets) {
        if (b && typeof b === 'object') tagged.push({ bucket: b, primary });
      }
    }
  }

  // Fallback for TSV lines in `response` if `command.data.groups` is absent.
  if (!tagged.length && typeof obj.response === 'string' && obj.response.trim()) {
    for (const line of obj.response.split(/\r?\n/)) {
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const [groupName, bucketName, remPct, resetTime] = parts;
      tagged.push({
        primary: /gemini|argon/i.test(groupName),
        bucket: {
          name: bucketName,
          window: /five[- ]?hour|5h/i.test(bucketName) ? '5h' : /week/i.test(bucketName) ? 'weekly' : undefined,
          remaining_percent: remPct,
          reset_time: resetTime?.trim(),
        },
      });
    }
  }

  if (!tagged.length) return null;

  const pickMostUsed = (pred: (b: AgyBucket) => boolean): AgyBucket | undefined => {
    const matches = tagged.filter((t) => pred(t.bucket) && usedPctOf(t.bucket) !== null);
    if (!matches.length) return undefined;
    matches.sort((a, b) => {
      const diff = (usedPctOf(b.bucket) ?? 0) - (usedPctOf(a.bucket) ?? 0);
      if (Math.abs(diff) > 1e-6) return diff;
      return Number(b.primary) - Number(a.primary);
    });
    return matches[0].bucket;
  };

  const win = pickMostUsed(isFiveHour) ?? (!isWeekly(tagged[0].bucket) ? tagged[0].bucket : undefined);
  const wk = pickMostUsed(isWeekly);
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
    // Note: Do NOT pass `--disable-slash-commands` here because `/usage` is a built-in CLI slash command.
    const child = spawn(antigravityBin(), ['--output-format', 'json', '-p', '/usage'], {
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
          if (String(parsed.status).toLowerCase() === 'error' || parsed.error) {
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
