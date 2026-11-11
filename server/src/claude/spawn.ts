import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { basename, extname } from 'node:path';
import spawn from 'cross-spawn';
import { isWin, killTree, trackChild } from '../platform.ts';
import { createInterface } from 'node:readline';

export interface SpawnJsonOptions {
  bin: string;
  args: string[];
  cwd: string;
  stdin?: string;
  /** Replaces the inherited environment when given. */
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onJson: (obj: Record<string, unknown>) => void;
}

export interface SpawnJsonResult {
  code: number | null;
  stderrTail: string;
  killed: boolean;
  nonJson: string[];
  /** Why the watchdog stopped the CLI (silent too long, or running too long), or null. That is a failed run, not a stop by the user. */
  timedOut: string | null;
}

/** After the CLI itself has exited, how long a helper it left behind may keep the output pipes open. */
const EXIT_GRACE_MS = 3000;
/** A CLI that prints nothing for this long is hung. */
const IDLE_MS = 40 * 60_000;
/** No run, however busy, goes on longer than this. */
const MAX_MS = 6 * 3600_000;

/** The limit in milliseconds from an environment variable (the tests shorten them), else the default. */
const limit = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return v > 0 ? v : fallback;
};

function span(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.max(1, Math.round(ms / 1000))} seconds`;
}

/**
 * Run a CLI that prints one JSON object per line, feeding each to onJson.
 * cross-spawn lets `claude` be a .cmd shim on Windows with arguments passed intact.
 * On POSIX the CLI leads its own process group (`detached`), so stopping it also stops
 * the tools and servers it started; Windows kills the tree instead.
 */
export function spawnJsonLines(opts: SpawnJsonOptions): Promise<SpawnJsonResult> {
  return new Promise((resolve) => {
    const child = spawn(opts.bin, opts.args, {
      cwd: opts.cwd,
      env: { ...(opts.env ?? process.env), CLAUTO: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: !isWin,
    }) as ChildProcessWithoutNullStreams;
    const untrack = trackChild(child, basename(opts.bin, extname(opts.bin)));
    let stderr = '';
    const nonJson: string[] = [];
    let killed = false;
    let settled = false;
    let timedOut: string | null = null;
    let killTimer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;

    const kill = () => {
      killed = true;
      killTree(child);
      killTimer = setTimeout(() => killTree(child, 'SIGKILL'), 5000);
    };
    if (opts.signal?.aborted) kill();
    opts.signal?.addEventListener('abort', kill, { once: true });

    // The watchdog: a CLI that hangs would keep autopilot busy forever. It is stopped like a user's stop, but
    // reported as what it is, a failed run, so the card's normal retry applies.
    const idleMs = limit('CLAUTO_RUN_IDLE_MS', IDLE_MS);
    const maxMs = limit('CLAUTO_RUN_MAX_MS', MAX_MS);
    let idleTimer: NodeJS.Timeout | undefined;
    const expire = (why: string) => {
      if (timedOut || settled) return;
      timedOut = why;
      killTree(child);
      killTimer = setTimeout(() => killTree(child, 'SIGKILL'), 5000);
    };
    const quiet = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => expire(`The CLI produced no output for ${span(idleMs)} and was stopped.`), idleMs);
    };
    quiet();
    const maxTimer = setTimeout(() => expire(`The CLI ran for more than ${span(maxMs)} and was stopped.`), maxMs);

    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      quiet();
      const t = line.trim();
      if (!t) return;
      try {
        opts.onJson(JSON.parse(t));
      } catch {
        nonJson.push(t);
      }
    });
    child.stderr.on('data', (d) => {
      quiet();
      stderr = (stderr + d.toString()).slice(-4000);
    });
    child.on('error', (err) => {
      stderr += `\n${err.message}`;
    });
    child.stdin.on('error', () => {});
    child.stdin.end(opts.stdin ?? '');

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(graceTimer);
      clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      opts.signal?.removeEventListener('abort', kill);
      untrack();
      rl.close();
      resolve({ code, stderrTail: stderr.trim(), killed, nonJson, timedOut });
    };
    // 'close' waits for every holder of the output pipes, so a helper the CLI left running would hang
    // the run forever: once the CLI is gone, give its last output a moment, then stop what's left.
    child.on('exit', (code) => {
      graceTimer = setTimeout(() => {
        killTree(child, 'SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code);
      }, EXIT_GRACE_MS);
    });
    child.on('close', finish);
  });
}
