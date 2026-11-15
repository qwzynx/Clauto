// Steering autopilot from the app over HTTP: the queue, skipping and steering, running a card next, and
// editing cards. No CLI runs here: autopilot stays off, and only what it would do is looked at.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoardView, QueueView } from '../../shared/types.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-controls-'));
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

const call = (inst: Inst, path: string, json?: unknown) =>
  inst.app.request(path, { method: json !== undefined ? 'POST' : 'GET', headers: json !== undefined ? { 'content-type': 'application/json' } : {}, body: json !== undefined ? JSON.stringify(json) : undefined }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });

const BOARD = (week: string[], blocked: string[] = []) =>
  `---\n\nkanban-plugin: board\n\n---\n\n## Icebox\n\n\n## Backlog\n\n\n## This week\n\n${week.join('\n')}\n\n\n## Doing\n\n\n## Blocked\n\n${blocked.join('\n')}\n\n\n## Testing\n\n\n## Done\n\n**Complete**\n\n\n%% kanban:settings\n\`\`\`\n{"kanban-plugin":"board"}\n\`\`\`\n%%`;

/** A project with a git repo and a board; `week` are the lines of its This week. */
async function addProject(inst: Inst, name: string, week: string[], blocked: string[] = []) {
  const dir = mkdtempSync(join(root, 'proj-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const board = join(dir, 'Board.md');
  writeFileSync(board, BOARD(week, blocked));
  const res = await call(inst, '/api/projects', { name, dir, kanbanPath: board });
  assert.equal(res.status, 200);
  const p = (await res.json()) as { id: number };
  return { id: p.id, dir, board };
}

function fixture() {
  const inst = createApp({ db: new Db(join(root, `c${++n}.db`)) });
  live.push(inst);
  return inst;
}

const queue = async (inst: Inst) => (await (await call(inst, '/api/queue')).json()) as QueueView;
const meta = (inst: Inst) => JSON.stringify(inst.db.sql.prepare('SELECT key, value FROM meta ORDER BY key').all());
const ref = (title: string, index = 0, lane = 'This week') => ({ lane, index, title });

test('GET /api/queue lists the cards of each enabled project, planned for the first few, and leaves out a disabled project', async () => {
  const inst = fixture();
  const a = await addProject(inst, 'Alpha', ['- [ ] one', '- [ ] two', '- [ ] three', '- [ ] four', '- [x] done already']);
  const b = await addProject(inst, 'Beta', ['- [ ] beta one']);
  const off = await addProject(inst, 'Off', ['- [ ] hidden']);
  inst.db.updateProject(off.id, { ...inst.db.getProject(off.id)!, enabled: false });
  const q = await queue(inst);
  assert.deepEqual(q.projects.map((p) => p.projectId), [a.id, b.id]);
  assert.equal(q.next, null);
  const alpha = q.projects[0];
  assert.equal(alpha.total, 4);
  assert.equal(alpha.problem, null);
  assert.deepEqual(alpha.items.map((i) => i.title), ['one', 'two', 'three', 'four']);
  for (const item of alpha.items.slice(0, 3)) {
    assert.ok(item.provider && item.pick && item.why, item.title);
    assert.equal(item.running, false);
  }
  assert.deepEqual([alpha.items[3].provider, alpha.items[3].pick, alpha.items[3].why, alpha.items[3].est, alpha.items[3].wait], [null, null, null, null, null]);
  assert.equal(alpha.items[0].index, 0);
});

test('a project whose board is missing, or that reached its daily card limit, says why it is passed over', async () => {
  const inst = fixture();
  const gone = await addProject(inst, 'Gone', ['- [ ] x']);
  const capped = await addProject(inst, 'Capped', ['- [ ] y']);
  inst.db.updateProject(gone.id, { ...inst.db.getProject(gone.id)!, kanbanPath: join(gone.dir, 'Nope.md') });
  inst.db.updateProject(capped.id, { ...inst.db.getProject(capped.id)!, dailyCardLimit: 1 });
  inst.db.sql
    .prepare("INSERT INTO tasks (project_id, card_id, title, round, state, created_at, updated_at, workflow) VALUES (?, 'c1', 't', 1, 'done', ?, ?, 'claude')")
    .run(capped.id, Date.now(), Date.now());
  const q = await queue(inst);
  assert.match(q.projects.find((p) => p.projectId === gone.id)!.problem ?? '', /board/);
  const c = q.projects.find((p) => p.projectId === capped.id)!;
  assert.match(c.problem ?? '', /limit of 1 card/);
  assert.equal(c.total, 1);
});

test('looking at the queue or a gate changes nothing: no notice, no meta; gate() itself does', async () => {
  const inst = fixture();
  await addProject(inst, 'Alpha', ['- [ ] one']);
  const ap = inst.autopilot;
  // A weekly cap that was hit and has since lifted: gate() clears the flag, which is a write.
  const put = await inst.app.request('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resumeOnWeeklyReset: true }) }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
  assert.equal(put.status, 200);
  inst.usage.setWeeklyCapHit(true);
  const sent: unknown[] = [];
  const real = inst.notifier.send.bind(inst.notifier);
  inst.notifier.send = ((...a: unknown[]) => void sent.push(a)) as typeof inst.notifier.send;
  const before = meta(inst);
  const peeked = ap.peekGate(0, 'claude');
  await queue(inst);
  assert.equal(meta(inst), before);
  assert.deepEqual(sent, []);
  assert.equal(inst.usage.state().weeklyCapHit, true);
  // The same state through gate() acts on it (and answers the same).
  const gated = ap.gate(0, 'claude');
  assert.equal(gated?.kind, peeked?.kind);
  assert.notEqual(meta(inst), before, 'gate() has effects, peekGate() none');
  inst.notifier.send = real;
});

test('run next puts the card on top and its project first; the request is reported until it is taken or leaves This week', async () => {
  const inst = fixture();
  const a = await addProject(inst, 'Alpha', ['- [ ] a1']);
  const b = await addProject(inst, 'Beta', ['- [ ] b1', '- [ ] b2', '- [ ] b3']);
  const res = await call(inst, `/api/projects/${b.id}/board/cards/run-next`, { card: ref('b3', 2) });
  assert.equal(res.status, 200);
  const view = (await res.json()) as BoardView;
  assert.deepEqual(view.lanes.find((l) => l.name === 'This week')!.cards.map((c) => c.title), ['b3', 'b1', 'b2']);
  const q = await queue(inst);
  assert.equal(q.projects[0].projectId, a.id, 'the project order itself stays');
  const id = view.lanes.find((l) => l.name === 'This week')!.cards[0].id;
  assert.ok(id);
  assert.deepEqual(q.next, { projectId: b.id, cardId: id });
  assert.deepEqual(inst.db.getMeta('autopilotNext', null), { projectId: b.id, cardId: id });
  // Already on top: still fine. A card from another lane works too.
  assert.equal((await call(inst, `/api/projects/${b.id}/board/cards/run-next`, { card: ref('b3') })).status, 200);
  // A stale reference is a conflict.
  assert.equal((await call(inst, `/api/projects/${b.id}/board/cards/run-next`, { card: ref('nothing', 0) })).status, 409);
});

test('run next from Blocked moves the card to This week', async () => {
  const inst = fixture();
  const p = await addProject(inst, 'Alpha', ['- [ ] first'], ['- [ ] stuck']);
  const res = await call(inst, `/api/projects/${p.id}/board/cards/run-next`, { card: ref('stuck', 0, 'Blocked') });
  assert.equal(res.status, 200);
  const view = (await res.json()) as BoardView;
  assert.deepEqual(view.lanes.find((l) => l.name === 'This week')!.cards.map((c) => c.title), ['stuck', 'first']);
  assert.equal(view.lanes.find((l) => l.name === 'Blocked')!.cards.length, 0);
});

test('edit and answer routes answer with the board view; a stale card is 409, a bad title 400', async () => {
  const inst = fixture();
  const p = await addProject(inst, 'Alpha', ['- [ ] first', '- [ ] second'], ['- [ ] stuck %%clauto:bbbbbb%%\n\t%% ↳ Needs input: which? %%']);
  const edit = (card: unknown, title: unknown, body: unknown) => call(inst, `/api/projects/${p.id}/board/cards/edit`, { card, title, body });
  let res = await edit(ref('second', 1), 'second, renamed', 'some details');
  assert.equal(res.status, 200);
  let view = (await res.json()) as BoardView;
  assert.deepEqual(view.lanes.find((l) => l.name === 'This week')!.cards.map((c) => [c.title, c.body]), [['first', ''], ['second, renamed', 'some details']]);
  assert.match(readFileSync(p.board, 'utf8'), /- \[ \] second, renamed %%clauto:[a-z0-9]+%%|- \[ \] second, renamed\n\tsome details/);
  assert.equal((await edit(ref('second', 1), 'x', '')).status, 409);
  assert.equal((await edit(ref('first', 0), '', '')).status, 400);
  assert.equal((await edit(ref('first', 0), 'a %% b', '')).status, 400);

  res = await call(inst, `/api/projects/${p.id}/board/cards/answer`, { card: ref('stuck', 0, 'Blocked'), answer: 'the second flow' });
  assert.equal(res.status, 200);
  view = (await res.json()) as BoardView;
  const top = view.lanes.find((l) => l.name === 'This week')!.cards[0];
  assert.equal(top.title, 'stuck');
  assert.equal(top.body, '↳ Needs input: which?\nthe second flow');
  assert.equal((await call(inst, `/api/projects/${p.id}/board/cards/answer`, { card: ref('first', 1), answer: '  ' })).status, 400);
  assert.equal((await call(inst, `/api/projects/${p.id}/board/cards/answer`, { card: ref('stuck', 0, 'Blocked'), answer: 'again' })).status, 409);
  assert.equal((await call(inst, '/api/projects/9999/board/cards/edit', { card: ref('x'), title: 'y', body: '' })).status, 404);
});

test('skip and steer with nothing running are refused; a steer note must be 1 to 4000 characters', async () => {
  const inst = fixture();
  let res = await call(inst, '/api/autopilot/skip', {});
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'No card is running or waiting to continue.' });
  assert.equal((await call(inst, '/api/autopilot/steer', { note: 'use tabs' })).status, 409);
  for (const path of ['accept', 'skip-check', 'steer/cancel']) assert.equal((await call(inst, `/api/autopilot/${path}`, {})).status, 409, path);
  assert.equal((await call(inst, '/api/autopilot/pick', { model: 'opus', effort: 'high' })).status, 409);
  assert.equal((await call(inst, '/api/autopilot/stop-task', { taskId: 12 })).status, 409);
  assert.equal((await call(inst, '/api/autopilot/steer', { note: '   ' })).status, 400);
  assert.equal((await call(inst, '/api/autopilot/steer', { note: 'x'.repeat(4001) })).status, 400);
  assert.equal((await call(inst, '/api/autopilot/steer', {})).status, 400);
});
