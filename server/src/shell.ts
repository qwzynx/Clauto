// Clauto's desktop app (app/) runs this server in an Electron utility process and talks to it over the process's
// parentPort: the app owns the windows (Clauto's own and the desktop widget), the server asks it for them.
import type { Settings } from '../../shared/types.ts';
import type { UpdateCheck, UpdateDriver } from './updates.ts';
import type { WidgetLauncher } from './widget.ts';

/** A step of updating the installed app (app/updater.js): look for a release, download it, or install it and restart. */
export type UpdateStep = 'check' | 'download' | 'install';
/** What the app's `check` found. */
export interface AppRelease {
  current: string;
  latest: string;
  available: boolean;
  /** Set where the app can't install the release itself (macOS, unsigned): the release's page. */
  downloadUrl: string | null;
}

/** What the desktop app tells the server. */
export type FromShell =
  | { type: 'widget-ready' }
  | { type: 'widget-exit'; code: number | null; output: string }
  | { type: 'quit' }
  | { type: 'update-reply'; id: number; ok: true; result?: AppRelease }
  | { type: 'update-reply'; id: number; ok: false; error: string }
  | { type: 'update-progress'; message: string };
/** What the server asks of the desktop app. */
export type ToShell =
  | { type: 'widget'; on: true; url: string }
  | { type: 'widget'; on: false }
  | { type: 'show' }
  // beta: a check that also looks at the betas built from main (Settings' betaUpdates).
  | { type: 'update'; id: number; step: UpdateStep; beta?: boolean };

interface ParentPort {
  postMessage(message: ToShell): void;
  on(event: 'message', fn: (e: { data: FromShell }) => void): void;
}

/** The desktop app's end, or null when the server runs on its own (`clauto serve`, the service). */
const port = (process as { parentPort?: ParentPort }).parentPort ?? null;

export const inShell = port !== null;

export function onShell<T extends FromShell['type']>(type: T, fn: (message: Extract<FromShell, { type: T }>) => void) {
  port?.on('message', (e) => {
    if (e.data?.type === type) fn(e.data as Extract<FromShell, { type: T }>);
  });
}

/** Settings' "Background service" when the desktop app is it (serviceInfo in service.ts otherwise). */
export const shellService = {
  kind: 'app',
  installed: true,
  bootSupported: false,
  description: "Runs in Clauto's desktop app, which starts when you sign in and stays in the tray when its window is closed. Start at login is in the tray icon's menu.",
  installCommand: '',
};

/** Bring Clauto's own window to the front. */
export const showShellWindow = () => port?.postMessage({ type: 'show' });

/** The desktop widget as a window of the desktop app, which already has Electron: nothing to install or spawn. */
export function shellWidget(): WidgetLauncher {
  let current: { ready: () => void; exit: (code: number | null, output: string) => void } | null = null;
  onShell('widget-ready', () => current?.ready());
  onShell('widget-exit', (m) => {
    const on = current;
    current = null;
    on?.exit(m.code, m.output);
  });
  return {
    problem: () => null,
    installed: () => true,
    install: async () => {},
    start(url, on) {
      current = on;
      port!.postMessage({ type: 'widget', on: true, url });
      return {
        stop: () => {
          current = null;
          port!.postMessage({ type: 'widget', on: false });
        },
      };
    },
  };
}

/**
 * Updates for the installed desktop app, which has no Git checkout to pull: the app gets Clauto's releases from
 * GitHub (app/updater.js), and the server's Updates (updates.ts) asks it for each step. The app sets
 * CLAUTO_APP_UPDATES when it is installed; run from a checkout (`npm start` in app/), the checkout updates as usual.
 */
export const appUpdates = inShell && process.env.CLAUTO_APP_UPDATES === '1';

/**
 * Downloading a beta is choosing the betas: an app that only looks for releases would stay on it until one newer
 * than it is out. So Beta updates goes on as a beta first runs here, once: switched off in Settings after that, it stays off.
 */
export function followBetas(db: { getMeta<T>(key: string, fallback: T): T; setMeta(key: string, value: unknown): void; getSettings(): Settings; saveSettings(s: Settings): void }, version: string) {
  const beta = version.includes('-');
  if (beta === db.getMeta('onBeta', false)) return;
  db.setMeta('onBeta', beta);
  if (beta) db.saveSettings({ ...db.getSettings(), betaUpdates: true });
}

export function shellUpdates(beta: () => boolean): UpdateDriver {
  let next = 0;
  const waiting = new Map<number, { resolve: (r: AppRelease | undefined) => void; reject: (e: Error) => void }>();
  let progress: ((message: string) => void) | null = null;
  onShell('update-reply', (m) => {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.ok) w?.resolve(m.result);
    else w?.reject(new Error(m.error));
  });
  onShell('update-progress', (m) => progress?.(m.message));
  const ask = (step: UpdateStep) =>
    new Promise<AppRelease | undefined>((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      port!.postMessage({ type: 'update', id, step, ...(step === 'check' && { beta: beta() }) });
    });
  return {
    async check(): Promise<UpdateCheck> {
      const r = (await ask('check'))!;
      return {
        currentCommit: r.current,
        latestCommit: r.latest,
        commitsBehind: r.available ? 1 : 0,
        needsBuild: false,
        latestVersion: r.available ? r.latest : null,
        downloadUrl: r.available ? r.downloadUrl : null,
      };
    },
    async install(onProgress) {
      progress = onProgress;
      try {
        await ask('download');
      } finally {
        progress = null;
      }
    },
    // The app quits, stopping this server the usual way, installs the release and starts again.
    async restart() {
      await ask('install');
    },
  };
}
