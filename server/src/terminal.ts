import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, resolve } from 'node:path';
import { isDir } from './paths.ts';
import { which } from './platform.ts';

// Store app execution aliases can be launchable even when Node's stat reports EACCES.
// Resolve them through Windows command discovery instead of the filesystem-based which().
export const WINDOWS_TERMINAL_SETTINGS = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
$selected = (Get-ItemProperty -LiteralPath 'HKCU:\\Console\\%%Startup' -ErrorAction SilentlyContinue).DelegationTerminal
$terminal = Get-Command wt.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (!$terminal -and $env:LOCALAPPDATA) {
  $terminal = Get-Command (Join-Path $env:LOCALAPPDATA 'Microsoft\\WindowsApps\\wt.exe') -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
}
@{ delegation = [string]$selected; terminal = [string]$terminal.Source } | ConvertTo-Json -Compress
`;

// The server and this helper are hidden. The requested terminal must explicitly be visible;
// directly execFile-ing wt with windowsHide:true creates invisible Windows Terminal windows.
export const WINDOWS_TERMINAL_LAUNCH = `
$ErrorActionPreference = 'Stop'
if ($env:CLAUTO_TERMINAL_EXE) {
  Start-Process -FilePath $env:CLAUTO_TERMINAL_EXE -ArgumentList '-w new new-tab -d .' -WorkingDirectory $env:CLAUTO_TERMINAL_DIR -WindowStyle Normal
} else {
  $shell = Get-Command pwsh.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (!$shell) { $shell = Get-Command powershell.exe -CommandType Application -ErrorAction Stop }
  Start-Process -FilePath $shell.Source -WorkingDirectory $env:CLAUTO_TERMINAL_DIR -WindowStyle Normal
}
`;

/** Explicit directory arguments also work for terminals that forward to an existing process. */
export function linuxTerminalArgs(terminal: string, cwd: string): string[] {
  switch (basename(terminal)) {
    case 'xdg-terminal-exec': return [`--dir=${cwd}`];
    case 'gnome-terminal':
    case 'xfce4-terminal': return [`--working-directory=${cwd}`];
    case 'konsole': return ['--workdir', cwd];
    case 'kitty': return ['--directory', cwd];
    case 'alacritty': return ['--working-directory', cwd];
    default: return []; // xterm and x-terminal-emulator inherit cwd.
  }
}

/** Catch startup failures instead of reporting success merely because spawn succeeded. */
export async function launchDesktopTerminal(command: string, args: string[], cwd: string): Promise<void> {
  await new Promise<void>((done, reject) => {
    const child = spawn(command, args, { cwd, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Keep draining diagnostics without holding the server open or closing the terminal's pipe.
      (child.stderr as (NodeJS.ReadableStream & { unref?: () => void }) | null)?.unref?.();
      child.unref();
      if (error) reject(error); else done();
    };
    child.stderr?.on('data', (data: Buffer) => { stderr = (stderr + data.toString()).slice(-4096); });
    child.once('error', finish);
    child.once('exit', (code, signal) => finish(code === 0 ? undefined : new Error(stderr.trim() || `Terminal exited (${signal ?? code})`)));
    // Some launchers exit immediately; others live for the whole interactive session.
    child.once('spawn', () => { timer = setTimeout(() => finish(), 500); });
  });
}

/** Only launch wt directly when it is the selected terminal, so its default profile is preserved. */
export function useWindowsTerminal(delegation: string, available: boolean): boolean {
  const selected = delegation.trim().toLowerCase();
  return available && ['', '{00000000-0000-0000-0000-000000000000}', '{e12cff52-a866-4c77-9a90-f570a7aa2c6b}'].includes(selected);
}

/** Open an interactive terminal on the server's desktop, without treating the path as shell code. */
export async function openTerminal(dir: string): Promise<void> {
  if (!dir || !isDir(dir)) throw new Error('Project directory does not exist or is not a folder');
  const cwd = resolve(dir);
  if (process.platform === 'win32') {
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TERMINAL_SETTINGS],
    { windowsHide: true, timeout: 10_000 });
    const { delegation, terminal: wt } = JSON.parse(stdout) as { delegation: string; terminal: string };
    // No profile override for wt; its user's default profile wins. Paths travel as environment
    // values, never interpolated shell code. '-d .' also avoids wt's semicolon command parser.
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TERMINAL_LAUNCH],
    { cwd, env: { ...process.env, CLAUTO_TERMINAL_DIR: cwd, CLAUTO_TERMINAL_EXE: useWindowsTerminal(delegation, !!wt) ? wt : '' }, windowsHide: true, timeout: 10_000 });
    return;
  }
  if (process.platform === 'darwin') {
    await promisify(execFile)('open', ['-a', 'Terminal', cwd], { timeout: 10_000 });
    return;
  }
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error('No desktop session is available on the computer running Clauto. Start Clauto in your desktop session to open a terminal.');
  }
  const terminal = ['xdg-terminal-exec', process.env.TERMINAL, 'x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'kitty', 'alacritty', 'xterm']
    .filter((name): name is string => !!name).map((name) => which(name)).find(Boolean);
  if (!terminal) throw new Error('No supported terminal is installed on the computer running Clauto');
  await launchDesktopTerminal(terminal, linuxTerminalArgs(terminal, cwd), cwd);
}
