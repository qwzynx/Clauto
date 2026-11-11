// Convenience commands: install, open, start/stop/restart, logs, update, uninstall.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import {
  existsSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, lstatSync, readlinkSync, symlinkSync, openSync, closeSync, rmSync,
  chmodSync, statSync, renameSync, readSync, watchFile,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { Db, dataDir } from './db.ts';
import { Auth } from './auth.ts';
import {
  installService, uninstallService, serviceInstalled, serviceSupported, serviceKind, installedPort, repoRoot, cliPath, setStartOnBoot,
  startService, stopService, restartService, killPidFile, clearPidFile, writeHiddenLauncher, pidFile, logFile, UNIT,
} from './service.ts';
import { isMac, isWin, npmEnv, openAppWindow, which } from './platform.ts';
import { VERSION } from './version.ts';
import { desktopStale, electronPath, stopDesktopProcesses } from './widget.ts';
import { spawnOwnWindow } from './appWindow.ts';
import type { WindowInfo } from '../../shared/types.ts';

export const DEFAULT_PORT = 4711;

const binDir = () => join(homedir(), '.local/bin');
const binLink = () => join(binDir(), isWin ? 'clauto.cmd' : 'clauto');
const desktopFile = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'applications/clauto.desktop');
const macApp = () => join(homedir(), 'Applications/Clauto.app');
const startMenuDir = () => join(process.env.APPDATA ?? join(homedir(), 'AppData/Roaming'), 'Microsoft/Windows/Start Menu/Programs');
const startMenuLink = () => join(startMenuDir(), 'Clauto.lnk');
const openScript = () => join(dataDir(), 'open.vbs');
const winIcon = () => join(dataDir(), 'clauto.ico');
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

const has = (cmd: string) => which(cmd);

function webBuilt(root = repoRoot()): boolean {
  return existsSync(join(root, 'web/dist/index.html'));
}

/** The commit the web build was made from, recorded next to the build so `update` can tell a stale one. */
const builtMarker = (root = repoRoot()) => join(root, 'web/dist/.built-commit');
const headCommit = (root = repoRoot()) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();

function markBuilt(root = repoRoot()) {
  try {
    writeFileSync(builtMarker(root), headCommit(root));
  } catch {
    // not a git checkout: `update` will just rebuild next time
  }
}

export function webBuiltAtHead(root = repoRoot()): boolean {
  try {
    return webBuilt(root) && readFileSync(builtMarker(root), 'utf8').trim() === headCommit(root);
  } catch {
    return false;
  }
}

function buildWeb() {
  say('Building the web UI…');
  const r = crossSpawn.sync('npm', ['run', 'build', '--silent'], { cwd: repoRoot(), stdio: 'inherit', env: npmEnv() });
  if (r.status !== 0) throw new Error('web build failed (run `npm install` first?)');
  markBuilt();
}

// --- start / stop -------------------------------------------------------

/** Start Clauto in the background: through systemd if installed, else as a detached process. */
export async function start(port: number): Promise<void> {
  if (await isRunning(port)) return say(`Clauto is already running on port ${port}.`);
  if (!webBuilt()) buildWeb();
  if (serviceInstalled()) {
    startService();
  } else {
    const out = openSync(logFile(), 'a');
    const child = spawn(process.execPath, [cliPath(), 'serve', '--port', String(port)], {
      cwd: repoRoot(),
      detached: true,
      stdio: ['ignore', out, out],
      windowsHide: true,
    });
    writeFileSync(pidFile(), String(child.pid));
    child.unref();
  }
  if (await waitUntilUp(port)) say(`Clauto is running: http://localhost:${port}`);
  else throw new Error(`Clauto did not come up. See: clauto logs`);
}

export async function stop(): Promise<void> {
  if (serviceInstalled()) {
    stopService();
    return say('Stopped Clauto.');
  }
  if (!existsSync(pidFile())) return say('Clauto is not running in the background.');
  say(killPidFile() ? 'Stopped Clauto.' : 'Clauto was not running.');
}

export async function restart(port: number): Promise<void> {
  if (serviceInstalled()) {
    restartService();
    if (await waitUntilUp(port)) say(`Restarted: http://localhost:${port}`);
    return;
  }
  await stop();
  await new Promise((r) => setTimeout(r, 800));
  await start(port);
}

export function logs(follow: boolean) {
  if (serviceInstalled() && serviceKind() === 'systemd') {
    spawnSync('journalctl', ['--user', '-u', UNIT, '-n', '200', '--no-hostname', '-o', 'cat', ...(follow ? ['-f'] : [])], { stdio: 'inherit' });
  } else if (existsSync(logFile())) {
    tail(logFile(), 200, follow);
  } else say('No logs yet.');
}

/** `tail -n [-f]` without needing tail (Windows). */
function tail(file: string, lines: number, follow: boolean) {
  const text = readFileSync(file, 'utf8');
  process.stdout.write(text.split('\n').slice(-lines - 1).join('\n'));
  if (!follow) return;
  let pos = statSync(file).size;
  watchFile(file, { interval: 500 }, (cur) => {
    if (cur.size < pos) pos = 0; // rotated
    if (cur.size === pos) return;
    const fd = openSync(file, 'r');
    const buf = Buffer.alloc(cur.size - pos);
    readSync(fd, buf, 0, buf.length, pos);
    closeSync(fd);
    pos = cur.size;
    process.stdout.write(buf);
  });
}

/**
 * Windows service: keep `serve` running, restarting it 5 s after it exits.
 * Started hidden from the Startup folder; `clauto stop` kills this process tree.
 */
export async function supervise(port: number): Promise<void> {
  if (await isRunning(port)) return; // already up (another supervisor, or a foreground serve)
  writeFileSync(pidFile(), String(process.pid));
  // A clean exit takes the pid file with it, so a later `clauto stop` never aims at a reused number.
  process.on('exit', () => clearPidFile());
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => process.exit(0));
  for (;;) {
    try {
      // keep the log from growing forever
      if (statSync(logFile()).size > 10 * 1024 * 1024) renameSync(logFile(), logFile() + '.old');
    } catch {
      // no log yet
    }
    const out = openSync(logFile(), 'a');
    const child = spawn(process.execPath, [cliPath(), 'serve', '--port', String(port), '--restart-on-change'], { cwd: repoRoot(), stdio: ['ignore', out, out], windowsHide: true });
    await new Promise((r) => child.on('exit', r));
    closeSync(out);
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// --- open ----------------------------------------------------------------

/** What `open` does besides asking the server; the tests stand in for these. */
export interface OpenDeps {
  start(port: number): Promise<void>;
  fetch: typeof fetch;
  spawnOwn(url: string, electron: string): void;
  browser(url: string): Promise<void>;
}
const realOpen: OpenDeps = { start, fetch: (...a) => fetch(...a), spawnOwn: spawnOwnWindow, browser: openAppWindow };

/**
 * Start if needed, then open Clauto's window. The server knows what is open and how (appWindow.ts): when it is
 * a service on this computer with the desktop runtime installed, the window is started from here, so that the
 * launcher's activation token reaches it and it comes to the front; otherwise the server is asked to open it.
 * Only when the server can't be asked is a browser app window opened directly.
 */
export async function open(port: number, deps: OpenDeps = realOpen): Promise<void> {
  await deps.start(port);
  const base = `http://127.0.0.1:${port}`;
  try {
    const info = (await (await deps.fetch(`${base}/api/window`, { signal: AbortSignal.timeout(1500) })).json()) as WindowInfo;
    if (info.kind === 'service' && info.runtime && info.mode === 'own') {
      const exe = electronPath();
      if (exe) return deps.spawnOwn(`http://localhost:${port}`, exe);
    }
    // A body, or the server's cross-site check refuses the request.
    const res = await deps.fetch(`${base}/api/open-window`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(20_000) });
    if (res.ok) return;
  } catch {
    // fall back to opening it from here
  }
  await deps.browser(`http://localhost:${port}`);
}

// --- install / uninstall ---------------------------------------------------

/** One Exec= argument, quoted per the desktop entry spec (the backslashes are doubled again for the key file). */
export function desktopExecArg(s: string): string {
  const v = s.replace(/%/g, '%%');
  return /[\s"'\\`$<>~|&;*?#()]/.test(v) ? `"${v.replace(/[\\"`$]/g, '\\\\$&')}"` : v;
}

export function desktopEntry(): string {
  const root = repoRoot();
  // The app launcher gives apps a bare PATH (no nvm, no ~/.bashrc), so point at this node directly.
  return `[Desktop Entry]
Type=Application
Name=Clauto
GenericName=AI autopilot
Comment=Usage-aware prompting and kanban autopilot for Claude Code
Exec=${desktopExecArg(process.execPath)} ${desktopExecArg(cliPath())} open
Icon=${join(root, 'web/public/icon-512.png')}
Terminal=false
Categories=Development;Utility;
Keywords=claude;kanban;obsidian;ai;
StartupWMClass=clauto
StartupNotify=true
SingleMainWindow=true
`;
}

/**
 * On Linux the launcher entry is a file Clauto wrote at install time. When an update changes what it should say
 * (a new key, another path to Node), the one on disk is rewritten, so the launcher keeps opening Clauto the way
 * this version expects. Only an entry that is already there, and that opens this copy of Clauto, is touched.
 * Returns whether it was rewritten.
 */
export function refreshLauncherEntry(): boolean {
  if (isMac || isWin) return false;
  try {
    const file = desktopFile();
    if (!existsSync(file)) return false;
    const have = readFileSync(file, 'utf8');
    // Only the entry this copy of Clauto installed: a development copy must not point the launcher at itself.
    if (!have.includes(cliPath())) return false;
    const want = desktopEntry();
    if (have === want) return false;
    writeFileSync(file, want);
    if (has('update-desktop-database')) spawnSync('update-desktop-database', [dirname(file)], { stdio: 'ignore' });
    return true;
  } catch {
    return false; // the old entry still opens Clauto
  }
}

// --- app launcher entry: .desktop on Linux, Clauto.app on macOS, Start menu shortcut on Windows ---

/** A minimal .app bundle whose executable runs `clauto open`. */
function writeMacApp() {
  const contents = join(macApp(), 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(join(contents, 'Resources'), { recursive: true });
  writeFileSync(
    join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Clauto</string>
  <key>CFBundleDisplayName</key><string>Clauto</string>
  <key>CFBundleIdentifier</key><string>com.clauto.app</string>
  <key>CFBundleExecutable</key><string>clauto</string>
  <key>CFBundleIconFile</key><string>clauto</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
`,
  );
  const exe = join(contents, 'MacOS/clauto');
  // Finder gives apps a bare PATH, so point at this node directly.
  writeFileSync(exe, `#!/bin/sh\nexec "${process.execPath}" "${cliPath()}" open\n`);
  chmodSync(exe, 0o755);
  writeFileSync(join(contents, 'Resources/clauto.icns'), pngToIcns(readFileSync(join(repoRoot(), 'web/public/icon-512.png'))));
}

/** Start menu shortcut to a hidden `clauto open`, with the Clauto icon. */
function writeStartMenuShortcut() {
  writeHiddenLauncher(openScript(), ['open']);
  writeFileSync(winIcon(), pngToIco(readFileSync(join(repoRoot(), 'web/public/icon-192.png')), 192));
  const ps = `$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CLAUTO_LNK)
$s.TargetPath = Join-Path $env:SystemRoot 'System32\\wscript.exe'
$s.Arguments = '//B //Nologo "' + $env:CLAUTO_VBS + '"'
$s.IconLocation = $env:CLAUTO_ICO
$s.WorkingDirectory = $env:CLAUTO_ROOT
$s.Description = 'Usage-aware prompting and kanban autopilot'
$s.Save()`;
  mkdirSync(startMenuDir(), { recursive: true });
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    env: { ...process.env, CLAUTO_LNK: startMenuLink(), CLAUTO_VBS: openScript(), CLAUTO_ICO: winIcon(), CLAUTO_ROOT: repoRoot() },
    stdio: 'ignore',
    windowsHide: true,
  });
}

function addLauncherEntry(): string {
  if (isMac) {
    writeMacApp();
    return `added Clauto to ~/Applications (Spotlight and Launchpad)`;
  }
  if (isWin) {
    writeStartMenuShortcut();
    return 'added Clauto to the Start menu';
  }
  mkdirSync(dirname(desktopFile()), { recursive: true });
  writeFileSync(desktopFile(), desktopEntry());
  if (has('update-desktop-database')) spawnSync('update-desktop-database', [dirname(desktopFile())], { stdio: 'ignore' });
  return 'added Clauto to your app launcher';
}

/** An .ico holding one PNG image (supported since Windows Vista). */
export function pngToIco(png: Buffer, size: number): Buffer {
  const h = Buffer.alloc(22);
  h.writeUInt16LE(1, 2); // type: icon
  h.writeUInt16LE(1, 4); // one image
  h.writeUInt8(size >= 256 ? 0 : size, 6);
  h.writeUInt8(size >= 256 ? 0 : size, 7);
  h.writeUInt16LE(1, 10); // planes
  h.writeUInt16LE(32, 12); // bits per pixel
  h.writeUInt32LE(png.length, 14);
  h.writeUInt32LE(22, 18); // image offset
  return Buffer.concat([h, png]);
}

/** An .icns holding one 512×512 PNG ('ic09'). */
export function pngToIcns(png: Buffer): Buffer {
  const h = Buffer.alloc(16);
  h.write('icns', 0, 'ascii');
  h.writeUInt32BE(16 + png.length, 4);
  h.write('ic09', 8, 'ascii');
  h.writeUInt32BE(8 + png.length, 12);
  return Buffer.concat([h, png]);
}

// --- the `clauto` command -------------------------------------------------

function linkBin(): string {
  if (isWin) {
    // Windows: a .cmd shim in ~/.local/bin (the same folder Claude Code's installer uses)
    mkdirSync(binDir(), { recursive: true });
    writeFileSync(binLink(), `@"${join(repoRoot(), 'bin/clauto.cmd')}" %*\r\n`);
    return `added the clauto command: ${binLink()}`;
  }
  const target = join(repoRoot(), 'bin/clauto');
  // the link and the desktop entry both exec this file; a checkout can lose the bit (zip download, umask)
  chmodSync(target, 0o755);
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

/**
 * Ask for secrets without echoing them: readline echoes through its output stream, so give it one that
 * swallows what's typed. All questions share one readline, so lines typed ahead aren't lost.
 * Piped input has nothing to echo and is read line by line.
 */
export async function askHidden(
  questions: string[],
  io: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream; terminal?: boolean } = { input: process.stdin, output: process.stdout },
): Promise<string[]> {
  const terminal = io.terminal ?? (io.input as { isTTY?: boolean }).isTTY === true;
  let muted = false;
  const out = new Writable({
    write(chunk, enc, done) {
      if (!muted) io.output.write(chunk, enc);
      done();
    },
  });
  const rl = createInterface({ input: io.input, output: terminal ? out : undefined, terminal });
  rl.once('SIGINT', () => {
    rl.close();
    process.exit(130);
  });
  // Lines come from an iterator that buffers them, so a pasted "pin⏎pin⏎" isn't lost between questions.
  const lines = rl[Symbol.asyncIterator]();
  const answers: string[] = [];
  for (const q of questions) {
    io.output.write(q);
    muted = terminal;
    const line = await lines.next();
    muted = false;
    if (terminal) io.output.write('\n');
    answers.push(line.done ? '' : line.value.trim());
  }
  rl.close();
  return answers;
}

export interface InstallOptions {
  port: number;
  boot: boolean | null;
  service: boolean;
  openAfter: boolean;
}

export async function install(o: InstallOptions): Promise<void> {
  say('\nInstalling Clauto\n');
  if (!has('claude') && !has('codex')) warn('Install Claude Code or Codex CLI and log in before running prompts or autopilot');

  if (!webBuilt()) buildWeb();
  ok('web UI built');

  ok(linkBin());
  const onPath = (process.env.PATH ?? '').split(delimiter).some((d) => d.replace(/[\\/]+$/, '').toLowerCase() === binDir().toLowerCase());
  if (!onPath) {
    if (isWin) {
      try {
        addToUserPath(binDir());
        ok(`added ${binDir()} to your PATH (open a new terminal to use \`clauto\`)`);
      } catch {
        warn(`${binDir()} is not on your PATH; add it to use \`clauto\` anywhere`);
      }
    } else {
      const rc = (process.env.SHELL ?? '').endsWith('zsh') ? '~/.zshrc' : (process.env.SHELL ?? '').endsWith('fish') ? null : '~/.bashrc';
      warn(`${binDir()} is not on your PATH. To use \`clauto\` anywhere, run:`);
      say(rc ? `      echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${rc}` : '      fish_add_path ~/.local/bin');
    }
  }

  try {
    ok(addLauncherEntry());
  } catch (e) {
    warn(`could not add Clauto to your app launcher: ${(e as Error).message}`);
  }

  if (o.service && !serviceSupported()) {
    warn('systemd user services are not available here, so Clauto runs on demand: `clauto open` or `clauto start`');
    o.service = false;
  } else if (o.service) {
    let boot = o.boot;
    // Only systemd can start before login; launchd and Windows start Clauto at login.
    if (serviceKind() !== 'systemd') boot = false;
    else if (boot === null) boot = /^y/i.test(await ask('  ? Start Clauto on boot, even before you log in? [y/N] '));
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
    const pin = process.stdin.isTTY ? (await askHidden(['  ? PIN for phones on your LAN (6–12 digits, Enter to skip): ']))[0] : '';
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
  for (const f of [binLink(), desktopFile(), startMenuLink(), openScript(), winIcon()]) {
    if (existsSync(f) || isLink(f)) {
      unlinkSync(f);
      ok(`removed ${f}`);
    }
  }
  if (isMac && existsSync(macApp())) {
    rmSync(macApp(), { recursive: true, force: true });
    ok(`removed ${macApp()}`);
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

/**
 * `clauto update`. The sidebar's Update button runs the same steps inside the server (`inApp`): it reports each
 * step, stops only the desktop widget instead of the whole server, and leaves the restart to the server itself.
 */
export async function update(port: number, inApp?: { root?: string; progress: (message: string) => void; stopWidget: () => void }): Promise<void> {
  const root = inApp?.root ?? repoRoot();
  const run = async (cmd: string, args: string[]) => {
    say(`$ ${cmd} ${args.join(' ')}`);
    // cross-spawn: npm is npm.cmd on Windows. In the server, output goes to its log and stderr is kept for the error.
    const child = crossSpawn(cmd, args, {
      cwd: root,
      stdio: inApp ? ['ignore', 'inherit', 'pipe'] : 'inherit',
      env: inApp ? { ...npmEnv(), GIT_TERMINAL_PROMPT: '0' } : npmEnv(),
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.on('data', (data) => {
      process.stderr.write(data);
      stderr = (stderr + data).slice(-2000);
    });
    const code = await new Promise<number | null>((resolve, reject) => child.on('error', reject).on('close', resolve));
    if (code !== 0) throw new Error(stderr.trim() || `${cmd} ${args.join(' ')} failed`);
  };
  const before = headCommit(root);
  inApp?.progress('Downloading the update…');
  await run('git', ['pull', '--ff-only']);
  const after = headCommit(root);
  if (before === after && webBuiltAtHead(root)) return say('Already up to date.');
  inApp?.progress('Installing dependencies…');
  // --include=dev: the service runs with NODE_ENV=production, under which npm removes the build's own tools (vite).
  await run('npm', ['install', '--include=dev', '--no-audit', '--no-fund']);
  // The desktop widget's runtime is only installed once the widget is turned on. When an update changes it, the
  // widget must not be running from it (Windows won't replace files in use), so Clauto stops, taking the widget
  // with it, and starts again at the end.
  let stopped = false;
  let windowWasOpen = false;
  const desktop = join(root, 'desktop');
  if (desktopStale(desktop)) {
    if (inApp) inApp.stopWidget();
    else if (await isRunning(port)) {
      await stop();
      stopped = true;
    }
    windowWasOpen = (await stopDesktopProcesses(desktop)).window;
    inApp?.progress('Updating the desktop widget…');
    await run('npm', ['ci', '--prefix', 'desktop', '--no-audit', '--no-fund']);
  }
  inApp?.progress('Building the updated app…');
  await run('npm', ['run', 'build']);
  markBuilt(root);
  if (!inApp) {
    if (stopped) await start(port);
    else if (await isRunning(port)) await restart(port);
    // Clauto's own window was stopped with the runtime it ran from: open it again, on the new build.
    if (windowWasOpen && (await isRunning(port))) await open(port).catch((e) => say(`Could not reopen Clauto's window: ${(e as Error).message}`));
  }
  say('Updated.');
}

/** Add a folder to the Windows user PATH (registry), keeping %VARS% in existing entries unexpanded. */
function addToUserPath(dir: string) {
  const ps = `$k = Get-Item 'HKCU:\\Environment'
$p = $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
if (($p -split ';') -notcontains $env:CLAUTO_DIR) {
  $n = if ($p) { $p.TrimEnd(';') + ';' + $env:CLAUTO_DIR } else { $env:CLAUTO_DIR }
  Set-ItemProperty -Path 'HKCU:\\Environment' -Name Path -Value $n -Type ExpandString
  # tell running programs (Explorer, new terminals) that the environment changed
  [Environment]::SetEnvironmentVariable('CLAUTO_PATH_REFRESH', '1', 'User')
  [Environment]::SetEnvironmentVariable('CLAUTO_PATH_REFRESH', $null, 'User')
}`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, CLAUTO_DIR: dir }, stdio: 'ignore', windowsHide: true });
}
