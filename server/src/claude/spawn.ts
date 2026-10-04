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
}

/** After the CLI itself has exited, how long a helper it left behind may keep the output pipes open. */
const EXIT_GRACE_MS = 3000;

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
    let killTimer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;

    const kill = () => {
      killed = true;
      killTree(child);
      killTimer = setTimeout(() => killTree(child, 'SIGKILL'), 5000);
    };
    if (opts.signal?.aborted) kill();
    opts.signal?.addEventListener('abort', kill, { once: true });

    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const t = line.trim();
      if (!t) return;
      try {
        opts.onJson(JSON.parse(t));
      } catch {
        nonJson.push(t);
      }
    });
    child.stderr.on('data', (d) => {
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
      opts.signal?.removeEventListener('abort', kill);
      untrack();
      rl.close();
      resolve({ code, stderrTail: stderr.trim(), killed, nonJson });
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
