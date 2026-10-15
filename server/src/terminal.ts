import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { isDir } from './paths.ts';
import { which } from './platform.ts';

// Store app execution aliases can be launchable even when Node's stat reports EACCES.
// Resolve them through Windows command discovery instead of the filesystem-based which().
export const WINDOWS_TERMINAL_SETTINGS = `
$selected = (Get-ItemProperty -LiteralPath 'HKCU:\\Console\\%%Startup' -ErrorAction SilentlyContinue).DelegationTerminal
$terminal = Get-Command wt.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
@{ delegation = [string]$selected; terminal = [string]$terminal.Source } | ConvertTo-Json -Compress
`;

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
    if (useWindowsTerminal(delegation, !!wt)) {
      // No profile or shell override: wt uses the user's default profile. A relative directory
      // avoids passing path characters (notably semicolons) through wt's command parser.
      await promisify(execFile)(wt, ['-w', 'new', 'new-tab', '-d', '.'], { cwd, windowsHide: true, timeout: 10_000 });
      return;
    }
    // Let Windows delegate a normal console launch to the selected host (including third-party
    // hosts). The hidden helper only starts the visible interactive shell; it is not that shell.
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; Start-Process $env:ComSpec -WorkingDirectory $env:CLAUTO_TERMINAL_DIR"],
    { cwd, env: { ...process.env, CLAUTO_TERMINAL_DIR: cwd }, windowsHide: true, timeout: 10_000 });
    return;
  }
  if (process.platform === 'darwin') {
    await promisify(execFile)('open', ['-a', 'Terminal', cwd], { timeout: 10_000 });
    return;
  }
  const desktopLauncher = which('xdg-terminal-exec');
  const terminal = desktopLauncher ?? (process.env.TERMINAL ? which(process.env.TERMINAL) : null) ?? which('x-terminal-emulator');
  if (!terminal) throw new Error('No supported terminal is installed on the computer running Clauto');
  await new Promise<void>((done, reject) => {
    const child = spawn(terminal, desktopLauncher ? [`--dir=${cwd}`] : [], { cwd, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); done(); });
  });
}
