import crossSpawn from 'cross-spawn';
import type { UpdateStatus } from '../../shared/types.ts';
import { killTree, npmEnv } from './platform.ts';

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
  problem: string | null;
}

/** Compare commits, since pre-release installs all report the same package version. */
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
  const [ahead, behind] = (await git('rev-list', '--left-right', '--count', 'HEAD...@{upstream}')).split(/\s+/).map(Number);
  const dirty = await git('status', '--porcelain', '--untracked-files=normal');
  const problem = dirty
    ? 'Clauto has local changes. Commit or move them before updating.'
    : ahead > 0
      ? 'Clauto has local commits. Bring this branch in sync with its upstream before updating.'
      : null;
  return { currentCommit, latestCommit, commitsBehind: behind, problem };
}

export interface UpdateDriver {
  check(): Promise<UpdateCheck>;
  install(progress: (message: string) => void): Promise<void>;
  restart(): void | Promise<void>;
}

export class UpdateConflict extends Error {}

/** Shared by startup checks and all connected sidebars. Only one check or install runs at a time. */
export class Updates {
  status: UpdateStatus = {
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
      const available = result.commitsBehind > 0 || this.retryInstall;
      this.set({
        currentCommit: result.currentCommit, latestCommit: result.latestCommit, commitsBehind: result.commitsBehind,
        state: available ? 'available' : 'current',
        checkedAt: Date.now(), canUpdate: available && !result.problem,
        message: this.retryInstall ? 'Retry the update to finish installing it.' : available ? 'An update is available.' : 'Clauto is up to date.',
        error: result.problem,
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
      if (status.state === 'current') return status;
      if (!status.canUpdate) throw new UpdateConflict('Check for updates before updating.');
      if (!this.canInstall()) throw new UpdateConflict('A task, prompt or review is running. Wait for it to finish before updating.');
      this.retryInstall = true;
      this.set({ state: 'updating', canUpdate: false, message: 'Downloading the update…', error: null });
      void this.install();
      return this.status;
    } finally {
      this.starting = false;
    }
  }

  private async install() {
    try {
      await this.driver.install((message) => this.set({ message }));
      this.retryInstall = false;
      this.set({ state: 'restarting', message: 'Restarting Clauto…' });
      await this.driver.restart();
    } catch (e) {
      this.set({ state: 'error', canUpdate: this.retryInstall, message: 'The update failed.', error: String(e instanceof Error ? e.message : e) });
    }
  }
}
