// Clauto's desktop widget on its own: the widget window (widget.js) as a small app, which the Clauto server on
// this computer starts and stops (server/src/widget.ts), passing it --clauto-url, --clauto-parent and --clauto-data.
// Clauto's desktop app (app/) shows the same window itself instead.
import { app, session } from 'electron';
import { mkdirSync } from 'node:fs';
import { showWidget } from './widget.js';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const url = arg('clauto-url') ?? 'http://localhost:4711/#/widget';
const parent = Number(arg('clauto-parent'));
const data = arg('clauto-data');

/** What the server waits for to call the widget running (READY in server/src/widget.ts). */
const READY = 'clauto-widget: ready';

app.setName('Clauto widget');
// Its own profile and saved place next to Clauto's data, so a development copy never meets the installed one.
if (data) {
  mkdirSync(data, { recursive: true });
  app.setPath('userData', data);
}
if (!app.requestSingleInstanceLock()) app.exit(0);

app.whenReady().then(async () => {
  app.dock?.hide();
  // The page needs nothing: no camera, notifications or the like.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, done) => done(false));
  // Every start loads the build the server serves now: nothing kept from before an update, in the browser's
  // cache or an offline copy, can stand in for it.
  await Promise.all([
    session.defaultSession.clearCache(),
    session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }),
  ]).catch(() => {});
  showWidget(url, { ready: () => console.log(READY) });
});
app.on('window-all-closed', () => app.quit());

// The server stops this app when it exits, but a crash on Windows leaves children running: go once it is gone.
if (parent > 0) {
  setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch (e) {
      if (e.code === 'ESRCH') app.quit();
    }
  }, 10_000);
}
