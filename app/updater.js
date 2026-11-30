// Updating the installed app from Clauto's GitHub releases with electron-updater. The server's Updates
// (server/src/updates.ts) asks for each step over the utility process's port (shellUpdates in server/src/shell.ts):
// the update button in Settings works the same as for a checkout, it only gets its updates from here.
//
// Each release carries latest*.yml files (written by electron-builder, attached by .github/workflows/release.yml)
// that say what the newest version is and which file to download for each system. Windows (the NSIS installer)
// and Linux (AppImage, .deb, .rpm) download and install it themselves. macOS only lets an app replace itself when
// it is signed with an Apple Developer ID, which Clauto's builds aren't yet, so there the update is a download link.
//
// Two channels, *Beta updates* in Settings: off, the newest release; on, the newest release or beta, whichever is
// newer. Betas are pre-releases built from main (.github/workflows/release.yml), versioned so they sort between the
// release before and the one after (scripts/beta-version.mjs). Neither channel goes back to an older version:
// leaving the betas, the app stays on its beta until a release newer than it is out.
import { app } from 'electron';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater;
const RELEASES = 'https://github.com/qwzynx/Clauto/releases';
/** The system won't let the app install an update itself. */
const byHand = process.platform === 'darwin';

autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;
// To try an update without publishing one: serve a folder that holds a newer build's latest*.yml and files, and
// start the app with CLAUTO_UPDATE_FEED=http://localhost:8000/ (see docs/releasing.md).
if (process.env.CLAUTO_UPDATE_FEED) autoUpdater.setFeedURL({ provider: 'generic', url: process.env.CLAUTO_UPDATE_FEED });

/** Where electron-updater's own messages go. */
export function logUpdatesTo(log) {
  const line = (level) => (m) => log(`[updater] ${level}${m instanceof Error ? m.message : m}\n`);
  autoUpdater.logger = { info: line(''), warn: line('warning: '), error: line('error: '), debug: () => {} };
}

/** electron-updater's errors carry the whole HTTP response: one sentence for Settings instead. */
function plain(e) {
  const text = String(e?.message ?? e);
  if (/(^|HttpError: )404\b/.test(text.trim())) return `No Clauto release found at ${RELEASES}.`;
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|net::ERR_/.test(text)) return "Couldn't reach GitHub. Check your connection and try again.";
  return text.split('\n')[0].trim() || 'The update failed.';
}

const plainly = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (e) {
    throw new Error(plain(e));
  }
};

/** The newest release (or beta) for this system, and whether it is newer than this app (AppRelease in server/src/shell.ts). */
export const check = plainly(async (beta = false) => {
  // Not autoUpdater.channel: that also allows downgrades, and looks for beta*.yml files the releases don't carry.
  autoUpdater.allowPrerelease = beta;
  const result = await autoUpdater.checkForUpdates();
  if (!result) throw new Error('This copy of Clauto has no update information. Download the latest version from ' + RELEASES);
  const latest = result.updateInfo.version;
  const available = result.isUpdateAvailable;
  return { current: app.getVersion(), latest, available, downloadUrl: byHand ? `${RELEASES}/tag/v${latest}` : null };
});

/** Download the release `check` found, telling `progress` how far along it is. */
export const download = plainly(async (progress) => {
  if (byHand) throw new Error(`On macOS, download the new version from ${RELEASES}/latest and replace Clauto in Applications.`);
  let shown = -1;
  const on = ({ percent }) => {
    const now = Math.floor(percent / 5) * 5;
    if (now !== shown) progress(`Downloading the update… ${(shown = now)}%`);
  };
  autoUpdater.on('download-progress', on);
  try {
    await autoUpdater.downloadUpdate();
  } finally {
    autoUpdater.off('download-progress', on);
  }
  progress('Installing the update…');
});

/** Quit (stopping the server: see before-quit in main.js), install what `download` fetched, and start again. */
export function install() {
  // Silent: no installer window on Windows. Run after: the new version starts once it's in place.
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
}
