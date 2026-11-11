import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linkTargets, linkedNotes, notesSection, vaultDenyRules, vaultRoot } from '../src/kanban/links.ts';
import { taskPrompt } from '../src/autopilot/task.ts';
import { canonical } from '../src/paths.ts';

/** An absolute path as Claude's permission rules spell it: "//home/me/Vault", and "//c/Users/me/Vault" on Windows. */
function ruleRoot(p: string): string {
  const posix = process.platform === 'win32' ? p.replace(/\\/g, '/').replace(/^([a-zA-Z]):/, (_, d: string) => `/${d.toLowerCase()}`) : p;
  return '/' + posix.replace(/[*?[\]\\]/g, '\\$&'); // glob characters in a path are escaped
}

test('permission rule paths are spelled the way Claude reads them', () => {
  if (process.platform === 'win32') assert.equal(ruleRoot('C:\\Users\\me\\Vault'), '//c/Users/me/Vault');
  else assert.equal(ruleRoot('/home/me/Vault'), '//home/me/Vault');
});

function vault() {
  const root = mkdtempSync(join(tmpdir(), 'clauto-vault-'));
  const put = (rel: string, text: string) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  mkdirSync(join(root, '.obsidian'));
  put('Boards/Work.md', '---\nkanban-plugin: board\n---\n');
  put('Boards/Local.md', 'local note');
  put('Specs/Login.md', 'login spec, see [[Secret]]');
  put('Specs/Deep/Api.md', 'api spec');
  put('Other/Login.md', 'the other login');
  put('Secret.md', 'private diary');
  put('.trash/Gone.md', 'deleted');
  return { root, board: join(root, 'Boards/Work.md'), put };
}

test('finds wiki links, embeds and markdown links in order, once each', () => {
  const t = linkTargets('Do [[Login|the login]] and ![[Specs/Api#Auth]] per [spec](Specs/Deep/Api.md#x), [web](https://x.io/a.md), [[#Local heading]] [[login]]');
  assert.deepEqual(
    t.map((l) => l.target),
    ['Login', 'Specs/Api', 'Specs/Deep/Api.md'],
  );
  assert.equal(t[0].link, '[[Login|the login]]');
});

test('the vault is the nearest folder with .obsidian, else the board folder', () => {
  const { root, board } = vault();
  assert.equal(vaultRoot(board), canonical(root));
  const loose = mkdtempSync(join(tmpdir(), 'clauto-loose-'));
  writeFileSync(join(loose, 'b.md'), '');
  assert.equal(vaultRoot(join(loose, 'b.md')), canonical(loose));
});

test('resolves by path, by name (nearest first) and by partial path', () => {
  const { board } = vault();
  const notes = linkedNotes(board, '[[Local]] [[Specs/Login]] [[Api]] [[Deep/Api]] [x](../Other/Login.md)');
  assert.deepEqual(
    notes.map((n) => [n.path, n.text]),
    [
      ['Boards/Local.md', 'local note'],
      ['Specs/Login.md', 'login spec, see [[Secret]]'],
      ['Specs/Deep/Api.md', 'api spec'],
      ['Other/Login.md', 'the other login'],
    ],
  );
});

test('reads only what the card links to: no second-level links, nothing outside the vault or hidden', () => {
  const { root, board } = vault();
  const outside = mkdtempSync(join(tmpdir(), 'clauto-outside-'));
  writeFileSync(join(outside, 'Leak.md'), 'outside');
  try {
    symlinkSync(join(outside, 'Leak.md'), join(root, 'Specs/Link.md'));
  } catch (e) {
    // Windows only lets accounts with the privilege create file symlinks; the rest of the test still holds without one.
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
  }
  const notes = linkedNotes(board, `[[Specs/Login]] [[Gone]] [[.trash/Gone]] [[Link]] [x](../../${'..'}/etc/passwd.md) [[Work]] [[Missing]]`);
  assert.deepEqual(notes.map((n) => n.path), ['Specs/Login.md']);
  assert.ok(!notes.some((n) => n.text.includes('private diary')));
});

test('long notes are truncated and marked', () => {
  const { board, put } = vault();
  put('Big.md', 'x'.repeat(50_000));
  const [n] = linkedNotes(board, '[[Big]]');
  assert.equal(n.truncated, true);
  assert.equal(n.text.length, 20_000);
  assert.match(notesSection([n]), /note truncated/);
});

test('task prompt adds linked notes after the card; their #tags never pick the model', () => {
  const { board, put } = vault();
  put('Specs/Tagged.md', 'use #opus max for this');
  const ladder = [
    { model: 'sonnet', effort: 'medium' as const },
    { model: 'opus', effort: 'max' as const },
  ];
  const card = { id: 'a1', title: 'Build login', body: 'See [[Tagged]]', checked: false };
  const { prompt, tag } = taskPrompt(card, ladder, board);
  assert.equal(tag, null);
  assert.match(prompt, /^Build login\n\nSee \[\[Tagged\]\]\n\n---\n\n/);
  assert.match(prompt, /### Specs\/Tagged\.md \(linked as \[\[Tagged\]\]\)\n\nuse #opus max for this/);
  assert.equal(taskPrompt(card, ladder).prompt, 'Build login\n\nSee [[Tagged]]');
});

test('deny rules keep Claude out of a vault outside its folder', () => {
  const { root, board } = vault();
  const repo = mkdtempSync(join(tmpdir(), 'clauto-repo-'));
  const rules = vaultDenyRules([board], repo);
  const r = ruleRoot(canonical(root));
  for (const rule of [`Read(${r})`, `Read(${r}/**)`, `Edit(${r})`, `Edit(${r}/**)`]) assert.ok(rules.includes(rule), rule);
  assert.ok(rules.every((x) => !x.includes(canonical(repo))));
});

test('with its folder inside the vault, Claude is denied everything else in the vault', () => {
  const { root, board, put } = vault();
  put('Code/app/main.ts', '');
  put('Code/other/x.md', '');
  const rules = vaultDenyRules([board], join(root, 'Code/app'));
  const at = (rel: string) => `Read(${ruleRoot(rel ? join(canonical(root), rel) : canonical(root))})`;
  for (const rel of ['Secret.md', 'Specs', 'Boards', '.obsidian', 'Code/other']) assert.ok(rules.includes(at(rel)), rel);
  for (const rel of ['', 'Code', 'Code/app']) assert.ok(!rules.includes(at(rel)), rel || 'vault root');
});

test('when the folder is the vault itself, only the board is denied', () => {
  const { root, board } = vault();
  const b = ruleRoot(canonical(board));
  assert.deepEqual(vaultDenyRules([board], root), [`Read(${b})`, `Read(${b}/**)`, `Edit(${b})`, `Edit(${b}/**)`]);
});

test('a note that changed is read again, not served from what was read before', () => {
  const { root, board, put } = vault();
  assert.equal(linkedNotes(board, '[[Specs/Login]]')[0].text, 'login spec, see [[Secret]]');
  // The same size and a modified time that differs.
  put('Specs/Login.md', 'login spec, see [[Secrat]]');
  const later = new Date(Date.now() + 5000);
  utimesSync(join(root, 'Specs/Login.md'), later, later);
  assert.equal(linkedNotes(board, '[[Specs/Login]]')[0].text, 'login spec, see [[Secrat]]');
});
