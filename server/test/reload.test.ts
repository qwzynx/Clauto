import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exitOnCodeChange } from '../src/reload.ts';

const until = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('a .ts change drains the server and exits once running work finishes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-reload-'));
  mkdirSync(join(dir, 'nested'));
  let drained = false;
  let busy = true;
  let exited = false;
  exitOnCodeChange({ drain: () => (drained = true), idle: () => !busy }, [dir], () => (exited = true));

  writeFileSync(join(dir, 'notes.md'), 'not code');
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(drained, false, 'non-.ts files are ignored');

  writeFileSync(join(dir, 'nested/app.ts'), 'export {}');
  await until(() => drained);
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(exited, false, 'waits while work is running');

  busy = false;
  await until(() => exited);
});
