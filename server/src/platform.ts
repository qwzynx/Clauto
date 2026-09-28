// Small OS helpers so the rest of the server doesn't branch on process.platform everywhere.
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, extname, join } from 'node:path';

export const isWin = process.platform === 'win32';
export const isMac = process.platform === 'darwin';

/** Full path of a command on PATH (trying PATHEXT on Windows), or null. */
export function which(cmd: string, path = process.env.PATH ?? ''): string | null {
  const exts = isWin && !extname(cmd) ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = join(dir, cmd + ext);
      try {
        if (statSync(full).isFile()) return full;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/**
 * Stop a child and whatever it started. Windows has no signals, and a CLI
 * launched through a .cmd shim sits under cmd.exe, so kill the whole tree.
 */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
  if (isWin && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
  } else {
    child.kill(signal);
  }
}

/** Blocking sleep for the few synchronous CLI paths that need to wait a moment. */
export function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
