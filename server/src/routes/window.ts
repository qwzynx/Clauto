// Clauto's own window on this computer: opening it, and what a page or `clauto open` needs to know about it.
import { AppWindow } from '../appWindow.ts';
import { inShell } from '../shell.ts';
import { electronLauncher, electronPath, installingRuntime } from '../widget.ts';
import type { WindowInfo } from '../../../shared/types.ts';
import type { RouteDeps } from './deps.ts';

export function registerWindowRoutes(d: RouteDeps) {
  const { app } = d;
  const appWindow = AppWindow.real(d.windows, () => d.settings().appWindow);

  const info = (): WindowInfo => ({
    kind: inShell ? 'app' : 'service',
    runtime: inShell || electronPath() !== null,
    installing: installingRuntime(),
    open: d.windows.count > 0,
    mode: d.settings().appWindow,
  });

  // Clauto as its own app window on this computer, the way `clauto open` and the launcher open it (the desktop
  // widget's "Open Clauto"). Only for a page on this computer: it opens a window here, not where the request came from.
  app.post('/api/open-window', async (c) => {
    if (!d.local(c)) return c.json({ error: 'Clauto opens its window only for this computer' }, 403);
    // The address the page itself is on (in development, the Vite server), so the window shows the same UI.
    const host = c.req.header('host') ?? `localhost:${d.port}`;
    const url = `http://${host}`;
    if (d.openWindow) {
      await d.openWindow(url);
      return c.json({ ok: true });
    }
    return c.json({ ok: true, opened: await appWindow.open(url) });
  });

  // Only this computer has the window: another device has nothing to choose or install here.
  app.get('/api/window', (c) => (d.local(c) ? c.json(info()) : c.json({ error: "Clauto's window is on the computer it runs on" }, 403)));

  // The desktop runtime (Electron) that Clauto's window and the widget run on, installed on request.
  app.post('/api/window/runtime', (c) => {
    if (!d.local(c)) return c.json({ error: 'The desktop runtime is installed only from this computer' }, 403);
    if (!info().runtime && !installingRuntime()) {
      void electronLauncher()
        .install()
        .then(
          () => d.hub.send({ type: 'toast', level: 'info', title: 'Desktop window installed', body: 'Clauto now opens in a window of its own.' }),
          (e) => d.hub.send({ type: 'toast', level: 'error', title: "Couldn't install the desktop window", body: (e as Error).message.slice(-300) }),
        )
        .finally(() => d.pushState());
    }
    return c.json(info(), 202);
  });
}
