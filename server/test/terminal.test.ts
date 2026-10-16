import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { useWindowsTerminal, WINDOWS_TERMINAL_SETTINGS, WINDOWS_TERMINAL_LAUNCH, linuxTerminalArgs, launchDesktopTerminal, openTerminal } from '../src/terminal.ts';

test('a hidden Windows helper explicitly opens a visible terminal with the default profile', { skip: process.platform !== 'win32' }, () => {
  const dir = "C:\\Projects\\é & quotes' $value; [test]";
  const exe = 'C:\\Users\\Example User\\WindowsApps\\wt.exe';
  const script = `
function Start-Process {
  param($FilePath, $ArgumentList, $WorkingDirectory, $WindowStyle)
  @{ exe = $FilePath; args = $ArgumentList; cwd = $WorkingDirectory; visibility = $WindowStyle } | ConvertTo-Json -Compress
}
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
${WINDOWS_TERMINAL_LAUNCH}`;
  const launched = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, CLAUTO_TERMINAL_DIR: dir, CLAUTO_TERMINAL_EXE: exe },
  }));
  assert.deepEqual(launched, { exe, args: '-w new new-tab -d .', cwd: dir, visibility: 'Normal' });
});

test('Windows fallback opens PowerShell visibly instead of silently forcing CMD', { skip: process.platform !== 'win32' }, () => {
  const script = `
function Get-Command { [pscustomobject]@{ Source = 'C:\\PowerShell 7\\pwsh.exe' } }
function Start-Process {
  param($FilePath, $WorkingDirectory, $WindowStyle)
  @{ exe = $FilePath; cwd = $WorkingDirectory; visibility = $WindowStyle } | ConvertTo-Json -Compress
}
${WINDOWS_TERMINAL_LAUNCH}`;
  const launched = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, CLAUTO_TERMINAL_DIR: 'C:\\Projects', CLAUTO_TERMINAL_EXE: '' },
  }));
  assert.deepEqual(launched, { exe: 'C:\\PowerShell 7\\pwsh.exe', cwd: 'C:\\Projects', visibility: 'Normal' });
});

test('Linux desktop launchers receive an explicit directory as a literal argument', () => {
  const cwd = '/projects/a b;$(whoami)';
  assert.deepEqual(linuxTerminalArgs('/usr/bin/xdg-terminal-exec', cwd), [`--dir=${cwd}`]);
  assert.deepEqual(linuxTerminalArgs('/usr/bin/gnome-terminal', cwd), [`--working-directory=${cwd}`]);
  assert.deepEqual(linuxTerminalArgs('/usr/bin/konsole', cwd), ['--workdir', cwd]);
  assert.deepEqual(linuxTerminalArgs('/usr/bin/kitty', cwd), ['--directory', cwd]);
  assert.deepEqual(linuxTerminalArgs('/usr/bin/xterm', cwd), []);
});

test('desktop launch failures surface their diagnostic instead of reporting success', async () => {
  await assert.rejects(launchDesktopTerminal(process.execPath, ['-e', 'process.stderr.write("Cannot open display"); process.exit(1)'], process.cwd()), /Cannot open display/);
  await assert.rejects(launchDesktopTerminal('clauto-nonexistent-terminal', [], process.cwd()), /ENOENT/);
});

test('desktop launch accepts both dispatchers and persistent terminal processes', async () => {
  await launchDesktopTerminal(process.execPath, ['-e', 'process.exit(0)'], process.cwd());
  await launchDesktopTerminal(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 1000)'], process.cwd());
});

test('missing project directories are rejected before launching anything', async () => {
  await assert.rejects(openTerminal(''), /directory does not exist/);
});

test('Windows discovery preserves a launchable app alias without requiring a readable file', { skip: process.platform !== 'win32' }, () => {
  const alias = 'C:\\Users\\Example User\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe';
  // This path does not exist: it represents an alias that command discovery can resolve,
  // but a filesystem check cannot. No terminal is opened by this test.
  const script = `
function Get-ItemProperty { @{ DelegationTerminal = '{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}' } }
function Get-Command { [pscustomobject]@{ Source = '${alias}' } }
${WINDOWS_TERMINAL_SETTINGS}`;
  const settings = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }));
  assert.equal(settings.terminal, alias);
  assert.equal(useWindowsTerminal(settings.delegation, !!settings.terminal), true);
});

test('Windows discovery handles an absent terminal alias', { skip: process.platform !== 'win32' }, () => {
  const script = `
function Get-ItemProperty { @{} }
function Get-Command { }
${WINDOWS_TERMINAL_SETTINGS}`;
  const settings = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }));
  assert.equal(settings.terminal, '');
  assert.equal(useWindowsTerminal(settings.delegation, !!settings.terminal), false);
});

test('Windows Terminal uses the default profile for automatic and explicit selection', () => {
  assert.equal(useWindowsTerminal('', true), true);
  assert.equal(useWindowsTerminal('{00000000-0000-0000-0000-000000000000}', true), true);
  assert.equal(useWindowsTerminal(' {E12CFF52-A866-4C77-9A90-F570A7AA2C6B}\r\n', true), true);
});

test('terminal selection respects legacy and third-party hosts and missing wt', () => {
  assert.equal(useWindowsTerminal('{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}', true), false);
  assert.equal(useWindowsTerminal('{86633F1F-6454-40EC-89CE-DA4EBA977EE2}', true), false);
  assert.equal(useWindowsTerminal('{another-terminal}', true), false);
  assert.equal(useWindowsTerminal('', false), false);
  assert.equal(useWindowsTerminal('{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}', false), false);
});
