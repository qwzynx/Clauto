import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { chatTag, chainPrompt, parseChain, CHAIN_SCHEMA } from '../src/autopilot/branches.ts';
import { forkBranch, currentBranch, subjectFrom } from '../src/autopilot/git.ts';

test('chatTag finds the tag anywhere, as a whole word, and removes it', () => {
  assert.deepEqual(chatTag('Add a thing #same-chat'), { tag: 'same', text: 'Add a thing' });
  assert.deepEqual(chatTag('#NEW-CHAT Add a thing'), { tag: 'new', text: 'Add a thing' });
  assert.deepEqual(chatTag('Title\n\nsome #same-chat body\nmore'), { tag: 'same', text: 'Title\n\nsome body\nmore' });
  assert.deepEqual(chatTag('Add a thing #same-chatty'), { tag: null, text: 'Add a thing #same-chatty' });
  assert.deepEqual(chatTag('No tag here'), { tag: null, text: 'No tag here' });
  assert.equal(chatTag('a #same-chat #new-chat').tag, 'new');
  assert.equal(subjectFrom('Fix it #same-chat'), 'Fix it');
});

test('parseChain accepts only a clear answer', () => {
  assert.deepEqual(parseChain({ related: true, reason: ' same  code ' }), { related: true, reason: 'same code' });
  assert.deepEqual(parseChain({ related: false }), { related: false, reason: '' });
  assert.equal(parseChain({ related: 'yes', reason: 'x' }), null);
  assert.equal(parseChain(null), null);
  assert.deepEqual(CHAIN_SCHEMA.required, ['related', 'reason']);
});

test('chainPrompt lists the earlier cards and at most 40 files, and cuts a long card', () => {
  const files = Array.from({ length: 45 }, (_, i) => `f${i}.ts`);
  const text = chainPrompt('x'.repeat(3000), { cards: [{ title: 'One', summary: 'did it' }, { title: 'Two', summary: null }], files });
  assert.match(text, /- One: did it\n- Two\n/);
  assert.match(text, /f39\.ts \(\+5 more\)/);
  assert.doesNotMatch(text, /f40\.ts/);
  assert.ok(!text.includes('x'.repeat(2001)));
});

test('forkBranch starts a card branch at the tip and keeps the working tree', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-fork-'));
  const sh = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.email', 't@t');
  sh('config', 'user.name', 't');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  sh('add', '-A');
  sh('commit', '-qm', 'init');
  sh('checkout', '-qb', 'clauto/one');
  writeFileSync(join(dir, 'b.txt'), 'b\n');
  await forkBranch(dir, 'clauto/two');
  assert.equal(await currentBranch(dir), 'clauto/two');
  assert.equal(sh('rev-parse', 'clauto/two'), sh('rev-parse', 'clauto/one'));
  assert.match(sh('status', '--porcelain'), /b\.txt/);
  await assert.rejects(forkBranch(dir, 'feature'), /non-clauto/);
  await assert.rejects(forkBranch(dir, 'clauto/two'));
});
