// Restart on code changes: the server exits once its own sources change and the
// service manager (systemd, launchd, or `clauto supervise` on Windows) starts it
// again on the new code. Only for a supervised server; nothing would restart a bare `serve`.
import { watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './service.ts';

/** A git checkout or pull touches many files at once; wait for it to settle. */
const SETTLE_MS = 2000;
const IDLE_POLL_MS = 2000;

export const codeDirs = () => [join(repoRoot(), 'server/src'), join(repoRoot(), 'shared')];

export interface Drainable {
  /** Stop taking on new work. */
  drain(): void;
  /** Nothing is running that a restart would cut short. */
  idle(): boolean;
  /** An app update will restart explicitly once its install and build have finished. */
  restartBlocked?(): boolean;
}

/** Exit once a .ts file under `dirs` changes, after running work has finished. */
export function exitOnCodeChange(server: Drainable, dirs = codeDirs(), exit: () => void = () => process.exit(0)): FSWatcher[] {
  let timer: NodeJS.Timeout | null = null;
  const watchers = dirs.map((dir) =>
    watch(dir, { recursive: true }, (_event, file) => {
      if (!file?.endsWith('.ts')) return;
      if (server.restartBlocked?.()) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(restart, SETTLE_MS);
    }),
  );

  function restart() {
    if (server.restartBlocked?.()) {
      timer = setTimeout(restart, IDLE_POLL_MS);
      return;
    }
    for (const w of watchers) w.close();
    server.drain();
    console.log('Code changed: restarting once running work finishes.');
    const check = () => (server.idle() ? exit() : void setTimeout(check, IDLE_POLL_MS));
    check();
  }

  return watchers;
}
