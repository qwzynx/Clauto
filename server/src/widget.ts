// The desktop widget: a small always-on-top window on this computer's desktop, outside the browser, showing
// how much of the 5-hour limit is used, and each provider's 5-hour and weekly use when it is opened. It is the web UI's #/widget page in a frameless Electron
// window (desktop/), which Clauto installs the first time it is turned on and runs while it is on.
import { execFile, spawn } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { WidgetStatus } from '../../shared/types.ts';
import type { Hub } from './hub.ts';
import { desktopSession, isWin, killPid, killTree, npmEnv, trackChild } from './platform.ts';
import { repoRoot } from './service.ts';

const TAIL = 2000;
/** What desktop/main.js prints once its window is showing. */
const READY = 'clauto-widget: ready';

export interface WidgetHandlers {
  ready: () => void;
  /** It stopped by itself; `output` is the end of what it printed. */
  exit: (code: number | null, output: string) => void;
}

/** Installs and starts the widget's window; the tests stand in a fake for it. */
export interface WidgetLauncher {
  /** Why it can't be shown on this computer right now, or null. It is asked again until it can. */
  problem(): string | null | Promise<string | null>;
  installed(): boolean;
  install(): Promise<void>;
  start(url: string, on: WidgetHandlers): { stop(): void };
}

/** How a widget that stopped by itself is started again: the wait before each restart, and when it is given up on. */
export interface RestartPolicy {
  backoffMs: number[];
  /** Given up after this many exits within `windowMs`. */
  maxExits: number;
  windowMs: number;
  /** How often a widget that can't be shown yet (no one has signed in to the desktop) is tried again. */
  problemMs?: number;
  /** When another widget was already there: tried again after this long, a few times (see HELD_TRIES). */
  heldMs?: number;
}
const DEFAULT_RESTARTS: RestartPolicy = { backoffMs: [2000, 10_000, 30_000], maxExits: 3, windowMs: 10 * 60_000 };
const PROBLEM_MS = 10_000;
/** One left behind by a server that was killed goes within a few seconds (desktop/main.js). */
const HELD_MS = 5000;
const HELD_TRIES = 4;
/** An install that has not finished by then is stuck (a download that hangs), and is ended. */
const INSTALL_TIMEOUT_MS = 10 * 60_000;

const tail = (s: string, lines = 8) => s.trim().split('\n').slice(-lines).join('\n');

export class DesktopWidget {
  status: WidgetStatus = { state: 'off', error: null };
  private proc: { stop(): void } | null = null;
  private installing: Promise<void> | null = null;
  /** Bumped by every sync, so a start that an install held up is dropped once the widget was turned off meanwhile. */
  private gen = 0;
  private hub: Hub;
  private url: () => string;
  private changed: () => void;
  private launcher: WidgetLauncher;
  private restarts: RestartPolicy;
  /** When it stopped by itself lately, and the restart that is waiting for its turn. */
  private exits: number[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  /** Starts in a row that found another widget already there. */
  private held = 0;

  constructor(hub: Hub, url: () => string, changed: () => void, launcher: WidgetLauncher = electronLauncher(), restarts: RestartPolicy = DEFAULT_RESTARTS) {
    this.hub = hub;
    this.url = url;
    this.changed = changed;
    this.launcher = launcher;
    this.restarts = restarts;
  }

  /** Run the widget or stop it, as the setting says. Resolves once it is started (or failed), not once its window shows. */
  async sync(on: boolean): Promise<WidgetStatus> {
    if (on && (this.proc || this.status.state === 'installing')) return this.status;
    const gen = ++this.gen;
    // Turned on again while a restart waits: no need to wait any longer.
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (!on) {
      this.stop();
      return this.status;
    }
    return this.begin(gen);
  }

  /** Try it again after `ms`, unless it was turned off or on meanwhile. */
  private again(gen: number, ms: number) {
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (gen === this.gen && !this.proc) void this.begin(gen);
    }, ms);
  }

  /** Install it if it isn't, and start it; while there is nowhere to show it, keep trying. */
  private async begin(gen: number): Promise<WidgetStatus> {
    let problem = this.launcher.problem();
    if (problem instanceof Promise) {
      if (this.status.state === 'off') this.set('starting');
      problem = await problem;
      if (gen !== this.gen) return this.status;
    }
    if (problem) {
      this.again(gen, this.restarts.problemMs ?? PROBLEM_MS);
      return this.fail(problem);
    }
    if (!this.launcher.installed()) {
      this.set('installing');
      try {
        await (this.installing ??= this.launcher.install().finally(() => (this.installing = null)));
      } catch (e) {
        return gen === this.gen ? this.fail(`Couldn't install the desktop widget. ${(e as Error).message}`) : this.status;
      }
      if (gen !== this.gen) return this.status;
    }
    return this.launch(gen);
  }

  /** Start the widget's process; when it stops by itself, start it again after a wait, or give up. */
  private launch(gen: number): WidgetStatus {
    this.set('starting');
    let proc: { stop(): void } | null = null;
    let shown = false;
    try {
      proc = this.launcher.start(this.url(), {
        ready: () => {
          shown = true;
          this.held = 0;
          if (proc && this.proc === proc) this.set('running');
        },
        exit: (code, output) => {
          if (!proc || this.proc !== proc) return; // stopped on purpose
          this.proc = null;
          // Another widget already holds the single-instance lock: it shows the widget, there is nothing to start.
          // Unless it was left behind by a server that was killed: then it goes in a moment, and this one is needed.
          if (code === 0 && !shown) {
            if (this.held++ < HELD_TRIES) this.again(gen, this.restarts.heldMs ?? HELD_MS);
            return void this.set('running');
          }
          const now = Date.now();
          this.exits = [...this.exits.filter((t) => now - t < this.restarts.windowMs), now];
          if (this.exits.length < this.restarts.maxExits) {
            const wait = this.restarts.backoffMs[Math.min(this.exits.length - 1, this.restarts.backoffMs.length - 1)] ?? 0;
            this.set('starting');
            this.again(gen, wait);
            return;
          }
          const why = `The desktop widget stopped${code === null ? '' : ` (exit code ${code})`}.${output ? `\n\n${tail(output)}` : ''}`;
          this.fail(why);
          this.hub.send({ type: 'toast', level: 'warn', title: 'Desktop widget stopped', body: why.slice(-300) });
        },
      });
      this.proc = proc;
    } catch (e) {
      return this.fail(`Couldn't start the desktop widget. ${(e as Error).message}`);
    }
    return this.status;
  }

  stop() {
    const proc = this.proc;
    this.proc = null;
    this.gen++;
    this.exits = [];
    this.held = 0;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    proc?.stop();
    if (this.status.state !== 'off') this.set('off');
  }

  private set(state: WidgetStatus['state'], error: string | null = null) {
    if (this.status.state === state && this.status.error === error) return;
    this.status = { state, error };
    this.changed();
  }

  private fail(error: string): WidgetStatus {
    this.set('error', error);
    return this.status;
  }
}

export const desktopDir = () => join(repoRoot(), 'desktop');

/**
 * Whether what is installed in desktop/node_modules differs from desktop/package-lock.json, going by the
 * record npm keeps of what it installed: an update that changed the widget's runtime, or an install that
 * was cut short. Nothing installed at all is not stale: the widget installs it when it is turned on. What the
 * lock file lists for other systems only (koffi has a package for each) is never installed here.
 */
export function desktopStale(dir = desktopDir()): boolean {
  if (!existsSync(join(dir, 'node_modules'))) return false;
  try {
    const want: Record<string, { version?: string; os?: string[]; cpu?: string[] }> = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')).packages ?? {};
    const have: Record<string, { version?: string }> = JSON.parse(readFileSync(join(dir, 'node_modules/.package-lock.json'), 'utf8')).packages ?? {};
    const here = (p: { os?: string[]; cpu?: string[] }) => (!p.os || p.os.includes(process.platform)) && (!p.cpu || p.cpu.includes(process.arch));
    return Object.keys(want).some((k) => k !== '' && here(want[k]) && have[k]?.version !== want[k].version) || Object.keys(have).some((k) => !(k in want));
  } catch {
    return true;
  }
}

/** What `stopDesktopProcesses` found running from the desktop folder's Electron. */
export interface StoppedDesktop {
  /** How many processes were stopped. */
  count: number;
  /** One of them was Clauto's own window (--clauto-mode=window), which the caller may want to open again. */
  window: boolean;
}

const run = (cmd: string, args: string[], timeout: number) =>
  new Promise<string>((res) => execFile(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (_err, out) => res(String(out ?? ''))));

/**
 * Stop what runs from this folder's Electron (the widget, Clauto's own window), so npm can replace its files:
 * Windows won't delete a program's files while it runs. On Linux and macOS files in use can be replaced, but
 * what runs would go on with the old build, so it is stopped there too (SIGTERM; the caller opens the window
 * again afterwards, see `window`).
 */
export async function stopDesktopProcesses(dir = desktopDir()): Promise<StoppedDesktop> {
  if (isWin) {
    const exe = join(dir, 'node_modules', 'electron', 'dist').toLowerCase().replace(/'/g, "''");
    const ps = `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith('${exe}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; if ($_.CommandLine -like '*--clauto-mode=window*') { 'window' } else { 'other' } }`;
    const lines = (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 30_000)).split('\n').map((l) => l.trim()).filter(Boolean);
    // Give Windows a moment to let go of the files of what was stopped.
    if (lines.length) await new Promise((r) => setTimeout(r, 1000));
    return { count: lines.length, window: lines.includes('window') };
  }
  const want = join(dir, 'node_modules', 'electron', 'dist');
  const found: { pid: number; window: boolean }[] = [];
  for (const line of (await run('ps', ['-eo', 'pid=,command='], 10_000)).split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m || Number(m[1]) === process.pid || !m[2].includes(want)) continue;
    found.push({ pid: Number(m[1]), window: m[2].includes('--clauto-mode=window') });
  }
  for (const f of found) killPid(f.pid, 'SIGTERM');
  return { count: found.length, window: found.some((f) => f.window) };
}

/** The Electron binary the desktop folder installed, or null before it is. */
export function electronPath(dir = desktopDir()): string | null {
  try {
    // The electron package's main export is the path of the binary it downloaded; it throws when that failed.
    const path = createRequire(join(dir, 'package.json'))('electron') as unknown;
    return typeof path === 'string' && existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

/** Installs running now, by folder: the widget and Clauto's window share one runtime, so asking twice waits for the same npm. */
const installs = new Map<string, Promise<void>>();

export interface InstallOptions {
  timeoutMs?: number;
  /** What to run in the folder instead of `npm ci` (for the tests). */
  command?: [string, string[]];
}

export function installRuntime(dir: string, o: InstallOptions = {}): Promise<void> {
  const timeoutMs = o.timeoutMs ?? INSTALL_TIMEOUT_MS;
  let p = installs.get(dir);
  if (p) return p;
  p = new Promise<void>((resolve, reject) => {
    // npm ci starts by deleting the folder: nothing may be running from it.
    void stopDesktopProcesses(dir).then(() => {
      // cross-spawn: npm is npm.cmd on Windows
      const [cmd, args] = o.command ?? ['npm', ['ci', '--no-audit', '--no-fund', '--loglevel=error']];
      const child = crossSpawn(cmd, args, { cwd: dir, env: npmEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '';
      let timedOut = false;
      const read = (d: Buffer) => (out = (out + d.toString()).slice(-TAIL));
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      // A download that hangs would leave the install, and what waits for it, stuck for good.
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, timeoutMs);
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) reject(new Error(`Installing the desktop runtime took longer than ${Math.round(timeoutMs / 60_000)} minutes, so it was stopped. Check the internet connection and try again.`));
        else if (code === 0 && electronPath(dir)) resolve();
        else reject(new Error(tail(out) || `npm ci exited with code ${code}.`));
      });
    });
  }).finally(() => installs.delete(dir));
  installs.set(dir, p);
  return p;
}

/** Whether the desktop runtime is being installed right now (by the widget or for Clauto's window). */
export const installingRuntime = (dir = desktopDir()) => installs.has(dir);

const NO_DESKTOP =
  'There is no desktop session on this computer yet, so there is nowhere to show the widget. It appears by itself once you sign in. If you are signed in, your desktop has not told systemd its display: run systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY in a terminal there.';

/** The real thing: Electron from desktop/node_modules, installed with npm on first use. */
export function electronLauncher(dir = desktopDir(), dataDir?: string): WidgetLauncher {
  return {
    problem() {
      const why = (there: boolean) => (there ? null : NO_DESKTOP);
      const there = desktopSession();
      return there instanceof Promise ? there.then(why) : why(there);
    },
    installed: () => electronPath(dir) !== null,
    install: () => installRuntime(dir),
    start(url, on) {
      const exe = electronPath(dir);
      if (!exe) throw new Error('Its desktop runtime (Electron) is missing; turn the widget off and on to install it again.');
      // Set by some editors' terminals; it would run Electron as plain Node, with no window.
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      // A Wayland window can't place itself, stay on top or find the mouse, which the widget all needs; where
      // the desktop also runs XWayland, it shows as an X11 window. Only as a switch on the command line: set
      // from main.js, it comes too late for the graphics process, which crashes.
      const x11 = process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY && !!process.env.DISPLAY;
      const args = [...(x11 ? ['--ozone-platform=x11'] : []), dir, `--clauto-url=${url}`, `--clauto-parent=${process.pid}`, ...(dataDir ? [`--clauto-data=${dataDir}`] : [])];
      // Not windowsHide: on a GUI program that hides its first window.
      const child = spawn(exe, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const untrack = trackChild(child, 'electron');
      let out = '';
      let ready = false;
      const read = (d: Buffer) => {
        out = (out + d.toString()).slice(-TAIL);
        if (!ready && out.includes(READY)) {
          ready = true;
          on.ready();
        }
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      child.on('error', (e) => (out += `\n${e.message}`));
      child.on('close', (code) => {
        untrack();
        on.exit(code, out.replace(READY, '').trim());
      });
      return { stop: () => killTree(child) };
    },
  };
}
