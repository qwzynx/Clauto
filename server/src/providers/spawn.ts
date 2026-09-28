import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface SpawnJsonOptions {
  bin: string;
  args: string[];
  cwd: string;
  stdin?: string;
  signal?: AbortSignal;
  onJson: (obj: Record<string, unknown>) => void;
}

export interface SpawnJsonResult {
  code: number | null;
  stderrTail: string;
  killed: boolean;
  nonJson: string[];
}

/** Run a CLI that prints one JSON object per line, feeding each to onJson. */
export function spawnJsonLines(opts: SpawnJsonOptions): Promise<SpawnJsonResult> {
  return new Promise((resolve) => {
    const child = spawn(opts.bin, opts.args, {
      cwd: opts.cwd,
      env: { ...process.env, CLAUTO: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    const nonJson: string[] = [];
    let killed = false;
    let killTimer: NodeJS.Timeout | undefined;

    const kill = () => {
      killed = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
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

    child.on('close', (code) => {
      clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', kill);
      rl.close();
      resolve({ code, stderrTail: stderr.trim(), killed, nonJson });
    });
  });
}

export function runCapture(bin: string, args: string[], timeoutMs = 20000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => (out += d.toString()));
    child.on('error', reject);
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}
