// Starting Clauto with the computer. The installed app does it itself, as an ordinary startup app (Windows'
// Settings › Apps › Startup, macOS's Login Items, the desktop's autostart folder on Linux), in place of the
// background service `clauto install` set up (server/src/service.ts), which it takes over on its first start.
import { app } from 'electron';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const linux = process.platform === 'linux';
/** Started at login, the app stays in the tray (see `hidden` in main.js). */
const ARGS = ['--hidden'];

const configDir = () => process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
const autostartFile = () => join(configDir(), 'autostart/clauto.desktop');

/** What starts the app: the installed app (an AppImage from where it is kept), or Electron with this folder in development. */
function launch() {
  const path = process.env.APPIMAGE ?? process.execPath;
  return { path, args: app.isPackaged ? ARGS : [app.getAppPath(), ...ARGS] };
}

export function startsAtLogin() {
  if (linux) return existsSync(autostartFile());
  return app.getLoginItemSettings(launch()).openAtLogin;
}

export function setStartsAtLogin(on) {
  if (!linux) return app.setLoginItemSettings({ openAtLogin: on, ...launch() });
  if (!on) return rmSync(autostartFile(), { force: true });
  const { path, args } = launch();
  const q = (s) => `"${s.replace(/(["\\$`])/g, '\\$1')}"`;
  mkdirSync(dirname(autostartFile()), { recursive: true });
  writeFileSync(autostartFile(), ['[Desktop Entry]', 'Type=Application', 'Name=Clauto', `Exec=${[path, ...args].map(q).join(' ')}`, 'X-GNOME-Autostart-enabled=true', ''].join('\n'));
}

/**
 * On the installed app's first start, it starts with the computer, as the background service did. Only once:
 * turned off in the tray's menu, it stays off. `marker` records that it was done.
 */
export function startAtLoginByDefault(marker) {
  if (!app.isPackaged) return;
  if (existsSync(marker)) {
    // An updated AppImage can come with a new file name (it has the version in it): the autostart entry follows it.
    if (linux && process.env.APPIMAGE && startsAtLogin()) setStartsAtLogin(true);
    return;
  }
  setStartsAtLogin(true);
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, JSON.stringify({ startAtLogin: true, at: new Date().toISOString() }));
}

/** The file of the background service `clauto install` set up on this computer (serviceFile in server/src/service.ts), or null. */
export function oldService() {
  const file =
    process.platform === 'win32'
      ? join(process.env.APPDATA ?? join(homedir(), 'AppData/Roaming'), 'Microsoft/Windows/Start Menu/Programs/Startup/Clauto.vbs')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library/LaunchAgents/com.clauto.server.plist')
        : join(configDir(), 'systemd/user/clauto.service');
  return existsSync(file) ? file : null;
}
