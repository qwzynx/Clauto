import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { useWindowsTerminal, WINDOWS_TERMINAL_SETTINGS } from '../src/terminal.ts';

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
