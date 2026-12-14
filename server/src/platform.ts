// Small OS helpers so the rest of the server doesn't branch on process.platform everywhere.
import { execFile, spawn, spawnSync, execFileSync, type ChildProcess } from 'node:child_process';
import { constants, homedir } from 'node:os';
import { existsSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, join } from 'node:path';

export const isWin = process.platform === 'win32';
export const isMac = process.platform === 'darwin';

/**
 * Environment for npm: the npm next to this node first. The installer may have put a private Node in
 * .runtime/node, which isn't on PATH when Clauto starts from the app launcher or the service.
 */
export function npmEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: [dirname(process.execPath), env[key]].filter(Boolean).join(delimiter) };
}

/** What a program needs to open a window on a Linux desktop. */
const SESSION_VARS = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP'];

/** The environment of systemd's user manager, which desktops add their display to as they start; empty without systemd. */
async function systemdEnv(): Promise<string> {
  return new Promise((r) => execFile('systemctl', ['--user', 'show-environment'], { encoding: 'utf8', timeout: 5000 }, (_err, out) => r(String(out ?? ''))));
}

/** Whether the display `env` names is there: its socket goes with the desktop, while the variables can outlive it. */
function displayUp(env: NodeJS.ProcessEnv): boolean {
  const { DISPLAY: x, WAYLAND_DISPLAY: wl, XDG_RUNTIME_DIR: run } = env;
  if (wl && existsSync(wl.startsWith('/') ? wl : join(run ?? '', wl))) return true;
  const local = /^:(\d+)/.exec(x ?? '');
  return local ? existsSync(`/tmp/.X11-unix/X${local[1]}`) : !!x;
}

/**
 * Whether there is a desktop session to open a window in, with `env` brought up to date for it. On Linux Clauto's
 * service can start with the computer, before anyone has signed in, so it has no display of its own; and one it was
 * started with is gone once you sign out and in again. Asked each time, systemd has the current one.
 */
export function desktopSession(env: NodeJS.ProcessEnv = process.env, ask = systemdEnv, up = displayUp): boolean | Promise<boolean> {
  if (isWin || isMac) return true;
  // Not a service: the display it was started from is the one to use.
  if ((env.DISPLAY || env.WAYLAND_DISPLAY) && !env.INVOCATION_ID) return true;
  return ask().then((out) => {
    const told = new Map(out.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    if (told.get('DISPLAY') || told.get('WAYLAND_DISPLAY'))
      for (const k of SESSION_VARS) {
        const v = told.get(k);
        if (v) env[k] = v;
        else delete env[k];
      }
    return !!(env.DISPLAY || env.WAYLAND_DISPLAY) && up(env);
  });
}

/** Full path of a command on PATH (trying PATHEXT on Windows), or null. */
export function which(cmd: string, path = process.env.PATH ?? ''): string | null {
  const exts = isWin && !extname(cmd) ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = join(dir, cmd + ext);
      try {
        if (statSync(full).isFile()) return full;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** False when `cmd` is missing or fails to resolves via `which` (or as a direct file path). */
export function cliInstalled(cmd: string): boolean {
  if (existsSync(cmd)) {
    try {
      return statSync(cmd).isFile();
    } catch {
      return false;
    }
  }
  return which(cmd) !== null;
}

/**
 * Spawn a CLI binary (`claude`, `codex`, `agy`, or a `.mjs` fake in tests).
 * On Windows, `.cmd`/`.bat` shims cannot be spawned directly without a shell, and `.mjs`/`.js` test scripts
 * run under `process.execPath`.
 */
export function spawnCli(cmd: string, args: string[], opts: Parameters<typeof spawn>[2] = {}): ChildProcess {
  const resolved = existsSync(cmd) ? cmd : (which(cmd) ?? cmd);
  const ext = extname(resolved).toLowerCase();
  if (ext === '.mjs' || ext === '.js' || ext === '.cjs') {
    return spawn(process.execPath, [resolved, ...args], { windowsHide: true, ...opts });
  }
  if (isWin && (ext === '.cmd' || ext === '.bat')) {
    return spawn(resolved, args, { windowsHide: true, shell: true, ...opts });
  }
  return spawn(resolved, args, { windowsHide: true, ...opts });
}

/** Signal the process group a `detached` child leads. False when no such group exists (the child never led one). */
function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stop a child and whatever it started. Windows has no signals, and a CLI launched
 * through a .cmd shim sits under cmd.exe, so kill the whole tree. On POSIX a child
 * spawned `detached` leads its own process group, which is signalled so its helpers
 * die too; one that doesn't lead a group (spawned without `detached`) gets a plain kill.
 */
export function killTree(child: ChildProcess | number | undefined, signal: NodeJS.Signals = 'SIGTERM') {
  if (typeof child === 'number') {
    killPid(child, signal);
    return;
  }
  if (!child) return;
  if (isWin && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
  } else if (!child.pid || !signalGroup(child.pid, signal)) {
    child.kill(signal);
  }
}

/** killTree for a process we only know by pid (an orphan of an earlier run). `sync` for exit handlers, where nothing async runs. */
export function killPid(pid: number, signal: NodeJS.Signals = 'SIGTERM', sync = false) {
  if (isWin) {
    const args = ['/pid', String(pid), '/T', '/F'];
    if (sync) spawnSync('taskkill', args, { stdio: 'ignore', windowsHide: true });
    else spawn('taskkill', args, { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    return;
  }
  if (signalGroup(pid, signal)) return;
  try {
    process.kill(pid, signal);
  } catch {
    // already gone
  }
}

/** A CLI (or test command) started by Clauto, remembered so a crash can't leave it working in the user's repo. */
export interface LiveChild {
  pid: number;
  at: number;
  /** Something the process's command line contains, so a recycled pid isn't mistaken for it. */
  what: string;
}

const live = new Map<number, LiveChild>();
let persist: (list: LiveChild[]) => void = () => {};

/** Where the list of running children is saved after every change (the Runner keeps it in the database). */
export function onLiveChildren(save: (list: LiveChild[]) => void) {
  persist = save;
}

/** Remember a running child until it exits; call the returned function when it has. */
export function trackChild(child: ChildProcess, what: string): () => void {
  const pid = child.pid;
  if (!pid) return () => {};
  live.set(pid, { pid, at: Date.now(), what });
  persist([...live.values()]);
  return () => {
    if (live.delete(pid)) persist([...live.values()]);
  };
}

/** Kill every child still running, for the moment the server itself goes away. */
export function killLiveChildren() {
  for (const pid of live.keys()) killPid(pid, 'SIGKILL', true);
  live.clear();
  try {
    persist([]);
  } catch {
    // the database may already be closed
  }
}

let hooked = false;

/** Once per process: children die with the server, whether it exits, gets SIGTERM/SIGINT or crashes with an exception. */
export function killChildrenOnExit() {
  if (hooked) return;
  hooked = true;
  process.on('exit', killLiveChildren);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      killLiveChildren();
      // Keep the default (end the process) unless something else handles the signal.
      if (process.listenerCount(sig) <= 1) process.exit(128 + (constants.signals[sig] ?? 0));
    });
  }
}

/** The command line (POSIX) or image name (Windows) of a running process; null when it isn't running. */
function processInfo(pid: number): string | null {
  try {
    if (isWin) {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
      return /^"([^"]+)"/m.exec(out)?.[1] ?? null;
    }
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000 }).trim() || null;
  } catch {
    return null;
  }
}

/** A recorded process this old is more likely a recycled pid than a CLI still running. */
const ORPHAN_MAX_AGE_MS = 12 * 3600_000;

/**
 * After a crash the CLIs of the previous run may still be editing the repository. Kill the
 * recorded ones that are still alive and look like what was started (best effort); returns
 * how many. Children this process started itself are left alone.
 */
export function reapOrphans(recorded: LiveChild[]): number {
  let n = 0;
  for (const r of recorded) {
    if (!r || !Number.isInteger(r.pid) || r.pid <= 1 || live.has(r.pid) || Date.now() - r.at > ORPHAN_MAX_AGE_MS) continue;
    const info = processInfo(r.pid);
    if (!info) continue;
    // A .cmd shim runs under cmd.exe, so on Windows only the kind of program can be told.
    const looksRight = isWin ? /^(node|claude|codex|agy|antigravity|cmd|sh|bash)(\.exe)?$/i.test(info) : info.includes(r.what);
    if (!looksRight) continue;
    killPid(r.pid, 'SIGKILL', true);
    n++;
  }
  return n;
}

/** Blocking sleep for the few synchronous CLI paths that need to wait a moment. */
export function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** How to open `url` as an app window of its own (Chrome, Edge, Brave or Chromium), or in the default browser without one. */
export function browserCommand(base: string): [string, string[]] {
  // The marker the page reports itself as Clauto's window by, so a window opened again can be found (see appWindow.ts).
  const url = `${base}/?win=app`;
  if (isMac) {
    const apps = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].flatMap((n) => ['/Applications', join(homedir(), 'Applications')].map((d) => join(d, `${n}.app`)));
    const app = apps.find((a) => existsSync(a));
    return app ? ['open', ['-na', app, '--args', `--app=${url}`]] : ['open', [url]];
  }
  if (isWin) {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter((r): r is string => !!r);
    const rels = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'BraveSoftware/Brave-Browser/Application/brave.exe', 'Chromium/Application/chrome.exe'];
    const exe = rels.flatMap((rel) => roots.map((r) => join(r, rel))).find((p) => existsSync(p));
    return exe ? [exe, [`--app=${url}`]] : ['rundll32', ['url.dll,FileProtocolHandler', url]];
  }
  const chrome = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'brave', 'brave-browser', 'microsoft-edge-stable'].map((c) => which(c)).find(Boolean);
  return chrome ? [chrome, [`--app=${url}`, '--class=clauto']] : ['xdg-open', [url]];
}

/**
 * Clauto's app window, found among the browsers' windows by its title ("Runs · Clauto", or "Clauto"): a browser
 * tab's window title ends in the browser's name instead. Restored if minimized and brought to the front, ahead of
 * the app it is behind (Windows lets only the app in front give the front away, so this joins that app's input).
 */
const FOCUS_PS = `Add-Type -TypeDefinition @'
using System; using System.Text; using System.Diagnostics; using System.Runtime.InteropServices;
public static class ClautoWindow {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  public static bool Focus() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var t = new StringBuilder(512);
      GetWindowText(h, t, 512);
      string title = t.ToString();
      if (title != "Clauto" && !title.EndsWith(" · Clauto")) return true;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      string name = "";
      try { name = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch {}
      if (name != "chrome" && name != "msedge" && name != "brave") return true;
      found = h;
      return false;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) return false;
    uint other;
    uint front = GetWindowThreadProcessId(GetForegroundWindow(), out other);
    uint me = GetCurrentThreadId();
    bool joined = front != 0 && front != me && AttachThreadInput(me, front, true);
    // Only to restore it: started hidden (windowsHide), this process's first SW_SHOW would hide the window instead.
    if (IsIconic(found)) ShowWindow(found, 9);
    BringWindowToTop(found);
    SetForegroundWindow(found);
    if (joined) AttachThreadInput(me, front, false);
    return true;
  }
}
'@
if ([ClautoWindow]::Focus()) { 'found' }`;

/**
 * Linux: a window of class "clauto" (the browser's --class) brought forward with wmctrl, where it is installed.
 * A Wayland-native browser ignores the class and a compositor may refuse to raise it: then this finds nothing.
 */
function focusLinuxWindow(): Promise<boolean> {
  const wmctrl = which('wmctrl');
  if (!wmctrl) return Promise.resolve(false);
  return new Promise((res) => execFile(wmctrl, ['-xa', 'clauto'], { timeout: 5000 }, (err) => res(!err)));
}

/** Bring Clauto's app window to the front when one is open. Resolves to whether there was one (looked for on Windows, and on Linux where wmctrl is installed). */
export function focusAppWindow(): Promise<boolean> {
  if (process.platform === 'linux') return focusLinuxWindow();
  if (!isWin) return Promise.resolve(false);
  const encoded = Buffer.from(FOCUS_PS, 'utf16le').toString('base64');
  return new Promise((res) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, timeout: 15_000 }, (err, out) =>
      res(!err && String(out).trim() === 'found'),
    ),
  );
}

/** Open Clauto at `url` as its own app window (see browserCommand), left running on its own; one already open is brought to the front instead. */
export async function openAppWindow(url: string) {
  if (await focusAppWindow()) return;
  const [cmd, args] = browserCommand(url);
  spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
    .on('error', (e) => console.error('[open]', e))
    .unref();
}
