// Convenience commands: install, open, start/stop/restart, logs, update, uninstall.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, lstatSync, readlinkSync, symlinkSync, openSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Db, dataDir } from './db.ts';
import { Auth } from './auth.ts';
import { installService, uninstallService, serviceInstalled, installedPort, repoRoot, setStartOnBoot, sh, UNIT } from './service.ts';

export const DEFAULT_PORT = 4711;

const binLink = () => join(homedir(), '.local/bin/clauto');
const desktopFile = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'applications/clauto.desktop');
const pidFile = () => join(dataDir(), 'clauto.pid');
const logFile = () => join(dataDir(), 'clauto.log');
const say = (msg: string) => console.log(msg);
const tty = process.stdout.isTTY;
const ok = (msg: string) => console.log(`  ${tty ? '\x1b[32m✓\x1b[0m' : '✓'} ${msg}`);
const warn = (msg: string) => console.log(`  ${tty ? '\x1b[33m!\x1b[0m' : '!'} ${msg}`);

export function resolvePort(flagValue?: string): number {
  return Number(flagValue ?? process.env.CLAUTO_PORT ?? installedPort() ?? DEFAULT_PORT);
}

export async function isRunning(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/status`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitUntilUp(port: number, ms = 15000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await isRunning(port)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function has(cmd: string): string | null {
  const r = spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function webBuilt(): boolean {
  return existsSync(join(repoRoot(), 'web/dist/index.html'));
}

function buildWeb() {
  say('Building the web UI…');
  const r = spawnSync('npm', ['run', 'build', '--silent'], { cwd: repoRoot(), stdio: 'inherit' });
  if (r.status !== 0) throw new Error('web build failed (run `npm install` first?)');
}

// --- start / stop -------------------------------------------------------

/** Start Clauto in the background: through systemd if installed, else as a detached process. */
export async function start(port: number): Promise<void> {
  if (await isRunning(port)) return say(`Clauto is already running on port ${port}.`);
  if (!webBuilt()) buildWeb();
  if (serviceInstalled()) {
    sh('systemctl', ['--user', 'start', UNIT]);
  } else {
    const out = openSync(logFile(), 'a');
    const child = spawn(process.execPath, [join(repoRoot(), 'server/src/cli.ts'), 'serve', '--port', String(port)], {
      cwd: repoRoot(),
      detached: true,
      stdio: ['ignore', out, out],
    });
    writeFileSync(pidFile(), String(child.pid));
    child.unref();
  }
  if (await waitUntilUp(port)) say(`Clauto is running: http://localhost:${port}`);
  else throw new Error(`Clauto did not come up. See: clauto logs`);
}

export async function stop(): Promise<void> {
  if (serviceInstalled()) {
    sh('systemctl', ['--user', 'stop', UNIT]);
    return say('Stopped clauto.service.');
  }
  if (!existsSync(pidFile())) return say('Clauto is not running in the background.');
  const pid = Number(readFileSync(pidFile(), 'utf8'));
  try {
    // The detached server leads its own process group; signal all of it so claude/agy children stop too.
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      process.kill(pid, 'SIGTERM');
    }
    say('Stopped Clauto.');
  } catch {
    say('Clauto was not running.');
  }
  unlinkSync(pidFile());
}

export async function restart(port: number): Promise<void> {
  if (serviceInstalled()) {
    sh('systemctl', ['--user', 'restart', UNIT]);
    if (await waitUntilUp(port)) say(`Restarted: http://localhost:${port}`);
    return;
  }
  await stop();
  await new Promise((r) => setTimeout(r, 800));
  await start(port);
}

export function logs(follow: boolean) {
  if (serviceInstalled()) {
    spawnSync('journalctl', ['--user', '-u', UNIT, '-n', '200', '--no-hostname', '-o', 'cat', ...(follow ? ['-f'] : [])], { stdio: 'inherit' });
  } else if (existsSync(logFile())) {
    spawnSync('tail', ['-n', '200', ...(follow ? ['-f'] : []), logFile()], { stdio: 'inherit' });
  } else say('No logs yet.');
}

// --- open ----------------------------------------------------------------

/** Start if needed, then open the dashboard as an app window (Chrome/Chromium) or in the default browser. */
export async function open(port: number): Promise<void> {
  await start(port);
  const url = `http://localhost:${port}`;
  const chrome = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'brave', 'microsoft-edge-stable'].map(has).find(Boolean);
  const [cmd, args] = chrome ? [chrome, [`--app=${url}`, '--class=clauto']] : ['xdg-open', [url]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
}

// --- install / uninstall ---------------------------------------------------

export function desktopEntry(): string {
  const root = repoRoot();
  return `[Desktop Entry]
Type=Application
Name=Clauto
GenericName=AI autopilot
Comment=Usage-aware prompting and kanban autopilot for Claude Code and Antigravity
Exec=${join(root, 'bin/clauto')} open
Icon=${join(root, 'web/public/icon-512.png')}
Terminal=false
Categories=Development;Utility;
Keywords=claude;antigravity;kanban;obsidian;ai;
StartupWMClass=clauto
`;
}

function linkBin(): string {
  const target = join(repoRoot(), 'bin/clauto');
  const link = binLink();
  mkdirSync(dirname(link), { recursive: true });
  let exists = false;
  try {
    exists = !!lstatSync(link);
  } catch {
    exists = false;
  }
  if (exists) {
    const st = lstatSync(link);
    if (st.isSymbolicLink() && readlinkSync(link) === target) return `clauto command already linked (${link})`;
    if (!st.isSymbolicLink()) throw new Error(`${link} exists and isn't a link; remove it or run bin/clauto directly`);
    unlinkSync(link);
  }
  symlinkSync(target, link);
  return `linked the clauto command: ${link}`;
}

async function ask(question: string): Promise<string> {
  if (!process.stdin.isTTY) return '';
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(question)).trim();
  rl.close();
  return a;
}

export interface InstallOptions {
  port: number;
  boot: boolean | null;
  service: boolean;
  openAfter: boolean;
}

export async function install(o: InstallOptions): Promise<void> {
  say('\nInstalling Clauto\n');
  const missing = ['claude', 'agy'].filter((c) => !has(c));
  if (missing.length === 2) warn('neither `claude` nor `agy` is on your PATH; install and log in to at least one');
  else if (missing.length) warn(`\`${missing[0]}\` not found; only ${missing[0] === 'claude' ? 'Antigravity' : 'Claude'} will work`);

  if (!webBuilt()) buildWeb();
  ok('web UI built');

  ok(linkBin());
  const onPath = (process.env.PATH ?? '').split(delimiter).includes(dirname(binLink()));
  if (!onPath) warn(`${dirname(binLink())} is not on your PATH; add it to your shell profile to use \`clauto\` anywhere`);

  mkdirSync(dirname(desktopFile()), { recursive: true });
  writeFileSync(desktopFile(), desktopEntry());
  if (has('update-desktop-database')) spawnSync('update-desktop-database', [dirname(desktopFile())], { stdio: 'ignore' });
  ok('added Clauto to your app launcher');

  if (o.service) {
    let boot = o.boot;
    if (boot === null) boot = /^y/i.test(await ask('  ? Start Clauto on boot, even before you log in? [y/N] '));
    for (const line of installService(o.port, false)) ok(line);
    if (boot) {
      try {
        ok(setStartOnBoot(true));
        const db = new Db();
        db.saveSettings({ ...db.getSettings(), startOnBoot: true });
      } catch (e) {
        warn(`could not enable start on boot: ${(e as Error).message}`);
      }
    }
  } else {
    say('  · skipped the background service (--no-service); `clauto open` starts Clauto on demand');
  }

  const auth = new Auth(new Db());
  if (!auth.pinSet()) {
    const pin = await ask('  ? PIN for phones on your LAN (4–12 digits, Enter to skip): ');
    if (pin) {
      try {
        auth.setPin(pin);
        ok('PIN set');
      } catch (e) {
        warn((e as Error).message + '; set it later with `clauto set-pin`');
      }
    }
  }

  if (o.service && !(await waitUntilUp(o.port))) warn('the service did not answer yet; check `clauto logs`');
  say(`\nDone. Clauto: http://localhost:${o.port}`);
  say('Open it from your app launcher or with `clauto open`. `clauto help` lists every command.\n');
  if (o.openAfter && process.stdout.isTTY) await open(o.port);
}

export async function uninstall(purge: boolean): Promise<void> {
  if (serviceInstalled()) for (const line of uninstallService()) ok(line);
  else await stop();
  for (const f of [binLink(), desktopFile()]) {
    if (existsSync(f) || isLink(f)) {
      unlinkSync(f);
      ok(`removed ${f}`);
    }
  }
  if (purge) {
    rmSync(dataDir(), { recursive: true, force: true });
    ok(`deleted all Clauto data in ${dataDir()}`);
  } else {
    say(`  · kept your data in ${dataDir()} (use --purge to delete it)`);
  }
}

function isLink(p: string) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

// --- update --------------------------------------------------------------

export async function update(port: number): Promise<void> {
  const root = repoRoot();
  const run = (cmd: string, args: string[]) => {
    say(`$ ${cmd} ${args.join(' ')}`);
    const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
  };
  const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  run('git', ['pull', '--ff-only']);
  const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (before === after && webBuilt()) return say('Already up to date.');
  run('npm', ['install', '--no-audit', '--no-fund']);
  run('npm', ['run', 'build']);
  if (await isRunning(port)) await restart(port);
  say('Updated.');
}
