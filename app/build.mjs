// Builds Clauto's desktop app into build/: the server as one file the app runs in a utility process (so the app
// needs no Node or node_modules of its own), and the app's main process with the desktop widget's window folded in.
// The web UI is built separately (`npm run build` in the repository root); the app serves web/dist.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const requireBanner = { js: "import { createRequire as __clautoRequire } from 'node:module'; const require = __clautoRequire(import.meta.url);" };
const common = { bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'warning' };

mkdirSync(at('build'), { recursive: true });
await Promise.all([
  build({
    ...common,
    entryPoints: [at('../server/src/cli.ts')],
    outfile: at('build/server.mjs'),
    // Bundled CommonJS packages (cross-spawn) still require Node's own modules.
    banner: requireBanner,
  }),
  // electron-updater (updater.js) is CommonJS too.
  // The widget's code (desktop/) is built without its own node_modules: koffi, which it uses on Windows, is the app's.
  build({ ...common, entryPoints: [at('entry.js')], outfile: at('build/main.mjs'), external: ['electron'], banner: requireBanner, nodePaths: [at('node_modules')] }),
]);
// The widget window loads its preload from next to its code, which is now build/main.mjs.
copyFileSync(at('../desktop/preload.cjs'), at('build/preload.cjs'));
