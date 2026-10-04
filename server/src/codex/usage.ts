import spawn from 'cross-spawn';
import { createInterface } from 'node:readline';
import { killTree } from '../platform.ts';
import type { RateInfo } from '../claude/types.ts';
import { codexBin, codexEnv } from './codex.ts';
import { VERSION } from '../version.ts';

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
export function fetchCodexUsage(): Promise<{ rate: RateInfo | null; error: string | null }> {
  return new Promise((resolve) => {
    const child = spawn(codexBin(), ['app-server'], { env: codexEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let settled = false;
    const rl = createInterface({ input: child.stdout! });
    const done = (rate: RateInfo | null, error: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rl.close();
      child.stdin?.end();
      killTree(child);
      resolve({ rate, error });
    };
    const timer = setTimeout(() => done(null, 'Codex usage check timed out. Run codex login and try again.'), 15_000);
    const send = (v: object) => child.stdin?.write(JSON.stringify(v) + '\n');
    child.stdin?.on('error', () => {});
    child.stderr?.resume();
    child.on('error', () => done(null, 'Codex CLI is unavailable. Install @openai/codex and run codex login.'));
    child.on('close', () => done(null, 'Codex usage is unavailable. Run codex login with your ChatGPT account.'));
    rl.on('line', (line) => {
      let d;
      try { d = JSON.parse(line); } catch { return; }
      if (d.error) return done(null, String(d.error.message ?? 'Codex usage is unavailable'));
      if (d.id === 1) {
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'account/rateLimits/read', params: {} });
      }
      if (d.id === 2) {
        const rate = parseCodexRate(d.result);
        done(rate, rate ? null : 'No ChatGPT quota reported. Sign in with codex login.');
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'clauto', title: 'Clauto', version: VERSION } } });
  });
}
