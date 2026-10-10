// `npm run dev`: the API server (restarts on server edits) and the Vite UI (hot reload), side by side, on any OS.
// Uses its own data folder (.clauto-dev) and port, so it never touches an installed Clauto.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const apiPort = process.env.CLAUTO_DEV_API_PORT ?? '4712';
const env = {
  ...process.env,
  CLAUTO_DATA_DIR: process.env.CLAUTO_DATA_DIR ?? fileURLToPath(new URL('../.clauto-dev', import.meta.url)),
  CLAUTO_API_PORT: apiPort,
  // The API doesn't serve the UI in development: the desktop widget loads its page from Vite.
  CLAUTO_WIDGET_URL: process.env.CLAUTO_WIDGET_URL ?? 'http://localhost:5173/#/widget',
};

const children = [
  spawn(process.execPath, ['--watch', 'server/src/cli.ts', 'serve', '--port', apiPort], { cwd: root, env, stdio: 'inherit' }),
  spawn(process.execPath, [fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url))], { cwd: root + 'web', env, stdio: 'inherit' }),
];

const stop = (code = 0) => {
  for (const c of children) c.kill();
  process.exit(code);
};
for (const c of children) c.on('exit', (code) => stop(code ?? 1));
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
