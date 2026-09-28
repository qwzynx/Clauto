import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, unlinkSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UNIT = 'clauto.service';
export const unitPath = () => join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'systemd/user', UNIT);
export const repoRoot = () => resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function sh(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function unitText(port: number): string {
  const home = homedir();
  const uid = userInfo().uid;
  const path = [join(home, '.local/bin'), join(home, '.cargo/bin'), '/usr/local/bin', '/usr/bin', '/bin'].join(':');
  return `[Unit]
Description=Clauto: usage-aware AI prompting and kanban autopilot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${repoRoot()}
ExecStart=${process.execPath} ${join(repoRoot(), 'server/src/cli.ts')} serve --port ${port}
Restart=always
RestartSec=5
Environment=PATH=${path}
Environment=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${uid}/bus
Environment=NODE_ENV=production
# Stopping the service also stops any running claude/agy child; the task resumes on next start.
KillMode=control-group
TimeoutStopSec=20

[Install]
WantedBy=default.target
`;
}

export function installService(port: number, boot: boolean): string[] {
  const out: string[] = [];
  mkdirSync(dirname(unitPath()), { recursive: true });
  writeFileSync(unitPath(), unitText(port));
  out.push(`wrote ${unitPath()}`);
  sh('systemctl', ['--user', 'daemon-reload']);
  sh('systemctl', ['--user', 'enable', UNIT]);
  // restart (not just start) so a re-install picks up a new port or code
  sh('systemctl', ['--user', 'restart', UNIT]);
  out.push('enabled and started clauto.service (starts at login)');
  if (boot) out.push(setStartOnBoot(true));
  return out;
}

export function uninstallService(): string[] {
  const out: string[] = [];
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
  return out;
}

export function serviceInstalled(): boolean {
  return existsSync(unitPath());
}

/** The port the installed service listens on, read back from its unit file. */
export function installedPort(): number | null {
  if (!serviceInstalled()) return null;
  const m = /serve --port (\d+)/.exec(readFileSync(unitPath(), 'utf8'));
  return m ? Number(m[1]) : null;
}

export function lingerEnabled(): boolean {
  try {
    return sh('loginctl', ['show-user', userInfo().username, '--property=Linger']) === 'Linger=yes';
  } catch {
    return false;
  }
}

/** Lingering lets the user service start at boot, before anyone logs in. */
export function setStartOnBoot(on: boolean): string {
  const user = userInfo().username;
  sh('loginctl', [on ? 'enable-linger' : 'disable-linger', user]);
  return on ? 'start on boot enabled (loginctl enable-linger)' : 'start on boot disabled (service still starts at login)';
}
