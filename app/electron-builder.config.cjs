// Packaging for Clauto's desktop app (`npm run pack` for a folder to try, `npm run dist` for installers).
// The server bundle and the web UI go next to the app, outside its archive: the server runs from there in a
// utility process, and starts programs and serves files from plain folders.
//
// Releases are built by .github/workflows/release.yml, one runner per system, with the architecture on the
// command line (`npm run dist -- --linux --arm64`). Run locally, `npm run dist` builds for this computer.
const { version, homepage } = require('../package.json');

const icon = '../web/public/icon-512.png';
/** A macOS Developer ID to sign with (docs/releasing.md); without one the app is signed ad hoc. */
const signed = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

module.exports = {
  appId: 'com.clauto.app',
  productName: 'Clauto',
  // One version for all of Clauto: the root package.json's (the release workflow sets it from the tag).
  // The packages want a homepage. desktopName: so Linux desktops match Clauto's windows to its menu entry.
  extraMetadata: { version, homepage, desktopName: 'clauto-app.desktop' },
  directories: { output: 'dist' },
  // One naming scheme for every download: Clauto-1.0.0-linux-x86_64.AppImage, Clauto-1.0.0-win-x64.exe, ...
  artifactName: 'Clauto-${version}-${os}-${arch}.${ext}',
  // Everything the app runs is bundled into build/: no node_modules to install or rebuild.
  npmRebuild: false,
  files: ['package.json', 'build/main.mjs', 'build/preload.cjs'],
  extraResources: [
    { from: 'build/server.mjs', to: 'server/server.mjs' },
    // Files the server reads from beside its code: the terminal's pty helper (server/src/webterm/session.ts),
    // and the icon on its notifications (server/src/notify.ts).
    { from: '../server/src/webterm/pty_helper.py', to: 'server/pty_helper.py' },
    { from: '../web/public/icon-192.png', to: 'web/public/icon-192.png' },
    { from: '../web/dist', to: 'web/dist' },
    { from: '../package.json', to: 'package.json' },
  ],
  // Where the installed app looks for updates (app/updater.js). The workflow uploads the files itself
  // (`--publish never` here), so this only writes app-update.yml into the app and the latest*.yml files beside it.
  publish: { provider: 'github', owner: 'qwzynx', repo: 'Clauto', releaseType: 'release' },

  win: {
    target: 'nsis',
    icon,
    // The native half of koffi, which the widget asks Windows about full-screen apps with (desktop/windows.js). koffi
    // looks for it in the app's resources.
    extraResources: [{ from: 'node_modules/@koromix/koffi-win32-x64/win32_x64', to: 'koffi/win32_x64', filter: ['koffi.node'] }],
  },
  nsis: { oneClick: true, perMachine: false },

  mac: {
    // dmg to install, zip for the update information (latest-mac.yml) and for anyone who prefers it.
    target: ['dmg', 'zip'],
    category: 'public.app-category.developer-tools',
    icon,
    // Without an Apple Developer ID (CSC_LINK, see docs/releasing.md) the app is signed ad hoc, which Apple
    // silicon needs to run it at all. macOS then asks once before opening it.
    identity: signed ? undefined : '-',
    // Hardened runtime is for notarization, which needs the Developer ID. Signed ad hoc it would stop the app from
    // loading Electron's own frameworks (library validation), so it only comes with a real signature.
    hardenedRuntime: signed,
  },

  linux: {
    // AppImage runs anywhere; .deb for Debian, Ubuntu and Mint; .rpm for Fedora, RHEL and openSUSE.
    target: ['AppImage', 'deb', 'rpm'],
    category: 'Development',
    icon,
    synopsis: 'Usage-aware prompting and Kanban autopilot for Claude Code and Codex',
    // Packages need a maintainer; package.json's author has no address.
    maintainer: 'qwzynx <qwzynx@users.noreply.github.com>',
    vendor: 'qwzynx',
    syncDesktopName: true,
  },
  // The tray icon on GNOME needs an AppIndicator library (Debian 13 and Ubuntu 24.04 only have Ayatana's).
  deb: { recommends: ['libayatana-appindicator3-1 | libappindicator3-1'] },
  rpm: { fpm: ['--rpm-rpmbuild-define', '_build_id_links none'] },
};
