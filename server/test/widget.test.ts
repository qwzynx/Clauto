import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopStale } from '../src/widget.ts';

const lock = (packages: Record<string, { version: string }>) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });

function desktop(want: Record<string, { version: string }>, have?: Record<string, { version: string }> | null) {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-desktop-'));
  writeFileSync(join(dir, 'package-lock.json'), lock(want));
  if (have !== undefined) {
    mkdirSync(join(dir, 'node_modules'));
    if (have) writeFileSync(join(dir, 'node_modules/.package-lock.json'), JSON.stringify({ packages: have }));
  }
  return dir;
}

test("the widget's runtime is reinstalled by an update only when it changed or a past install was cut short", () => {
  const want = { 'node_modules/electron': { version: '44.4.5' }, 'node_modules/got': { version: '11.8.6' } };
  // Never turned on: nothing to keep in step.
  assert.equal(desktopStale(desktop(want)), false);
  assert.equal(desktopStale(desktop(want, { ...want })), false);
  // An update moved Electron on, or dropped a package.
  assert.equal(desktopStale(desktop(want, { ...want, 'node_modules/electron': { version: '44.4.4' } })), true);
  assert.equal(desktopStale(desktop(want, { ...want, 'node_modules/old': { version: '1.0.0' } })), true);
  // A folder npm didn't finish (no record of what it installed).
  assert.equal(desktopStale(desktop(want, null)), true);
});
