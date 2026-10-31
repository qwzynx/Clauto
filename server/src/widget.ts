// The desktop widget: a small always-on-top window on this computer's desktop, outside the browser, showing
// how much of the 5-hour limit is used, and each provider's 5-hour and weekly use when it is opened. It is the web UI's #/widget page in a frameless Electron
// window (desktop/), which Clauto installs the first time it is turned on and runs while it is on.
import { spawn, spawnSync } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { WidgetStatus } from '../../shared/types.ts';
import type { Hub } from './hub.ts';
import { isMac, isWin, killTree, npmEnv, sleepSync, trackChild } from './platform.ts';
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
  /** Why it can't be shown on this computer at all, or null. */
  problem(): string | null;
  installed(): boolean;
  install(): Promise<void>;
  start(url: string, on: WidgetHandlers): { stop(): void };
}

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

  constructor(hub: Hub, url: () => string, changed: () => void, launcher: WidgetLauncher = electronLauncher()) {
    this.hub = hub;
    this.url = url;
    this.changed = changed;
    this.launcher = launcher;
  }

  /** Run the widget or stop it, as the setting says. Resolves once it is started (or failed), not once its window shows. */
  async sync(on: boolean): Promise<WidgetStatus> {
    if (on && (this.proc || this.status.state === 'installing')) return this.status;
    const gen = ++this.gen;
    if (!on) {
      this.stop();
      return this.status;
    }
    const problem = this.launcher.problem();
    if (problem) return this.fail(problem);
    if (!this.launcher.installed()) {
      this.set('installing');
      try {
        await (this.installing ??= this.launcher.install().finally(() => (this.installing = null)));
      } catch (e) {
        return gen === this.gen ? this.fail(`Couldn't install the desktop widget. ${(e as Error).message}`) : this.status;
      }
      if (gen !== this.gen) return this.status;
    }
    this.set('starting');
    let proc: { stop(): void } | null = null;
    try {
      proc = this.launcher.start(this.url(), {
        ready: () => {
          if (proc && this.proc === proc) this.set('running');
        },
        exit: (code, output) => {
          if (!proc || this.proc !== proc) return; // stopped on purpose
          this.proc = null;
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
    proc?.stop();
    if (this.status.state !== 'off') this.set('off');
  }

  private set(state: WidgetStatus['state'], error: string | null = null) {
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
 * was cut short. Nothing installed at all is not stale: the widget installs it when it is turned on.
 */
export function desktopStale(dir = desktopDir()): boolean {
  if (!existsSync(join(dir, 'node_modules'))) return false;
  try {
    const want: Record<string, { version?: string }> = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')).packages ?? {};
    const have: Record<string, { version?: string }> = JSON.parse(readFileSync(join(dir, 'node_modules/.package-lock.json'), 'utf8')).packages ?? {};
    return Object.keys(want).some((k) => k !== '' && have[k]?.version !== want[k].version) || Object.keys(have).some((k) => !(k in want));
  } catch {
    return true;
  }
}

/**
 * Windows won't delete a program's files while it runs, so a widget still running (or left behind by a
 * crash) would stop npm from replacing them. Stop every process running from this folder's Electron.
 * Elsewhere files in use can be replaced, and nothing needs to stop.
 */
export function stopDesktopProcesses(dir = desktopDir()) {
  if (!isWin) return;
  const exe = join(dir, 'node_modules', 'electron', 'dist').toLowerCase().replace(/'/g, "''");
  const ps = `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith('${exe}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; 1 }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  // Give Windows a moment to let go of the files of what was stopped.
  if (r.stdout?.trim()) sleepSync(1000);
}

/** The Electron binary the desktop folder installed, or null before it is. */
function electronPath(dir: string): string | null {
  try {
    // The electron package's main export is the path of the binary it downloaded; it throws when that failed.
    const path = createRequire(join(dir, 'package.json'))('electron') as unknown;
    return typeof path === 'string' && existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

/** The real thing: Electron from desktop/node_modules, installed with npm on first use. */
export function electronLauncher(dir = desktopDir(), dataDir?: string): WidgetLauncher {
  return {
    problem() {
      if (isWin || isMac || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return null;
      return 'Clauto is running without a desktop session (no DISPLAY or WAYLAND_DISPLAY), so there is nowhere to show the widget. Start Clauto from your desktop, or pass the display to its service: systemctl --user import-environment DISPLAY WAYLAND_DISPLAY, then restart Clauto.';
    },
    installed: () => electronPath(dir) !== null,
    install: () =>
      new Promise<void>((resolve, reject) => {
        // npm ci starts by deleting the folder: nothing may be running from it.
        stopDesktopProcesses(dir);
        // cross-spawn: npm is npm.cmd on Windows
        const child = crossSpawn('npm', ['ci', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir, env: npmEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let out = '';
        const read = (d: Buffer) => (out = (out + d.toString()).slice(-TAIL));
        child.stdout?.on('data', read);
        child.stderr?.on('data', read);
        child.on('error', reject);
        child.on('close', (code) => (code === 0 && electronPath(dir) ? resolve() : reject(new Error(tail(out) || `npm ci exited with code ${code}.`))));
      }),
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
