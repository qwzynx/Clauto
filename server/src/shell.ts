// Clauto's desktop app (app/) runs this server in an Electron utility process and talks to it over the process's
// parentPort: the app owns the windows (Clauto's own and the desktop widget), the server asks it for them.
import type { WidgetLauncher } from './widget.ts';

/** What the desktop app tells the server. */
export type FromShell = { type: 'widget-ready' } | { type: 'widget-exit'; code: number | null; output: string } | { type: 'quit' };
/** What the server asks of the desktop app. */
export type ToShell = { type: 'widget'; on: true; url: string } | { type: 'widget'; on: false } | { type: 'show' };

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
