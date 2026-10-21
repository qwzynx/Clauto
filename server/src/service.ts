// The background service that keeps Clauto running 24/7, one backend per OS:
//   Linux    systemd user unit (restarts on crash, starts at login, optionally at boot via lingering)
//   macOS    launchd agent in ~/Library/LaunchAgents (KeepAlive restarts it, RunAtLoad starts it at login)
//   Windows  hidden launcher in the Startup folder running `clauto supervise`, which restarts the server on crash
// Each runs `serve --restart-on-change`, so the server exits after its code changes and comes back on the new code.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, unlinkSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from './db.ts';
import { isMac, isWin, sleepSync, which } from './platform.ts';

export const UNIT = 'clauto.service';
export const LABEL = 'com.clauto.server';
/** Where Clauto's files are: this checkout, or the desktop app's resources folder (CLAUTO_ROOT), where the server is a bundle. */
export const repoRoot = () => process.env.CLAUTO_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const cliPath = () => join(repoRoot(), 'server/src/cli.ts');
export const pidFile = () => join(dataDir(), 'clauto.pid');
export const logFile = () => join(dataDir(), 'clauto.log');

export const unitPath = () => join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'systemd/user', UNIT);
export const plistPath = () => join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const appData = () => process.env.APPDATA ?? join(homedir(), 'AppData/Roaming');
export const startupScript = () => join(appData(), 'Microsoft/Windows/Start Menu/Programs/Startup/Clauto.vbs');

export type ServiceKind = 'systemd' | 'launchd' | 'startup';

export function serviceKind(): ServiceKind {
  return isWin ? 'startup' : isMac ? 'launchd' : 'systemd';
}

/** What the settings page shows about the service on this OS. */
export function serviceInfo() {
  const kind = serviceKind();
  return {
    kind,
    installed: serviceInstalled(),
    bootSupported: kind === 'systemd',
    description: {
      systemd: 'Running as a systemd user service. It restarts itself if it crashes or its code changes.',
      launchd: 'Running as a launchd agent. It starts when you log in and restarts itself if it crashes or its code changes.',
      startup: 'Starts in the background when you sign in to Windows, and restarts itself if it crashes or its code changes.',
    }[kind],
    installCommand: isWin ? 'install.cmd' : './install.sh',
  };
}

export function sh(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}

/**
 * PATH for the service. It doesn't get your shell profile, so include where node,
 * claude and git were found at install time plus the usual install locations.
 */
export function servicePath(): string {
  const home = homedir();
  const found = ['claude', 'codex', 'git'].map((c) => which(c)).filter((p): p is string => !!p).map(dirname);
  const common = isMac
    ? [join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    : [join(home, '.local/bin'), join(home, '.cargo/bin'), '/usr/local/bin', '/usr/bin', '/bin'];
  return [...new Set([...common, dirname(process.execPath), ...found])].join(delimiter);
}

// --- Linux: systemd --------------------------------------------------------

/**
 * A value in a unit file: double-quoted so spaces survive, with \ and " escaped.
 * Systemd also expands %specifiers everywhere and $VARS in ExecStart, so those are doubled.
 */
export function systemdQuote(s: string, exec = false): string {
  const v = s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%');
  return `"${exec ? v.replace(/\$/g, '$$$$') : v}"`;
}

export function unitText(port: number): string {
  const uid = userInfo().uid;
  const env = (name: string, value: string) => `Environment=${systemdQuote(`${name}=${value}`)}`;
  return `[Unit]
Description=Clauto: usage-aware AI prompting and kanban autopilot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${repoRoot().replace(/%/g, '%%')}
ExecStart=${systemdQuote(process.execPath, true)} ${systemdQuote(cliPath(), true)} serve --port ${port} --restart-on-change
Restart=always
RestartSec=5
${env('PATH', servicePath())}
${env('DBUS_SESSION_BUS_ADDRESS', `unix:path=/run/user/${uid}/bus`)}
${env('NODE_ENV', 'production')}
# Stopping the service also stops any running claude child; the task resumes on next start.
KillMode=control-group
TimeoutStopSec=20

[Install]
WantedBy=default.target
`;
}

function systemdAvailable(): boolean {
  try {
    sh('systemctl', ['--user', 'show-environment']);
    return true;
  } catch {
    return false;
  }
}

// --- macOS: launchd --------------------------------------------------------

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function plistText(port: number): string {
  const args = [process.execPath, cliPath(), 'serve', '--port', String(port), '--restart-on-change'];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>WorkingDirectory</key><string>${xml(repoRoot())}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(servicePath())}</string>
    <key>NODE_ENV</key><string>production</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${xml(logFile())}</string>
  <key>StandardErrorPath</key><string>${xml(logFile())}</string>
</dict>
</plist>
`;
}

const launchDomain = () => `gui/${userInfo().uid}`;

function launchdLoaded(): boolean {
  return spawnSync('launchctl', ['print', `${launchDomain()}/${LABEL}`], { stdio: 'ignore' }).status === 0;
}

/** Load the agent. Right after a bootout launchd can still be tearing down, so retry briefly. */
function launchdBootstrap() {
  for (let i = 0; ; i++) {
    const r = spawnSync('launchctl', ['bootstrap', launchDomain(), plistPath()], { encoding: 'utf8' });
    if (r.status === 0 || launchdLoaded()) return;
    if (i >= 10) throw new Error(`launchctl bootstrap failed: ${(r.stderr || '').trim()}`);
    sleepSync(300);
  }
}

function launchdBootout() {
  spawnSync('launchctl', ['bootout', `${launchDomain()}/${LABEL}`], { stdio: 'ignore' });
}

// --- Windows: Startup folder + supervisor ------------------------------------

/**
 * A .vbs launcher runs node with no console window. Written as UTF-16 so any
 * characters in the user's paths survive Windows Script Host.
 */
export function hiddenLauncher(args: string[]): string {
  const q = (s: string) => `""${s.replace(/"/g, '')}""`;
  const cmd = [q(process.execPath), q(cliPath()), ...args.map((a) => (/\s/.test(a) ? q(a) : a))].join(' ');
  return [
    `' Clauto: runs "clauto ${args.join(' ')}" without a console window`,
    'Set sh = CreateObject("WScript.Shell")',
    `sh.CurrentDirectory = "${repoRoot().replace(/"/g, '')}"`,
    `sh.Run "${cmd}", 0, False`,
    '',
  ].join('\r\n');
}

export function writeHiddenLauncher(path: string, args: string[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '﻿' + hiddenLauncher(args), 'utf16le');
}

function runHidden(vbs: string) {
  spawn('wscript.exe', ['//B', '//Nologo', vbs], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

/** Does `ps` / `tasklist` output describe a Clauto process? A node image on Windows, a command line running cli.ts elsewhere. */
export function looksLikeClauto(output: string, win = isWin): boolean {
  if (win) return /^"?node(\.exe)?"?(,|$)/i.test(output.trim().split(/\r?\n/)[0] ?? '');
  return output.includes('cli.ts');
}

function describeProcess(pid: number): string {
  try {
    return isWin ? sh('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']) : sh('ps', ['-o', 'command=', '-p', String(pid)]);
  } catch {
    return ''; // no such process
  }
}

/** The pid file outlives crashes, and the OS reuses pids: never kill by a number that may now be someone else's program. */
export function isClautoPid(pid: number, describe: (pid: number) => string = describeProcess): boolean {
  return Number.isInteger(pid) && pid > 0 && looksLikeClauto(describe(pid));
}

/** Remove the pid file when it still names this process (a clean exit). */
export function clearPidFile(pid = process.pid) {
  try {
    if (Number(readFileSync(pidFile(), 'utf8')) === pid) unlinkSync(pidFile());
  } catch {
    // no file, or already gone
  }
}

/** Stop the process in the pid file and everything under it (the supervisor, server and any claude run). */
export function killPidFile(): boolean {
  if (!existsSync(pidFile())) return false;
  const pid = Number(readFileSync(pidFile(), 'utf8'));
  let killed = false;
  if (!isClautoPid(pid)) {
    // A stale file: that process is gone, or the number now belongs to something else.
    try {
      unlinkSync(pidFile());
    } catch {
      // already gone
    }
    return false;
  }
  if (isWin) {
    killed = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).status === 0;
  } else {
    // The detached server leads its own process group; signal all of it so claude children stop too.
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, 'SIGTERM');
        killed = true;
        break;
      } catch {
        // try the next form
      }
    }
  }
  try {
    unlinkSync(pidFile());
  } catch {
    // already gone
  }
  return killed;
}

// --- common --------------------------------------------------------------

export function serviceSupported(): boolean {
  return serviceKind() === 'systemd' ? systemdAvailable() : true;
}

export function installService(port: number, boot: boolean): string[] {
  const out: string[] = [];
  switch (serviceKind()) {
    case 'systemd':
      mkdirSync(dirname(unitPath()), { recursive: true });
      writeFileSync(unitPath(), unitText(port));
      out.push(`wrote ${unitPath()}`);
      sh('systemctl', ['--user', 'daemon-reload']);
      sh('systemctl', ['--user', 'enable', UNIT]);
      // restart (not just start) so a re-install picks up a new port or code
      sh('systemctl', ['--user', 'restart', UNIT]);
      out.push('enabled and started clauto.service (starts at login)');
      break;
    case 'launchd':
      mkdirSync(dirname(plistPath()), { recursive: true });
      writeFileSync(plistPath(), plistText(port));
      out.push(`wrote ${plistPath()}`);
      // reload so a re-install picks up a new port or code
      launchdBootout();
      launchdBootstrap();
      out.push('loaded the launchd agent (starts at login)');
      break;
    case 'startup':
      writeHiddenLauncher(startupScript(), ['supervise', '--port', String(port)]);
      out.push(`wrote ${startupScript()}`);
      killPidFile();
      runHidden(startupScript());
      out.push('started Clauto in the background (starts when you sign in)');
      break;
  }
  if (boot) out.push(setStartOnBoot(true));
  return out;
}

export function uninstallService(): string[] {
  const out: string[] = [];
  switch (serviceKind()) {
    case 'systemd':
      try {
        sh('systemctl', ['--user', 'disable', '--now', UNIT]);
        out.push('stopped and disabled clauto.service');
      } catch {
        out.push('service was not running');
      }
      if (existsSync(unitPath())) {
        unlinkSync(unitPath());
        sh('systemctl', ['--user', 'daemon-reload']);
        out.push(`removed ${unitPath()}`);
      }
      break;
    case 'launchd':
      launchdBootout();
      out.push('stopped the launchd agent');
      if (existsSync(plistPath())) {
        unlinkSync(plistPath());
        out.push(`removed ${plistPath()}`);
      }
      break;
    case 'startup':
      out.push(killPidFile() ? 'stopped Clauto' : 'Clauto was not running');
      if (existsSync(startupScript())) {
        unlinkSync(startupScript());
        out.push(`removed ${startupScript()}`);
      }
      break;
  }
  return out;
}

function serviceFile(): string {
  return { systemd: unitPath, launchd: plistPath, startup: startupScript }[serviceKind()]();
}

export function serviceInstalled(): boolean {
  return existsSync(serviceFile());
}

/** The port the installed service listens on, read back from its service file. */
export function installedPort(): number | null {
  if (!serviceInstalled()) return null;
  return portIn(readFileSync(serviceFile(), serviceKind() === 'startup' ? 'utf16le' : 'utf8'));
}

/** `--port N` from a systemd unit, launchd plist or Windows launcher. */
export function portIn(text: string): number | null {
  const m = /--port(?:<\/string>\s*<string>|\s+)(\d+)/.exec(text);
  return m ? Number(m[1]) : null;
}

export function startService() {
  switch (serviceKind()) {
    case 'systemd':
      return void sh('systemctl', ['--user', 'start', UNIT]);
    case 'launchd':
      if (launchdLoaded()) sh('launchctl', ['kickstart', `${launchDomain()}/${LABEL}`]);
      else launchdBootstrap();
      return;
    case 'startup':
      return runHidden(startupScript());
  }
}

export function stopService(): void {
  switch (serviceKind()) {
    case 'systemd':
      return void sh('systemctl', ['--user', 'stop', UNIT]);
    case 'launchd':
      // Unloads until the next login or `clauto start`; the agent file stays, so it still starts at login.
      return launchdBootout();
    case 'startup':
      killPidFile();
      return;
  }
}

export function restartService() {
  switch (serviceKind()) {
    case 'systemd':
      return void sh('systemctl', ['--user', 'restart', UNIT]);
    case 'launchd':
      if (launchdLoaded()) sh('launchctl', ['kickstart', '-k', `${launchDomain()}/${LABEL}`]);
      else launchdBootstrap();
      return;
    case 'startup':
      killPidFile();
      return runHidden(startupScript());
  }
}

export function lingerEnabled(): boolean {
  if (serviceKind() !== 'systemd') return false;
  try {
    return sh('loginctl', ['show-user', userInfo().username, '--property=Linger']) === 'Linger=yes';
  } catch {
    return false;
  }
}

/** Lingering lets the systemd user service start at boot, before anyone logs in. Linux only. */
export function setStartOnBoot(on: boolean): string {
  if (serviceKind() !== 'systemd') throw new Error(`start before login isn't available on ${isMac ? 'macOS' : 'Windows'}; Clauto starts when you log in`);
  const user = userInfo().username;
  sh('loginctl', [on ? 'enable-linger' : 'disable-linger', user]);
  return on ? 'start on boot enabled (loginctl enable-linger)' : 'start on boot disabled (service still starts at login)';
}
