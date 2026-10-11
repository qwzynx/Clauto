import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SETTINGS } from '../src/db.ts';
import { autoRung, cardComplexity, PRESET_DIAL } from '../src/usage/presets.ts';
import { sizeCard } from '../src/usage/sizing.ts';
import { taskPrompt } from '../src/autopilot/task.ts';

const near = (actual: number, want: number, tol = 0.03, what = '') => assert.ok(Math.abs(actual - want) <= tol, `${what} ${actual} is not within ${tol} of ${want}`);
/** What Auto picks on the default ladder for a card of this size. */
const rungOf = (cx: number) => {
  const r = autoRung(DEFAULT_SETTINGS.ladder, PRESET_DIAL.balanced, cx);
  return `${r.model}/${r.effort}`;
};

test('cards are sized by what they ask for: a table of cards and the rung Auto gives each', () => {
  const csv = "Add CSV export\n\n- pick columns\n- choose delimiter\n- remember the last choice\n- export the filtered rows only\n\nFrom the toolbar and every table's menu, see src/export.ts and src/table.ts.";
  const refactor = 'Refactor the auth flow across server/src/auth.ts, server/src/app.ts and web/src/lib/api.ts, migrate sessions to the new store, and fix the race condition in token refresh.';
  const table: [string, number, string, number?][] = [
    ['Fix a typo in README.md', 0.06, 'sonnet/low'],
    ['Bump the version', 0.04, 'sonnet/low'],
    ['Rename foo to bar everywhere', 0.09, 'sonnet/low'],
    ['Add comment support to the editor', 0.42, 'opus/medium'],
    ['Fix the off-by-one in pagination (see [[Style guide]])', 0.35, 'sonnet/high', 1],
    ['Fix the login bug', 0.32, 'sonnet/medium'],
    ['Add tests for the parser', 0.1, 'sonnet/low'],
    ['Add dark mode that affects multiple parts of the app', 0.52, 'opus/high'],
    [csv, 0.7, 'opus/high'],
    [refactor, 0.85, 'opus/xhigh'],
  ];
  for (const [card, cx, rung, notes] of table) {
    const s = sizeCard(card, notes);
    near(s.cx, cx, 0.03, card.split('\n')[0]);
    assert.equal(rungOf(s.cx), rung, `${card.split('\n')[0]} (${s.cx})`);
    assert.ok(s.why.length > 0);
  }
  assert.equal(sizeCard('Add CSV export').intent, 'feature');
  assert.equal(sizeCard('Refactor the cache').intent, 'heavy');
  assert.equal(sizeCard('Fix the login bug').intent, 'fix');
  assert.equal(sizeCard('Login page flickers').intent, 'other');
  assert.equal(sizeCard('Bug: the login page flickers').intent, 'fix');
  assert.equal(sizeCard('UI: add dark mode').intent, 'feature');
  // The prefix before a colon doesn't hide the verb after it, and a heavy word anywhere in the title makes it heavy.
  near(sizeCard('Filter rework: add a new filter that chooses the main ranking system. It should be either by time or by number of plays').cx, 0.57);
  assert.equal(sizeCard('Add a cache and migrate users to it').intent, 'heavy');
  // The old wrapper is the same number.
  assert.equal(cardComplexity(csv), sizeCard(csv).cx);
});

test('"comment", "typo" and "rename" only make a card mechanical as the object of a light verb', () => {
  assert.ok(sizeCard('Add comment support to the editor').cx >= 0.4);
  assert.ok(sizeCard('Add comments to the parser').cx < 0.15);
  assert.ok(sizeCard('Fix typo in the docs').cx < 0.15);
  assert.ok(sizeCard('Fix the rename bug in the importer').cx >= 0.3);
  assert.equal(sizeCard('Add comments to the parser').intent, 'mechanical');
  assert.equal(sizeCard('Add comment support').intent, 'feature');
  // A heavy word in a typo's title doesn't make the typo heavy.
  assert.equal(sizeCard('Fix a typo in the security docs').intent, 'mechanical');
});

test('mechanical cards never pass 0.20, however much is written; more detail never makes a card smaller', () => {
  const long = `Rename the export button\n${'- and update every place it is used, see src/a.ts src/b.ts src/c.ts src/d.ts across the codebase, it must work\n'.repeat(30)}\`\`\`ts\nconst x = 1;\n\`\`\``;
  assert.ok(sizeCard(long, 5).cx <= 0.2);
  assert.equal(sizeCard(long, 5).intent, 'mechanical');
  for (const base of ['Add CSV export', 'Fix the login bug', 'Refactor the cache', 'Rename the button', 'Login page flickers', 'Add tests for the parser']) {
    let text = base;
    let last = sizeCard(text).cx;
    for (let i = 0; i < 6; i++) {
      text += `\n- one more detail about the thing, step ${i}`;
      const next = sizeCard(text).cx;
      assert.ok(next >= last, `${base}: ${next} after ${last}`);
      last = next;
    }
  }
});

test('Clauto\'s history lines and linked notes never size a card; only how many notes there are does', () => {
  const card = { id: 'abc123', title: 'Add CSV export', body: '- pick columns\n↳ 2026-09-27 14:02 · made the change · 3% (est 2–7%) · clauto/csv@fa8792b · tests pass\n↳ 2026-09-28 10:00 · ⛔ Needs input: which delimiter, across every file and everywhere?', checked: false };
  const plain = taskPrompt({ ...card, body: '- pick columns' }, DEFAULT_SETTINGS.ladder);
  const withHistory = taskPrompt(card, DEFAULT_SETTINGS.ladder);
  assert.ok(withHistory.prompt.includes('↳'), 'the AI still sees the history');
  assert.ok(!withHistory.own.includes('↳'));
  assert.equal(sizeCard(withHistory.own).cx, sizeCard(plain.own).cx);
  // A 5,000-character linked note reaches the AI in the prompt but is only a note to the size: it counts once.
  const vault = mkdtempSync(join(tmpdir(), 'clauto-size-'));
  writeFileSync(join(vault, 'Board.md'), '# board\n');
  writeFileSync(join(vault, 'Style guide.md'), 'x'.repeat(5000));
  const linked = taskPrompt({ id: null, title: 'Fix the off-by-one in pagination', body: 'see [[Style guide]]', checked: false }, DEFAULT_SETTINGS.ladder, join(vault, 'Board.md'));
  assert.equal(linked.notes, 1);
  assert.ok(linked.prompt.length > 5000 && linked.own.length < 100);
  assert.equal(sizeCard(linked.own, linked.notes).cx, sizeCard('Fix the off-by-one in pagination\nsee [[Style guide]]', 1).cx);
  near(sizeCard(plain.own, 1).cx - sizeCard(plain.own, 0).cx, 0.03, 0.001);
  near(sizeCard(plain.own, 10).cx - sizeCard(plain.own, 0).cx, 0.05, 0.001);
  // A tag is not part of what the card says.
  assert.equal(taskPrompt({ ...card, title: 'Add CSV export #opus max', body: '' }, DEFAULT_SETTINGS.ladder).own, 'Add CSV export');
});

test('sizing never throws on odd text', () => {
  for (const text of ['', '   ', '\r\n\r\n', 'Add CSV export\r\n- one\r\n- two\r\n', '🚀🔥 ship it 🎉', '- [ ] ', '[[]] [[a|b]] ```', 'a'.repeat(100_000), '\u0000 ']) {
    const s = sizeCard(text, 2);
    assert.ok(Number.isFinite(s.cx) && s.cx >= 0 && s.cx <= 1, JSON.stringify(text.slice(0, 20)));
  }
  assert.equal(sizeCard('Add CSV export\r\n- one\r\n- two').cx, sizeCard('Add CSV export\n- one\n- two').cx);
});
