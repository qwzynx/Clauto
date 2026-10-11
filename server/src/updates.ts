import crossSpawn from 'cross-spawn';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

export const webBuilt = (root: string) => existsSync(join(root, 'web/dist/index.html'));
const builtMarker = (root: string) => join(root, 'web/dist/.built-commit');
const headCommit = (root: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();

/** The sidebar and terminal updater must agree about whether the installed build is current. */
export function webBuiltAtHead(root: string, commit?: string): boolean {
  try {
    return webBuilt(root) && readFileSync(builtMarker(root), 'utf8').trim() === (commit ?? headCommit(root));
  } catch {
    return false;
  }
}

export function markBuilt(root: string) {
  try { writeFileSync(builtMarker(root), headCommit(root)); } catch {
    // A copy without Git metadata will be rebuilt on the next update.
  }
}

export interface UpdateCheck {
  currentCommit: string;
  latestCommit: string;
  commitsBehind: number;
  needsBuild: boolean;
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
  const behind = Number(await git('rev-list', '--count', 'HEAD..@{upstream}'));
  return { currentCommit, latestCommit, commitsBehind: behind, needsBuild: !webBuiltAtHead(root, currentCommit) };
}

export interface UpdateDriver {
  check(): Promise<UpdateCheck>;
  /** False means the terminal updater found nothing to install or rebuild. */
  install(progress: (message: string) => void, retry: boolean): Promise<boolean | void>;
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
      const available = result.commitsBehind > 0 || result.needsBuild || this.retryInstall;
      this.set({
        currentCommit: result.currentCommit, latestCommit: result.latestCommit, commitsBehind: result.commitsBehind,
        state: available ? 'available' : 'current',
        checkedAt: Date.now(), canUpdate: available,
        message: this.retryInstall ? 'Retry the update to finish installing it.' : result.needsBuild && !result.commitsBehind ? 'The app needs to be rebuilt. Update to finish installing it.' : available ? 'An update is available.' : 'Clauto is up to date.',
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
      // Checks are advisory. A click runs the terminal update pipeline even if a previous
      // check said "current" or failed; git pull decides whether the checkout can advance.
      if (this.checking) await this.checking;
      if (!this.canInstall()) throw new UpdateConflict('A task, prompt or review is running. Wait for it to finish before updating.');
      const retry = this.retryInstall;
      this.retryInstall = true;
      this.set({ state: 'updating', canUpdate: false, message: 'Downloading the update…', error: null });
      void this.install(retry);
      return this.status;
    } finally {
      this.starting = false;
    }
  }

  private async install(retry: boolean) {
    try {
      const updated = await this.driver.install((message) => this.set({ message }), retry);
      this.retryInstall = false;
      if (updated === false) {
        this.set({ state: 'current', canUpdate: false, checkedAt: Date.now(), message: 'Clauto is up to date.', error: null });
        return;
      }
      this.set({ state: 'restarting', message: 'Restarting Clauto…' });
      await this.driver.restart();
    } catch (e) {
      this.retryInstall = true;
      this.set({ state: 'error', canUpdate: this.retryInstall, message: 'The update failed.', error: String(e instanceof Error ? e.message : e) });
    }
  }
}
