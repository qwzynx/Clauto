// Opening Clauto's window, decided in one place: in the desktop app its own window, else a window of Clauto's own
// Electron runtime (one at a time), else a browser's app window, which must never be opened twice.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { dataDir } from './db.ts';
import { desktopDir, electronPath } from './widget.ts';
import { focusAppWindow, openAppWindow } from './platform.ts';
import { inShell, showShellWindow } from './shell.ts';
import type { AppWindows } from './routes/deps.ts';

export type WindowOpened = 'shell' | 'own' | 'browser' | 'already-open';

export interface AppWindowDeps {
  /** The server runs inside the packaged desktop app. */
  inShell: boolean;
  /** Ask that app for its window. */
  showShell(): void;
  /** The Electron binary, or null when it is not installed. */
  runtime(): string | null;
  /** Settings.appWindow. */
  mode(): 'own' | 'browser';
  windows: AppWindows;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Start Clauto's own window, or raise it through its single-instance lock. */
  spawnOwn(url: string): void;
  /** A Chrome/Edge/Brave app window, or the default browser. */
  openBrowser(url: string): Promise<void> | void;
  /** Bring an existing browser app window forward where the OS allows. */
  focusBrowser(): Promise<boolean>;
}

/** After the server starts, windows that were open before are still reconnecting: a count of 0 means nothing yet. */
const BOOT_GRACE_MS = 15_000;
const POLL_MS = 250;
/** A browser window just opened takes a moment to load the page and connect. */
const CONNECT_MS = 10_000;

/** The command line of Clauto's own window: desktop/main.js in its window mode. */
export function ownWindowArgs(url: string): string[] {
  return [desktopDir(), '--clauto-mode=window', `--clauto-url=${url}`, `--clauto-data=${join(dataDir(), 'window')}`, '--ozone-platform-hint=auto'];
}

/**
 * Start Clauto's own window with `electron`. A second one started while it is open raises that one (its
 * single-instance lock). The environment is kept as it is: a launcher's activation token (XDG_ACTIVATION_TOKEN,
 * DESKTOP_STARTUP_ID) is what lets the window come to the front.
 */
export function spawnOwnWindow(url: string, electron: string): void {
  // Set by some editors' terminals; it would run Electron as plain Node, with no window.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Not windowsHide: on a GUI program that hides its first window.
  spawn(electron, ownWindowArgs(url), { detached: true, stdio: 'ignore', env })
    .on('error', (e) => console.error('[open]', e))
    .unref();
}

export class AppWindow {
  private deps: AppWindowDeps;
  private inFlight: Promise<WindowOpened> | null = null;
  /** When a browser window was last opened, before it had connected. */
  private browserAt = -Infinity;

  constructor(deps: AppWindowDeps) {
    this.deps = deps;
  }

  /** The real thing, for the server. */
  static real(windows: AppWindows, mode: () => 'own' | 'browser'): AppWindow {
    return new AppWindow({
      inShell,
      showShell: showShellWindow,
      runtime: () => (inShell ? null : electronPath()),
      mode,
      windows,
      now: Date.now,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      spawnOwn: (url) => {
        const exe = electronPath();
        if (exe) spawnOwnWindow(url, exe);
      },
      openBrowser: openAppWindow,
      focusBrowser: focusAppWindow,
    });
  }

  /** Open Clauto's window at `url` (the server's origin, e.g. http://localhost:4711), or bring the one that is open forward. */
  open(url: string): Promise<WindowOpened> {
    const d = this.deps;
    if (d.inShell) {
      d.showShell();
      return Promise.resolve('shell');
    }
    if (d.runtime() && d.mode() === 'own') {
      // Always started: a second launch raises the first one by itself.
      d.spawnOwn(url);
      return Promise.resolve('own');
    }
    // One at a time: a second request while the first still decides gets the same answer, not a second window.
    return (this.inFlight ??= this.browser(url).finally(() => (this.inFlight = null)));
  }

  private async browser(url: string): Promise<WindowOpened> {
    const d = this.deps;
    if (d.windows.count > 0) return this.found();
    const end = d.windows.bootAt + BOOT_GRACE_MS;
    while (d.windows.count === 0 && d.now() < end) {
      await d.sleep(POLL_MS);
      if (d.windows.count > 0) return this.found();
    }
    if (d.now() - this.browserAt < CONNECT_MS) return this.found();
    await d.openBrowser(url);
    this.browserAt = d.now();
    return 'browser';
  }

  private async found(): Promise<WindowOpened> {
    await this.deps.focusBrowser();
    return 'already-open';
  }
}
