// The Cockpit's grid (shared/cockpit.ts): limits, moving, resizing, adding and checking a layout; and its API, which
// keeps the layout so every device shows the same Cockpit.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BOX_SPECS,
  COLS,
  MAX_BOXES,
  addBox,
  canAdd,
  clampBox,
  compact,
  defaultLayout,
  moveBox,
  overlaps,
  parseLayout,
  removeBox,
  resizeBox,
  settle,
  type CockpitBox,
} from '../../shared/cockpit.ts';
import type { AppState } from '../../shared/types.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-cockpit-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_NO_DESKTOP = '1';
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.CLAUTO_CODEX_BIN = join(root, 'no-codex');
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });

const { createApp } = await import('../src/app.ts');
const { Db } = await import('../src/db.ts');

type Inst = ReturnType<typeof createApp>;
let n = 0;
const live: Inst[] = [];
afterEach(() => {
  for (const i of live.splice(0)) i.close();
});
const fixture = () => {
  const inst = createApp({ db: new Db(join(root, `c${++n}.db`)) });
  live.push(inst);
  return inst;
};
const call = (inst: Inst, path: string, method = 'GET', json: unknown = method === 'GET' ? undefined : {}) =>
  inst.app.request(path, { method, headers: json === undefined ? {} : { 'content-type': 'application/json' }, body: json === undefined ? undefined : JSON.stringify(json) }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });

const box = (id: string, x: number, y: number, w: number, h: number, kind: CockpitBox['kind'] = 'today'): CockpitBox => ({ id, kind, x, y, w, h });
const at = (boxes: CockpitBox[], id: string) => {
  const b = boxes.find((x) => x.id === id)!;
  return [b.x, b.y, b.w, b.h];
};
const noOverlaps = (boxes: CockpitBox[]) => {
  for (const a of boxes) for (const b of boxes) assert.ok(!overlaps(a, b), `${a.id} and ${b.id} overlap`);
};

test('the layouts Clauto comes with fit the grid, overlap nowhere and keep to every limit', () => {
  for (const simple of [false, true]) {
    const { boxes } = defaultLayout(simple);
    noOverlaps(boxes);
    for (const b of boxes) {
      assert.deepEqual(clampBox(b), b, `${b.id} is within its limits`);
      assert.ok(b.x + b.w <= COLS);
    }
    assert.equal(boxes.some((b) => b.kind === 'autopilot'), !simple, 'autopilot only outside simple mode');
    // The usage dials across the top, and the row under them the full width.
    const top = boxes.find((b) => b.kind === 'usage')!;
    assert.deepEqual([top.x, top.y, top.w], [0, 0, COLS]);
    assert.equal(boxes.filter((b) => b.y === top.h).reduce((n, b) => n + b.w, 0), COLS);
  }
  // Every kind's own size is within its limits.
  for (const [kind, s] of Object.entries(BOX_SPECS)) {
    assert.ok(s.w >= s.minW && s.w <= COLS && s.h >= s.minH && s.h <= s.maxH, kind);
  }
});

test('a box is kept to its kind’s limits and to the 12 columns', () => {
  assert.deepEqual(clampBox(box('t', 10, -3, 1, 99)), box('t', 9, 0, 3, 24));
  assert.deepEqual(clampBox(box('u', 0, 0, 30, 1, 'usage')), box('u', 0, 0, 12, 4, 'usage'));
  assert.deepEqual(clampBox(box('t', 2.4, 3.6, 4.5, 7.2)), box('t', 2, 4, 5, 7));
});

test('boxes float up into any gap above them', () => {
  const out = compact([box('a', 0, 3, 6, 4), box('b', 6, 9, 6, 4), box('c', 0, 20, 12, 2)]);
  assert.deepEqual(at(out, 'a'), [0, 0, 6, 4]);
  assert.deepEqual(at(out, 'b'), [6, 0, 6, 4]);
  assert.deepEqual(at(out, 'c'), [0, 4, 12, 2]);
});

test('moving a box onto others swaps them, and those it lands on go below it', () => {
  const start = [box('a', 0, 0, 12, 6), box('b', 0, 6, 12, 6)];
  // b dragged up over a: they trade places.
  const up = moveBox(start, 'b', 0, 1);
  assert.deepEqual(at(up, 'b'), [0, 0, 12, 6]);
  assert.deepEqual(at(up, 'a'), [0, 6, 12, 6]);
  noOverlaps(up);

  const side = [box('a', 0, 0, 6, 6), box('b', 6, 0, 6, 6), box('c', 0, 6, 12, 6)];
  // c moved to the left half: it lands where a was, a goes below it, b stays put.
  const moved = moveBox(side, 'c', 0, 0);
  noOverlaps(moved);
  assert.equal(moved.find((x) => x.id === 'c')!.y, 0);
  assert.deepEqual(at(moved, 'a'), [0, 6, 6, 6]);
  assert.deepEqual(at(moved, 'b'), [6, 6, 6, 6]);
  // Side by side: moved onto its neighbour, the two trade places.
  const pair = [box('u', 0, 0, 12, 5, 'usage'), box('p', 0, 5, 6, 12, 'projects'), box('t', 6, 5, 6, 12)];
  const swapped = moveBox(pair, 't', 0, 5);
  assert.deepEqual(at(swapped, 't'), [0, 5, 6, 12]);
  assert.deepEqual(at(swapped, 'p'), [6, 5, 6, 12]);
  assert.deepEqual(at(swapped, 'u'), [0, 0, 12, 5]);
  // Moved down onto the box below it: that one goes up above it.
  const down = moveBox(start, 'a', 0, 6);
  assert.deepEqual(at(down, 'b'), [0, 0, 12, 6]);
  assert.deepEqual(at(down, 'a'), [0, 6, 12, 6]);
  // Out of the grid: kept inside it.
  assert.deepEqual(at(moveBox(side, 'a', 11, 0), 'a').slice(0, 1), [6]);
});

test('resizing a box pushes what is below it down and moves it left at the right edge', () => {
  const start = [box('a', 0, 0, 6, 6), box('b', 0, 6, 6, 6), box('c', 6, 0, 6, 6)];
  const taller = resizeBox(start, 'a', 6, 10);
  assert.deepEqual(at(taller, 'a'), [0, 0, 6, 10]);
  assert.deepEqual(at(taller, 'b'), [0, 10, 6, 6]);
  assert.deepEqual(at(taller, 'c'), [6, 0, 6, 6]);
  // c can't grow past column 12: it moves left, and a, in the way, goes below.
  const wide = resizeBox(start, 'c', 9, 6);
  assert.deepEqual(at(wide, 'c'), [3, 0, 9, 6]);
  noOverlaps(wide);
  // Smaller than the kind allows: held at its minimum.
  assert.deepEqual(at(resizeBox(start, 'a', 1, 1), 'a'), [0, 0, 3, 6]);
});

test('a new box goes into the first gap it fits, else the bottom; a box that can be there once is offered once', () => {
  const layout = [box('a', 0, 0, 8, 7, 'today'), box('b', 0, 7, 12, 6, 'projects')];
  const added = addBox(layout, 'heading', 'heading-1');
  assert.deepEqual(at(added, 'heading-1'), [8, 0, 4, 7]);
  noOverlaps(added);
  const full = addBox(defaultLayout(false).boxes, 'numbers', 'numbers');
  assert.deepEqual(at(full, 'numbers'), [0, 17, 12, 3]);

  assert.equal(canAdd(layout, 'today'), false);
  assert.equal(canAdd(layout, 'usage'), true);
  // One box per account or project, but more than one of the kind.
  const acc = addBox(layout, 'account', 'account-1', { provider: 'claude' });
  assert.equal(canAdd(acc, 'account', { provider: 'claude' }), false);
  assert.equal(canAdd(acc, 'account', { provider: 'codex' }), true);
  const many = Array.from({ length: MAX_BOXES }, (_, i) => box(`b${i}`, 0, i * 6, 12, 6, 'board'));
  assert.equal(canAdd(many, 'usage'), false);
  assert.deepEqual(removeBox(added, 'a').map((b) => b.id), ['b', 'heading-1']);
});

test('a layout from outside is checked: kinds, ids, options and how many', () => {
  const good = parseLayout({ boxes: [{ id: 'one', kind: 'today', x: 0, y: 0, w: 6, h: 8 }, { id: 'two', kind: 'today-x', x: 0, y: 0, w: 6, h: 8 }].slice(0, 1) });
  assert.deepEqual(good.boxes, [box('one', 0, 0, 6, 8)]);
  // Overlapping boxes as sent are settled.
  const settled = parseLayout({ boxes: [{ id: 'a', kind: 'today', x: 0, y: 0, w: 6, h: 8 }, { id: 'b', kind: 'projects', x: 2, y: 2, w: 6, h: 8 }] });
  noOverlaps(settled.boxes);
  assert.deepEqual(parseLayout({ boxes: [{ id: 'acc', kind: 'account', x: 0, y: 0, w: 4, h: 5, opts: { provider: 'codex' } }] }).boxes[0].opts, { provider: 'codex' });

  const bad: [unknown, RegExp][] = [
    [null, /JSON object/],
    [{ boxes: 'x' }, /list of boxes/],
    [{ boxes: [{ id: 'A b', kind: 'today', x: 0, y: 0, w: 6, h: 8 }] }, /id/],
    [{ boxes: [{ id: 'a', kind: 'nope', x: 0, y: 0, w: 6, h: 8 }] }, /unknown kind/],
    [{ boxes: [{ id: 'a', kind: 'today', x: '0', y: 0, w: 6, h: 8 }] }, /must be a number/],
    [{ boxes: [{ id: 'a', kind: 'today', x: 0, y: 0, w: 6, h: 8 }, { id: 'a', kind: 'projects', x: 0, y: 0, w: 6, h: 8 }] }, /Two boxes/],
    [{ boxes: [{ id: 'a', kind: 'today', x: 0, y: 0, w: 6, h: 8 }, { id: 'b', kind: 'today', x: 6, y: 0, w: 6, h: 8 }] }, /Only one today/],
    [{ boxes: [{ id: 'a', kind: 'today', x: 0, y: 0, w: 6, h: 8, opts: { provider: 'claude' } }] }, /no option provider/],
    [{ boxes: [{ id: 'a', kind: 'account', x: 0, y: 0, w: 4, h: 5, opts: { provider: 'gpt' } }] }, /provider must be/],
    [{ boxes: [{ id: 'a', kind: 'board', x: 0, y: 0, w: 4, h: 6, opts: { projectId: 1.5 } }] }, /project id/],
    [{ boxes: Array.from({ length: MAX_BOXES + 1 }, (_, i) => ({ id: `b${i}`, kind: 'board', x: 0, y: 0, w: 4, h: 6 })) }, /at most/],
  ];
  for (const [raw, msg] of bad) assert.throws(() => parseLayout(raw), msg);
});

test('settling keeps the pinned box where it is', () => {
  const out = settle([box('a', 0, 0, 12, 6), box('b', 0, 2, 12, 6)], 'b');
  assert.deepEqual(at(out, 'b'), [0, 0, 12, 6]);
  assert.deepEqual(at(out, 'a'), [0, 6, 12, 6]);
});

test('the API keeps the layout in the state, checks it, and resets it', async () => {
  const inst = fixture();
  const state = async () => (await (await call(inst, '/api/state')).json()) as AppState;
  assert.equal((await state()).cockpit, null, 'none until one is saved');

  const layout = { boxes: [{ id: 'usage', kind: 'usage', x: 0, y: 3, w: 12, h: 5 }, { id: 'heading-1', kind: 'heading', x: 0, y: 8, w: 4, h: 7, opts: { provider: 'claude' } }] };
  const res = await call(inst, '/api/cockpit', 'PUT', layout);
  assert.equal(res.status, 200);
  const saved = (await res.json()) as { boxes: CockpitBox[] };
  // Floated up as it is saved.
  assert.deepEqual(saved.boxes.map((b) => [b.id, b.y]), [['usage', 0], ['heading-1', 5]]);
  assert.deepEqual((await state()).cockpit, saved);

  const bad = await call(inst, '/api/cockpit', 'PUT', { boxes: [{ id: 'x', kind: 'nope', x: 0, y: 0, w: 1, h: 1 }] });
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { error: string }).error, /unknown kind/);
  assert.deepEqual((await state()).cockpit, saved, 'a refused layout changes nothing');

  assert.equal((await call(inst, '/api/cockpit', 'DELETE')).status, 200);
  assert.equal((await state()).cockpit, null);
});
