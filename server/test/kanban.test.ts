import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseBoard,
  serializeBoard,
  findLane,
  cards,
  cardTitle,
  cardBody,
  moveCard,
  setCardId,
  appendNote,
  findCard,
  addMissingLanes,
  missingLanes,
  newBoardText,
  cardChecked,
  snapshot,
} from '../src/kanban/parser.ts';
import { BoardStore } from '../src/kanban/board.ts';
import { PathGuard } from '../src/paths.ts';

const fixture = readFileSync(new URL('./fixtures/board.md', import.meta.url), 'utf8');

test('round-trips the fixture byte for byte', () => {
  assert.equal(serializeBoard(parseBoard(fixture)), fixture);
});

test('round-trips CRLF files, odd content and trailing newlines', () => {
  const crlf = fixture.replace(/\n/g, '\r\n');
  assert.equal(serializeBoard(parseBoard(crlf)), crlf);
  const odd = '---\nkanban-plugin: board\n---\n\nsome stray text\n## A\ntext between\n- [ ] c1\n  cont\n\nloose\n- [ ] c2\n\n';
  assert.equal(serializeBoard(parseBoard(odd)), odd);
  assert.equal(serializeBoard(parseBoard('')), '');
});

test('parses lanes, cards and multi-line bodies; archive stays in the trailer', () => {
  const b = parseBoard(fixture);
  assert.deepEqual(
    b.lanes.map((l) => l.name),
    ['Icebox', 'Backlog', 'This week', 'Doing', 'Blocked', 'Testing', 'Done'],
  );
  const backlog = cards(findLane(b, 'backlog')!);
  assert.equal(cardTitle(backlog[0]), 'Add CSV export');
  assert.equal(cardBody(backlog[0]), 'with column picker\nand a **bold** note');
  assert.equal(cards(findLane(b, 'This week')!).length, 2);
  assert.ok(b.trailer.join('\n').includes('## Archive'));
  assert.deepEqual(missingLanes(b), []);
});

test('moves a card with its id and note, checking it in the Complete lane', () => {
  const b = parseBoard(fixture);
  const top = cards(findLane(b, 'This week')!)[0];
  setCardId(top, 'abc123');
  assert.equal(cardTitle(top), 'Fix login redirect');
  moveCard(b, 'abc123', 'Doing');
  appendNote(b, findCard(b, 'abc123')!.card, 'picked up · sonnet/medium');
  let text = serializeBoard(b);
  assert.match(text, /## Doing\n\n- \[ \] Fix login redirect %%clauto:abc123%%\n\t%% ↳ picked up · sonnet\/medium %%\n/);
  assert.equal(cards(findLane(parseBoard(text), 'This week')!).length, 1);

  moveCard(b, 'abc123', 'Done');
  text = serializeBoard(b);
  const done = findLane(parseBoard(text), 'Done')!;
  assert.equal(cardTitle(cards(done)[0]), 'Fix login redirect');
  assert.ok(cardChecked(cards(done)[0]));
  assert.match(text, /\*\*Complete\*\*\n- \[x\] Fix login redirect/);
  // Re-parsing the edited file is stable.
  assert.equal(serializeBoard(parseBoard(text)), text);
});

test('notes use the indent the file already uses and never add newlines', () => {
  const b = parseBoard('---\nkanban-plugin: board\n---\n\n## This week\n\n- [ ] a\n    four spaces\n- [ ] b\n');
  const b2 = cards(findLane(b, 'This week')!)[1];
  appendNote(b, b2, 'line one\nline two');
  assert.match(serializeBoard(b), /- \[ \] b\n    %% ↳ line one · line two %%/);
});

test('hidden notes preserve user text, retry context, CRLF and card identity across moves', () => {
  const b = parseBoard('## This week\r\n- [ ] Task %%clauto:abc123%%\r\n  User details\r\n  ↳ Older visible history\r\n\r\n## Doing\r\n\r\n\r\n');
  const card = findCard(b, 'abc123')!.card;
  appendNote(b, card, 'quoted %%comment%%\nnext line');
  moveCard(b, 'abc123', 'Doing');
  appendNote(b, card, 'second move');
  const text = serializeBoard(b);
  assert.ok(text.includes('  User details\r\n  ↳ Older visible history\r\n'));
  assert.ok(text.includes('  %% ↳ quoted % %comment% % · next line %%\r\n  %% ↳ second move %%\r\n'));
  assert.ok(!text.replace(/\r\n/g, '').includes('\n'));
  const restored = parseBoard(text);
  assert.equal(serializeBoard(restored), text);
  assert.equal(findCard(restored, 'abc123')!.lane.name, 'Doing');
  assert.equal(cardBody(findCard(restored, 'abc123')!.card), 'User details\n↳ Older visible history\n↳ quoted % %comment% % · next line\n↳ second move');
});

test('adds missing lanes in the standard order', () => {
  const b = parseBoard('---\n\nkanban-plugin: board\n\n---\n\n## Backlog\n\n- [ ] x\n\n\n## Done\n\n\n\n');
  addMissingLanes(b);
  assert.deepEqual(
    b.lanes.map((l) => l.name),
    ['Icebox', 'Backlog', 'This week', 'Doing', 'Blocked', 'Testing', 'Done'],
  );
  const text = serializeBoard(b);
  assert.equal(serializeBoard(parseBoard(text)), text);
  assert.deepEqual(missingLanes(parseBoard(newBoardText())), []);
});

test('snapshot keys survive duplicate titles', () => {
  const b = parseBoard('---\nkanban-plugin: board\n---\n## A\n- [ ] same\n- [ ] same\n');
  assert.equal(snapshot(b).size, 2);
});

test('BoardStore edits atomically and refuses paths outside the guard', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-board-'));
  const file = join(dir, 'Board.md');
  writeFileSync(file, fixture);
  const store = new BoardStore(new PathGuard([], [dir]));
  const top = store.topCard(file, 'This week');
  assert.ok(top?.id);
  store.move(file, top!.id, 'Doing', 'note');
  assert.equal(store.card(file, top!.id)?.lane, 'Doing');
  assert.deepEqual(readdirSync(dir), ['Board.md']);
  assert.throws(() => new BoardStore(new PathGuard([], [join(dir, 'sub')])).read(file), /not allowed/);
});
