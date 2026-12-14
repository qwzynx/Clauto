// The desktop widget as the app shows it: one of its own windows (desktop/widget.js), except on Linux under Wayland. A
// Wayland window can't place itself at the screen's edge, stay above others or find the mouse, which the widget all
// needs, while the app's own window is better off as one. There the widget is this same app started once more
// (entry.js) as an X11 program, as a Clauto server without the app does it (electronLauncher in server/src/widget.ts).
import { app } from 'electron';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { hideWidget as hide, showWidget as show } from '../desktop/widget.js';

const apart = process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY && !!process.env.DISPLAY;
/** Printed by desktop/main.js once the widget shows. */
const READY = 'clauto-widget: ready';
const TAIL = 4000;
const STOP_MS = 2000;

let child = null;
/** Once the last one has ended: the next can't start while it holds the widget's single-instance lock. */
let ended = Promise.resolve();
let asked = 0;

/** `exit` hears of a widget that stopped by itself, when it is a program of its own. */
export async function showWidget(url, { ready, open, exit }) {
  if (!apart) return show(url, { ready, open });
  hideWidget();
  const mine = asked;
  await ended;
  if (mine !== asked) return;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [
    // Run from the repository, the app's folder comes first; installed, the program is the app.
    ...(app.isPackaged ? [] : [app.getAppPath()]),
    ...process.argv.filter((a) => a === '--no-sandbox'),
    // Only as a switch here: set by the program itself, it comes too late for the graphics process.
    '--ozone-platform=x11',
    '--clauto-mode=widget',
    `--clauto-url=${url}`,
    `--clauto-parent=${process.pid}`,
    `--clauto-data=${join(app.getPath('userData'), 'widget')}`,
  ];
  const p = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child = p;
  let out = '';
  let told = false;
  for (const s of [p.stdout, p.stderr])
    s.on('data', (d) => {
      out = (out + d).slice(-TAIL);
      if (told || child !== p || !out.includes(READY)) return;
      told = true;
      ready();
    });
  p.on('error', (e) => (out += `\n${e.message}`));
  ended = new Promise((done) =>
    p.on('close', (code) => {
      done();
      if (child !== p) return;
      child = null;
      exit(code, out.replace(READY, '').trim());
    }),
  );
}

export function hideWidget() {
  if (!apart) return hide();
  asked++;
  const p = child;
  child = null;
  if (!p) return;
  p.kill();
  setTimeout(() => p.exitCode === null && p.signalCode === null && p.kill('SIGKILL'), STOP_MS).unref();
}
