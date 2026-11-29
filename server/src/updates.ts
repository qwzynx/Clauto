import crossSpawn from 'cross-spawn';
import { randomUUID } from 'node:crypto';
import type { UpdateStatus } from '../../shared/types.ts';
import { killTree, npmEnv } from './platform.ts';
import { webBuiltAtHead } from './launcher.ts';

/** Run without blocking the API, showing a console, or asking for credentials at startup. */
export function updateCommand(root: string, command: string, args: string[], timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = crossSpawn(command, args, {
      cwd: root,
      windowsHide: true,
      env: { ...npmEnv(), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let error = '';
    const timer = setTimeout(() => {
      killTree(child);
      reject(new Error(`${command} timed out. Check your connection and try again.`));
    }, timeout);
    child.stdout!.on('data', (data) => (output = (output + data).slice(-32_000)));
    child.stderr!.on('data', (data) => (error = (error + data).slice(-32_000)));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output.trim());
      else reject(new Error(error.trim() || `${command} ${args.join(' ')} failed`));
    });
  });
}

export interface UpdateCheck {
  currentCommit: string;
  latestCommit: string;
  commitsBehind: number;
  /** The web build isn't from HEAD: `clauto update` would rebuild and restart even with nothing to pull. */
  needsBuild: boolean;
  /** The installed desktop app (shellUpdates in shell.ts): the release an update would install, and where to get it by hand. */
  latestVersion?: string | null;
  downloadUrl?: string | null;
}

/**
 * Whether `clauto update` has anything to do: new commits on the upstream it pulls from, or a web build that
 * isn't from HEAD. Compares commits, since pre-release installs all report the same package version. Only
 * fetches: nothing in the checkout changes.
 */
export async function checkForUpdates(root: string): Promise<UpdateCheck> {
  const git = (...args: string[]) => updateCommand(root, 'git', args);
  let branch: string;
  let remote: string;
  try {
    branch = await git('symbolic-ref', '--quiet', '--short', 'HEAD');
    remote = await git('config', '--get', `branch.${branch}.remote`);
    await git('rev-parse', '--verify', '@{upstream}');
  } catch {
    throw new Error('Updates require a Git checkout on a branch with a configured upstream. Use the installer to update this copy.');
  }
  if (remote === '.') throw new Error('This branch tracks a local branch. Configure a remote upstream to check for updates.');
  await git('fetch', '--quiet', '--no-tags', '--', remote);
  const currentCommit = await git('rev-parse', 'HEAD');
  const latestCommit = await git('rev-parse', '@{upstream}');
  const behind = Number(await git('rev-list', '--count', 'HEAD..@{upstream}'));
  return { currentCommit, latestCommit, commitsBehind: behind, needsBuild: !webBuiltAtHead(root) };
}

export interface UpdateDriver {
  check(): Promise<UpdateCheck>;
  /** Runs the same steps as `clauto update`, without its restart. */
  install(progress: (message: string) => void): Promise<void>;
  restart(): void | Promise<void>;
}

export class UpdateConflict extends Error {}

/** Shared by startup checks and all connected sidebars. Only one check or install runs at a time. */
export class Updates {
  status: UpdateStatus = {
    instanceId: randomUUID(),
    state: 'idle', checkedAt: null, currentCommit: null, latestCommit: null,
    commitsBehind: 0, canUpdate: false, message: '', error: null,
  };
  private checking: Promise<UpdateStatus> | null = null;
  private starting = false;
  private retryInstall = false;
  private driver: UpdateDriver;
  private changed: () => void;
  private canInstall: () => boolean;

  constructor(driver: UpdateDriver, changed: () => void, canInstall: () => boolean = () => true, pendingInstall = false) {
    this.driver = driver;
    this.changed = changed;
    this.canInstall = canInstall;
    this.retryInstall = pendingInstall;
  }

  get busy() { return this.status.state === 'updating' || this.status.state === 'restarting'; }
  /** Persisted by the app so a failed install remains retryable after a server restart. */
  get pendingInstall() { return this.retryInstall; }

  private set(change: Partial<UpdateStatus>) {
    this.status = { ...this.status, ...change };
    this.changed();
  }

  check(fresh = true): Promise<UpdateStatus> {
    if (this.busy) return Promise.resolve(this.status);
    if (this.checking) return this.checking;
    // Opening the UI immediately after the server starts shares its startup check.
    if (!fresh && this.status.checkedAt && Date.now() - this.status.checkedAt < 10_000) return Promise.resolve(this.status);
    this.set({ state: 'checking', canUpdate: false, message: 'Checking for updates…', error: null });
    this.checking = this.driver.check().then((result) => {
      const { needsBuild, ...commits } = result;
      const available = commits.commitsBehind > 0 || needsBuild || this.retryInstall;
      this.set({
        ...commits,
        state: available ? 'available' : 'current',
        checkedAt: Date.now(), canUpdate: available,
        message: this.retryInstall ? 'Retry the update to finish installing it.' : commits.commitsBehind > 0 ? 'An update is available.' : needsBuild ? 'Clauto needs a rebuild to run the latest code.' : 'Clauto is up to date.',
        error: null,
      });
      return this.status;
    }).catch((e: unknown) => {
      this.set({ state: 'error', checkedAt: Date.now(), canUpdate: false, message: 'Could not check for updates.', error: String(e instanceof Error ? e.message : e) });
      return this.status;
    }).finally(() => { this.checking = null; });
    return this.checking;
  }

  async start(): Promise<UpdateStatus> {
    if (this.busy || this.starting) throw new UpdateConflict('An update is already in progress.');
    this.starting = true;
    try {
      const status = await this.check();
      if (status.error) throw new UpdateConflict(status.error);
      if (!status.canUpdate) return status;
      if (!this.canInstall()) throw new UpdateConflict('A task, prompt or review is running. Wait for it to finish before updating.');
      this.retryInstall = true;
      this.set({ state: 'updating', canUpdate: false, message: 'Downloading the update…', error: null });
      void this.install();
      return this.status;
    } finally {
      this.starting = false;
    }
  }

  /** `clauto update`, then always a restart, so the app runs the code that is on disk. */
  private async install() {
    try {
      await this.driver.install((message) => this.set({ message }));
      this.retryInstall = false;
      this.set({ state: 'restarting', message: 'Restarting Clauto…' });
      await this.driver.restart();
    } catch (e) {
      this.retryInstall = true;
      this.set({ state: 'error', canUpdate: true, message: 'The update failed.', error: String(e instanceof Error ? e.message : e) });
    }
  }
}
