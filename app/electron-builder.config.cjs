// Packaging for Clauto's desktop app (`npm run pack` for a folder to try, `npm run dist` for installers).
// The server bundle and the web UI go next to the app, outside its archive: the server runs from there in a
// utility process, and starts programs and serves files from plain folders.
const { version } = require('../package.json');

module.exports = {
  appId: 'com.clauto.app',
  productName: 'Clauto',
  // One version for all of Clauto: the root package.json's.
  extraMetadata: { version },
  directories: { output: 'dist' },
  // Everything the app runs is bundled into build/: no node_modules, native or otherwise, to install or rebuild.
  npmRebuild: false,
  files: ['package.json', 'build/main.mjs', 'build/preload.cjs'],
  extraResources: [
    { from: 'build/server.mjs', to: 'server/server.mjs' },
    { from: '../web/dist', to: 'web/dist' },
    { from: '../package.json', to: 'package.json' },
  ],
  win: { target: 'nsis', icon: '../web/public/icon-512.png' },
  nsis: { oneClick: true, perMachine: false },
  mac: { target: 'dmg', category: 'public.app-category.developer-tools', icon: '../web/public/icon-512.png' },
  linux: { target: 'AppImage', category: 'Development', icon: '../web/public/icon-512.png' },
};
