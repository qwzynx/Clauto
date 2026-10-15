import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useWindowsTerminal } from '../src/terminal.ts';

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
