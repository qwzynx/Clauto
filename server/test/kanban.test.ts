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
  isKanbanText,
  laneCards,
  collectDone,
} from '../src/kanban/parser.ts';
import { BoardChangedError, BoardStore, renameRetry } from '../src/kanban/board.ts';
import { PathGuard, resolveBoardFile } from '../src/paths.ts';
import { taskPrompt } from '../src/autopilot/task.ts';

// LF whatever the checkout's line-ending setting (autocrlf turns the file into CRLF on Windows).
const fixture = readFileSync(new URL('./fixtures/board.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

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

const MULTI = '---\n\nkanban-plugin: board\n\n---\n\n## This week\n\n- [ ] Big card %%clauto:aaa111%%\n\tFirst paragraph.\n\n\tSecond paragraph.\n\t\n\t%% ↳ earlier note %%\n- [ ] Next card\n\n\n## Doing\n\n\n\n';

test('the user\'s own <!-- --> and %% %% comments never reach a card\'s title or body, but Clauto\'s ↳ notes do', () => {
  const text = '## This week\n\n- [ ] Fix it <!-- private --> %%clauto:bbb222%%\n\tKeep this <!-- inline --> text\n\t<!-- whole line -->\n\t%% obsidian\n\tmulti-line %%\n\t<!-- ↳ Needs input: which one? -->\n\tAnswer: the first\n';
  const card = cards(findLane(parseBoard(text), 'This week')!)[0];
  assert.equal(cardTitle(card), 'Fix it');
  assert.equal(cardBody(card), 'Keep this  text\n↳ Needs input: which one?\nAnswer: the first');
});

test('a blank line between a card\'s paragraphs keeps the whole body in the card, round trip included', () => {
  for (const text of [MULTI, MULTI.replace(/\n/g, '\r\n')]) {
    const b = parseBoard(text);
    assert.equal(serializeBoard(b), text);
    const week = cards(findLane(b, 'This week')!);
    assert.equal(week.length, 2);
    assert.equal(cardBody(week[0]), 'First paragraph.\n\nSecond paragraph.\n\n↳ earlier note');
    // Nothing of the card is left behind as a loose lane item.
    assert.equal(findLane(b, 'This week')!.items.filter((it) => it.kind === 'raw' && it.line.trim() !== '').length, 0);
    // The whole card travels together, and a note lands after its last paragraph.
    moveCard(b, 'aaa111', 'Doing');
    appendNote(b, findCard(b, 'aaa111')!.card, 'picked up');
    const moved = serializeBoard(b);
    assert.deepEqual(cards(findLane(b, 'This week')!).map(cardTitle), ['Next card']);
    const doing = cards(findLane(parseBoard(moved), 'Doing')!);
    assert.equal(cardBody(doing[0]), 'First paragraph.\n\nSecond paragraph.\n\n↳ earlier note\n↳ picked up');
    assert.equal(serializeBoard(parseBoard(moved)), moved);
  }
});

test('a blank line before anything that is not indented text still ends the card', () => {
  const text = '## A\n\n- [ ] one\n\ttext\n\n\n- [ ] two\n\n\n## B\n\n- [ ] three\n\n%% kanban:settings\n```\n{}\n```\n%%';
  const b = parseBoard(text);
  assert.equal(serializeBoard(b), text);
  const a = findLane(b, 'A')!;
  assert.deepEqual(a.items.map((it) => it.kind === 'card' ? it.lines.length : 'raw'), ['raw', 2, 'raw', 'raw', 1, 'raw', 'raw']);
  assert.equal(cards(findLane(b, 'B')!).length, 1);
});

test('note indentation is taken from the first text line even when a blank line comes first', () => {
  const b = parseBoard('---\nkanban-plugin: board\n---\n## A\n\n- [ ] one\n\n    spaced\n- [ ] two\n');
  appendNote(b, cards(findLane(b, 'A')!)[1], 'n');
  assert.match(serializeBoard(b), /- \[ \] two\n    %% ↳ n %%/);
});

test('a copy-pasted card gets a fresh id, so moves and branches never land on the original', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-dup-'));
  const file = join(dir, 'Board.md');
  writeFileSync(file, '---\n\nkanban-plugin: board\n\n---\n\n## This week\n\n- [ ] Copy %%clauto:abc123%%\n- [ ] Queued twin %%clauto:def456%%\n- [ ] Queued twin again %%clauto:def456%%\n\n\n## Doing\n\n\n\n## Testing\n\n- [ ] Original %%clauto:abc123%%\n\n\n');
  const store = new BoardStore(new PathGuard([], [dir]));
  const top = store.topCard(file, 'This week')!;
  assert.equal(top.title, 'Copy');
  assert.notEqual(top.id, 'abc123');
  // The original keeps its id (and so its history); moving by id finds the right card.
  assert.equal(store.card(file, 'abc123')?.card.title, 'Original');
  store.move(file, top.id, 'Doing');
  assert.equal(store.card(file, top.id)?.lane, 'Doing');
  assert.equal(store.card(file, 'abc123')?.lane, 'Testing');
  // Twins queued in the same lane: the one at the top keeps the id until it has moved on, then the next is renamed.
  assert.equal(store.topCard(file, 'This week')!.id, 'def456');
  store.move(file, 'def456', 'Doing');
  const next = store.topCard(file, 'This week')!;
  assert.equal(next.title, 'Queued twin again');
  assert.notEqual(next.id, 'def456');
});

test('a board file that is held for a moment is renamed over again; other errors and long locks give up', () => {
  const failing = (code: string, times: number) => {
    let calls = 0;
    return { calls: () => calls, rename: () => { if (++calls <= times) throw Object.assign(new Error(code), { code }); } };
  };
  const busy = failing('EBUSY', 2);
  renameRetry('a', 'b', busy.rename);
  assert.equal(busy.calls(), 3);
  const locked = failing('EPERM', 99);
  assert.throws(() => renameRetry('a', 'b', locked.rename), /EPERM/);
  assert.equal(locked.calls(), 4);
  const missing = failing('ENOENT', 99);
  assert.throws(() => renameRetry('a', 'b', missing.rename), /ENOENT/);
  assert.equal(missing.calls(), 1);
});

// --- plain Markdown lists ---

const TODO = [
  '---',
  'tags:',
  '- project',
  '---',
  '',
  '# My app',
  '',
  '- Set up CI',
  '',
  '## Auth',
  '',
  '- Add login page',
  '  with a remember-me box',
  '- [x] Hash passwords',
  '* Rate limit the API',
  '',
  '## UI polish',
  '',
  '- [ ] Dark mode',
  '- [docs](https://example.com) for the theme',
  '',
  '```sh',
  '## not a heading',
  '- not a task',
  '```',
  '',
  '***',
  '',
  '## Backlog',
  '',
  '- Someday: plugins',
  '',
].join('\n');

function todoFile(text = TODO) {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-list-'));
  const file = join(dir, 'TODO.md');
  writeFileSync(file, text);
  return { dir, file, store: new BoardStore(new PathGuard([], [dir])) };
}

test('a plain list round-trips; its work sections are This week, top to bottom, and its own lanes are left alone', () => {
  assert.ok(isKanbanText(fixture));
  assert.ok(!isKanbanText(TODO));
  for (const text of [TODO, TODO.replace(/\n/g, '\r\n')]) assert.equal(serializeBoard(parseBoard(text)), text);
  const b = parseBoard(TODO);
  assert.ok(b.plain);
  // Front matter, code blocks and rules are no tasks and no headings; a ticked task and the Backlog aren't queued.
  assert.deepEqual(laneCards(b, 'This week').map(cardTitle), ['Set up CI', 'Add login page', 'Rate limit the API', 'Dark mode', '[docs](https://example.com) for the theme']);
  assert.equal(cardBody(laneCards(b, 'This week')[1]), 'with a remember-me box');
  assert.deepEqual(laneCards(b, 'Backlog').map(cardTitle), ['Someday: plugins']);
  assert.deepEqual(missingLanes(b), []);
  const lanes = [...snapshot(b).values()].map((c) => `${c.lane}:${c.title}`);
  assert.ok(lanes.includes('Done:Hash passwords') && lanes.includes('This week:Rate limit the API'));
});

test('a plain list task goes through Doing, Testing and Done at the end of the file, and back to its own section', () => {
  const { file, store } = todoFile();
  const view = store.view(file);
  assert.equal(view.format, 'list');
  assert.deepEqual(view.lanes.map((l) => `${l.name}:${l.cards.length}`), ['Backlog:1', 'This week:5', 'Done:1']);
  assert.equal(view.lanes[1].cards[1].section, 'Auth');

  const card = store.claim(file, 'This week', 1, 'Add login page')!;
  assert.equal(card.section, 'Auth');
  assert.deepEqual(store.move(file, card.id, 'Doing', 'picked up'), { from: 'This week', to: 'Doing' });
  assert.equal(store.topCard(file, 'This week')!.title, 'Set up CI');
  store.move(file, card.id, 'Testing', 'ready -->');
  store.move(file, card.id, 'Done');
  const text = readFileSync(file, 'utf8');
  // Clauto's sections come after everything else, in lane order; the user's text is untouched.
  assert.ok(text.replace(/ <!-- clauto:\w+ -->/g, '').startsWith(TODO.slice(0, TODO.indexOf('- Add login page'))));
  assert.ok(text.endsWith(`- Someday: plugins\n\n## Doing\n\n\n## Testing\n\n\n## Done\n\n- [x] Add login page <!-- clauto:${card.id} § Auth -->\n  with a remember-me box\n  <!-- ↳ picked up -->\n  <!-- ↳ ready - -> -->\n`), text);
  assert.equal(serializeBoard(parseBoard(text)), text);
  assert.deepEqual(store.card(file, card.id), { lane: 'Done', card: { id: card.id, title: 'Add login page', body: 'with a remember-me box\n↳ picked up\n↳ ready - ->', checked: true, section: 'Auth' } });

  // Requeued, it is open again at the top of the section it came from.
  assert.deepEqual(store.move(file, card.id, 'This week'), { from: 'Done', to: 'This week' });
  assert.ok(readFileSync(file, 'utf8').includes(`## Auth\n\n- [ ] Add login page <!-- clauto:${card.id} -->\n  with a remember-me box`));
  assert.equal(store.card(file, card.id)!.lane, 'This week');
});

test('a plain list without headings works too, and its new sections keep CRLF line endings', () => {
  for (const nl of ['\n', '\r\n']) {
    const { file, store } = todoFile(['# TODO', '', '- a', '- b', ''].join(nl));
    const a = store.topCard(file, 'This week')!;
    assert.equal(a.section, undefined);
    store.move(file, a.id, 'Done');
    assert.equal(readFileSync(file, 'utf8'), ['# TODO', '', '- b', '', '## Done', '', `- [x] a <!-- clauto:${a.id} -->`, ''].join(nl));
    store.move(file, a.id, 'This week');
    assert.deepEqual(store.topCards(file, 'This week', 5).map((c) => c.title), ['a', 'b']);
    // Ideas and other new cards are written the plain way too.
    const b = parseBoard(readFileSync(file, 'utf8'));
    moveCard(b, a.id, 'Icebox');
    assert.match(serializeBoard(b), /## Icebox/);
  }
});

test('a task ticked off in place counts as Done; moved back to This week it is unticked where it stands', () => {
  const b = parseBoard('## Work\n\n- [x] shipped <!-- clauto:aaa111 -->\n- next\n');
  assert.equal([...snapshot(b).values()][0].lane, 'Done');
  assert.deepEqual(moveCard(b, 'aaa111', 'This week'), { from: 'Done', to: 'This week' });
  assert.equal(serializeBoard(b), '## Work\n\n- [ ] shipped <!-- clauto:aaa111 -->\n- next\n');
});

test('a folder without a Kanban board finds its TODO.md; a task tells the AI which section it is from', () => {
  const { dir, file, store } = todoFile();
  writeFileSync(join(dir, 'notes.md'), '# Notes\n');
  assert.equal(resolveBoardFile(dir, new PathGuard([], [dir])), file);
  const card = store.claim(file, 'This week', 1, 'Add login page')!;
  assert.equal(taskPrompt(card, []).prompt, 'Add login page\n\nwith a remember-me box\n\n(From the "Auth" section of the project\'s task list.)');
});

test('collecting a plain list\'s ticked tasks keeps their order, above what Done already holds; a board is left alone', () => {
  const text = '# App\n\n- [x] one\n\n## A\n\n- [x] two\n  details\n- open\n\n## Done\n\n- [x] older\n';
  const b = parseBoard(text);
  assert.equal(collectDone(b), 2);
  assert.equal(serializeBoard(b), '# App\n\n\n## A\n\n- open\n\n## Done\n\n- [x] one\n- [x] two\n  details\n- [x] older\n');
  assert.equal(collectDone(b), 0);
  const board = parseBoard(fixture);
  assert.equal(collectDone(board), 0);
  assert.equal(serializeBoard(board), fixture);
});

// --- editing a card in place ---

function boardFile(text: string, name = 'b.md') {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-edit-'));
  const file = join(dir, name);
  writeFileSync(file, text);
  const store = new BoardStore(new PathGuard([], [dir]));
  const read = () => readFileSync(file, 'utf8');
  const ref = (lane: string, title: string) => ({ lane, index: store.view(file).lanes.find((l) => l.name === lane)!.cards.findIndex((c) => c.title === title), title });
  return { file, store, read, ref };
}

const KANBAN = (card: string) => `---\n\nkanban-plugin: board\n\n---\n\n## This week\n\n${card}\n\n## Blocked\n\n## Doing\n\n## Testing\n\n## Done\n\n**Complete**\n\n%% kanban:settings\n\`\`\`\n{"kanban-plugin":"board"}\n\`\`\`\n%%`;
const CARD = '- [ ] Fix login %%clauto:ab12cd%%\n\tfirst line\n\t<!-- my own note -->\n\t%% ↳ Needs input: which flow? %%\n\tthe answer\n\t%% ↳ Tried twice %%';

test('editing a board card: title only, body only, both; id, checkbox, hidden comments and history stay in order', () => {
  const t = boardFile(KANBAN(CARD.replace('[ ]', '[x]')));
  const ref = () => t.ref('This week', 'Fix login');
  // Title only.
  let v = t.store.editCard(t.file, ref(), { title: ' Fix the   login ', body: cardBody(cards(findLane(parseBoard(t.read()), 'This week')!)[0]) });
  assert.equal(v.title, 'Fix the login');
  assert.equal(v.id, 'ab12cd');
  assert.equal(v.checked, true);
  assert.equal(t.read(), KANBAN(CARD.replace('[ ] Fix login', '[x] Fix the login')));
  // Body only: the history lines and the hidden comment stay, the id and the title are untouched.
  v = t.store.editCard(t.file, t.ref('This week', 'Fix the login'), { title: 'Fix the login', body: 'new first\nsecond\n↳ Needs input: which flow?\nreply\n↳ Tried twice' });
  assert.equal(v.body, 'new first\nsecond\n↳ Needs input: which flow?\nreply\n↳ Tried twice');
  assert.equal(
    t.read(),
    KANBAN('- [x] Fix the login %%clauto:ab12cd%%\n\tnew first\n\tsecond\n\t<!-- my own note -->\n\t%% ↳ Needs input: which flow? %%\n\treply\n\t%% ↳ Tried twice %%'),
  );
  // A history line taken out of the text comes back after it; one that is not Clauto's own is dropped.
  v = t.store.editCard(t.file, t.ref('This week', 'Fix the login'), { title: 'Fix it', body: 'only this\n↳ made up' });
  assert.equal(v.title, 'Fix it');
  assert.equal(v.id, 'ab12cd');
  assert.equal(v.body, 'only this\n↳ Needs input: which flow?\n↳ Tried twice');
  assert.ok(t.read().includes('\t<!-- my own note -->\n\t%% ↳ Needs input: which flow? %%\n\t%% ↳ Tried twice %%'));
});

test('saving a card as the view showed it leaves the file byte for byte as it was', () => {
  for (const text of [
    KANBAN(CARD),
    KANBAN(CARD).replace(/\n/g, '\r\n'),
    KANBAN('- [ ] Plain\n\tline one\n\n\t\tdeeper\n\t%% a comment %% tail'),
    KANBAN('- [ ] Titled <!-- why --> %%clauto:ab12cd%%'),
    '# T\n\n## Work\n\n- Do it <!-- clauto:ab12cd § Work -->\n    nested\n  <!-- hidden -->\n  <!-- ↳ Blocked: x -->\n\n',
    '# T\n\n## Work\n\n- [ ] Do it\n  two\n    four\n',
  ]) {
    const t = boardFile(text);
    const lane = 'This week';
    const card = t.store.view(t.file).lanes.find((l) => l.name === lane)!.cards[0] ?? t.store.view(t.file).lanes.find((l) => l.name === lane)!.cards[0];
    assert.ok(card, text);
    t.store.editCard(t.file, t.ref(lane, card.title), { title: card.title, body: card.body });
    assert.equal(t.read(), text);
  }
});

test('editing a plain list task keeps its id comment (with its section), checkbox and history, in the list\'s own indentation', () => {
  const text = '# T\n\n## Work\n\n- [ ] Ship it <!-- clauto:ab12cd § Work -->\n  - old\n  <!-- hidden -->\n  <!-- ↳ Blocked: x -->\n- other\n';
  const t = boardFile(text);
  const v = t.store.editCard(t.file, t.ref('This week', 'Ship it'), { title: 'Ship it now', body: 'new\n  - sub\n↳ Blocked: x' });
  assert.equal(v.title, 'Ship it now');
  assert.equal(v.id, 'ab12cd');
  assert.equal(t.read(), '# T\n\n## Work\n\n- [ ] Ship it now <!-- clauto:ab12cd § Work -->\n  new\n    - sub\n  <!-- hidden -->\n  <!-- ↳ Blocked: x -->\n- other\n');
});

test('editing a CRLF file keeps it CRLF, on the title, new body lines and kept lines', () => {
  const t = boardFile(KANBAN(CARD).replace(/\n/g, '\r\n'));
  t.store.editCard(t.file, t.ref('This week', 'Fix login'), { title: 'Fix the login', body: 'a\nb\n↳ Needs input: which flow?' });
  const out = t.read();
  assert.ok(!/[^\r]\n/.test(out), 'every line break is still CRLF');
  assert.ok(out.includes('- [ ] Fix the login %%clauto:ab12cd%%\r\n\ta\r\n\tb\r\n\t<!-- my own note -->\r\n\t%% ↳ Needs input: which flow? %%\r\n\t%% ↳ Tried twice %%\r\n'));
});

test('a title that is empty, too long or would hide the rest of the line is refused, and the board is not touched', () => {
  const t = boardFile(KANBAN(CARD));
  const before = t.read();
  for (const title of ['', '   ', 'x'.repeat(501), 'a %% b', 'a --> b', 'a <!-- b'])
    assert.throws(() => t.store.editCard(t.file, t.ref('This week', 'Fix login'), { title, body: '' }), /title/, title);
  assert.equal(t.read(), before);
});

test('editing with a stale reference is a BoardChangedError', () => {
  const t = boardFile(KANBAN(CARD));
  const ref = t.ref('This week', 'Fix login');
  assert.throws(() => t.store.editCard(t.file, { ...ref, title: 'Something else' }, { title: 'x', body: '' }), BoardChangedError);
  assert.throws(() => t.store.editCard(t.file, { ...ref, index: 4 }, { title: 'x', body: '' }), BoardChangedError);
  assert.throws(() => t.store.answerCard(t.file, { ...ref, index: 4 }, 'yes'), BoardChangedError);
});

test('an answer goes after the card\'s history and puts the card on top of This week, on a board and on a plain list', () => {
  const board = KANBAN('- [ ] First %%clauto:aaaaaa%%').replace('## Blocked\n', '## Blocked\n\n- [ ] Stuck %%clauto:bbbbbb%%\n\tdetail\n\t%% ↳ Needs input: which one? %%\n');
  const t = boardFile(board);
  const res = t.store.answerCard(t.file, t.ref('Blocked', 'Stuck'), 'the second one\nplease');
  assert.deepEqual(res, { from: 'Blocked', to: 'This week' });
  const b = parseBoard(t.read());
  const week = cards(findLane(b, 'This week')!);
  assert.deepEqual(week.map(cardTitle), ['Stuck', 'First']);
  assert.equal(cardBody(week[0]), 'detail\n↳ Needs input: which one?\nthe second one\nplease');
  assert.equal(cards(findLane(b, 'Blocked')!).length, 0);

  const plain = '# T\n\n## Work\n\n- first\n- second\n  <!-- ↳ Needs input: ok? -->\n\n## Blocked\n\n- [ ] Stuck <!-- clauto:bbbbbb § Work -->\n  <!-- ↳ Needs input: which? -->\n';
  const p = boardFile(plain);
  assert.deepEqual(p.store.answerCard(p.file, p.ref('Blocked', 'Stuck'), 'this one'), { from: 'Blocked', to: 'This week' });
  const view = p.store.view(p.file);
  assert.deepEqual(view.lanes.find((l) => l.name === 'This week')!.cards.map((c) => c.title), ['Stuck', 'first', 'second']);
  assert.equal(view.lanes.find((l) => l.name === 'This week')!.cards[0].body, '↳ Needs input: which?\nthis one');
  assert.throws(() => p.store.answerCard(p.file, p.ref('This week', 'Stuck'), '  '), /empty/);
});
