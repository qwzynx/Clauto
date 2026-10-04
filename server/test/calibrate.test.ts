import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { Calibrator } from '../src/usage/calibrate.ts';
import { UsageTracker } from '../src/usage/limits.ts';
import { Estimator } from '../src/usage/estimator.ts';
import { Autopilot } from '../src/autopilot/loop.ts';
import type { Ctx } from '../src/autopilot/task.ts';
import { PRESET_DIAL } from '../src/usage/presets.ts';
import type { Project, Settings } from '../../shared/types.ts';

const DAY = 86_400_000;
const ladder = DEFAULT_SETTINGS.ladder;

function setup(settings: () => Settings = () => DEFAULT_SETTINGS) {
  const db = new Db(join(mkdtempSync(join(tmpdir(), 'clauto-cal-')), 'c.db'));
  let now = 1_800_000_000_000;
  const cal = new Calibrator(db, settings, () => now);
  let n = 0;
  /** A finished task of a size: clean, retried, blocked or skipped, as `kind` says. */
  const task = (kind: 'F' | 'f' | 'c' | '.' | '-', extra: { size?: number | null; pick_src?: string | null; stop?: string; project?: number; card?: string; round?: number; state?: string; cost?: number } = {}) => {
    n++;
    const state = extra.state ?? (kind === 'F' || kind === '-' ? 'blocked' : 'testing');
    const res = db.sql
      .prepare(
        `INSERT INTO tasks (project_id, card_id, title, round, state, created_at, updated_at, size, pick_src, stop, run_errors, test_fails, attempts, estimate, model, effort)
         VALUES (?, ?, 't', ?, ?, 1, 1, ?, ?, ?, 0, ?, ?, ?, 'opus', 'medium')`,
      )
      .run(
        extra.project ?? 1,
        extra.card ?? `c${n}`,
        extra.round ?? 1,
        state,
        extra.size === undefined ? 0.4 : extra.size,
        extra.pick_src === undefined ? 'auto' : extra.pick_src,
        extra.stop ?? 'auto',
        kind === 'F' ? 2 : kind === 'f' ? 1 : 0,
        kind === 'F' ? 2 : kind === 'f' ? 1 : 0,
        JSON.stringify({ units: { lo: 1, mid: 1, hi: 3 } }),
      );
    const id = Number(res.lastInsertRowid);
    if (extra.cost !== undefined || kind === 'c') {
      db.sql
        .prepare("INSERT INTO runs (kind, project_id, task_id, provider, model, effort, preset, prompt, status, started_at, cost_units) VALUES ('task', ?, ?, 'claude', 'opus', 'medium', 'balanced', 'x', 'done', 1, ?)")
        .run(extra.project ?? 1, id, extra.cost ?? 0.5);
    }
    return id;
  };
  const settle = (kind: Parameters<typeof task>[0], extra: Parameters<typeof task>[1] = {}) => {
    const id = task(kind, extra);
    cal.settle(id);
    return id;
  };
  const outcome = (id: number) => (db.sql.prepare('SELECT outcome FROM tasks WHERE id = ?').get(id) as { outcome: string | null }).outcome;
  return { db, cal, task, settle, outcome, tick: (ms: number) => (now += ms), set: (t: number) => (now = t) };
}

test('fewer than 3 samples teach nothing; failures move a size up, clean cards down, within bounds', () => {
  const s = setup();
  assert.deepEqual(s.cal.offset(1, 0.4, ladder), { k: 0, why: '' });
  s.settle('F');
  s.settle('F');
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 0, 'two blocked cards are not enough');
  s.settle('F');
  const three = s.cal.offset(1, 0.4, ladder);
  assert.equal(three.k, 1, 'three blocked cards: +1');
  assert.match(three.why, /3 of last 3 mid cards needed a fix/);
  s.settle('F');
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 2, 'four: +2');
  for (let i = 0; i < 6; i++) s.settle('F');
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 2, 'never more than 2 rungs');
  // Sizes are learned apart, and so are projects.
  assert.equal(s.cal.offset(1, 0.1, ladder).k, 0);
  assert.equal(s.cal.offset(1, 0.9, ladder).k, 0);
  assert.equal(s.cal.offset(2, 0.4, ladder).k, 0);
  const meta = s.db.getMeta<any>('sizing:1', null);
  assert.ok(meta.bands.mid.off <= 2.5 && meta.bands.mid.recent.length <= 8);
  assert.equal(Object.keys(meta.bands).join(), 'mid');

  // Cheap clean cards pull a size down: five of them are -1.
  const c = setup();
  for (let i = 0; i < 5; i++) c.settle('c');
  const down = c.cal.offset(1, 0.4, ladder);
  assert.equal(down.k, -1);
  assert.match(down.why, /5 of last 5 mid cards ran clean/);
  for (let i = 0; i < 30; i++) c.settle('c');
  assert.equal(c.cal.offset(1, 0.4, ladder).k, -2);
  // A clean card that wasn't cheap pulls less than one that was.
  const d = setup();
  for (let i = 0; i < 5; i++) d.settle('.');
  assert.equal(d.cal.offset(1, 0.4, ladder).k, 0);
  // One that needed a retry pushes up a little.
  const e = setup();
  for (let i = 0; i < 12; i++) e.settle('f');
  assert.equal(e.cal.offset(1, 0.4, ladder).k, 2);
});

test('what was learned fades with a half-life of 21 days', () => {
  const s = setup();
  for (let i = 0; i < 8; i++) s.settle('F');
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 2);
  s.tick(10 * DAY);
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 1, 'about 1.8 rungs left');
  s.tick(11 * DAY);
  // After 21 days the offset is half (2.5 became 1.25) and so is the count.
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 1);
  assert.ok(Math.abs(s.db.getMeta<any>('sizing:1', null).bands.mid.off - 2.5) < 1e-9, 'the stored state is only rewritten when something is learned');
  s.tick(21 * DAY);
  // After 42 days 8 samples are 2, which is too few to act on.
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 0);
  // Marks added later still count in full, on top of what is left.
  for (let i = 0; i < 3; i++) s.settle('F');
  const mid = s.db.getMeta<any>('sizing:1', null).bands.mid;
  assert.ok(Math.abs(mid.off - (2.5 / 4 + 1.5)) < 1e-9, `${mid.off}`);
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 2);
});

test('a changed ladder starts over; tags, pins and unsized tasks are never learned from', () => {
  const s = setup();
  for (let i = 0; i < 4; i++) s.settle('F');
  assert.equal(s.cal.offset(1, 0.4, ladder).k, 2);
  const other = ladder.slice(1);
  assert.equal(s.cal.offset(1, 0.4, other).k, 0, 'the rungs mean something else now');
  // A task settled under the new ladder replaces what was there.
  const changed = setup(() => ({ ...DEFAULT_SETTINGS, ladder: other }));
  for (let i = 0; i < 4; i++) changed.settle('F');
  assert.equal(changed.cal.offset(1, 0.4, other).k, 2);
  changed.db.setMeta('sizing:1', { ...changed.db.getMeta<any>('sizing:1', null), lh: 'old' });
  changed.settle('F');
  assert.equal(changed.cal.offset(1, 0.4, other).k, 0, 'one mark under the new ladder is not enough');

  const t = setup();
  const ids = [t.settle('F', { pick_src: 'tag' }), t.settle('F', { pick_src: 'pin' }), t.settle('F', { size: null }), t.settle('F', { pick_src: null })];
  for (let i = 0; i < 4; i++) t.settle('F', { pick_src: 'tag' });
  assert.ok(ids.every((id) => t.outcome(id) === '-'));
  assert.equal(t.cal.offset(1, 0.4, ladder).k, 0);
  assert.equal(t.db.getMeta('sizing:1', null), null);
  // The dial's picks count, on any dial setting.
  const dial = setup();
  for (let i = 0; i < 3; i++) dial.settle('F', { pick_src: 'dial' });
  assert.equal(dial.cal.offset(1, 0.4, ladder).k, 1);
});

test('a failure at a setting that spends less, or a success at one that spends more, counts for half', () => {
  const fast = setup();
  for (let i = 0; i < 3; i++) fast.settle('F', { stop: 'fast' });
  assert.equal(fast.cal.offset(1, 0.4, ladder).k, 0, '3 × 0.25');
  for (let i = 0; i < 3; i++) fast.settle('F', { stop: 'fastest' });
  assert.equal(fast.cal.offset(1, 0.4, ladder).k, 1, '6 × 0.25 is 1.5');
  // A failure at a setting that spends more counts in full.
  const thorough = setup();
  for (let i = 0; i < 3; i++) thorough.settle('F', { stop: 'thorough' });
  assert.equal(thorough.cal.offset(1, 0.4, ladder).k, 1);
  // A success under Thorough or Max says little: ten of them are -1 instead of -2.
  const a = setup();
  const b = setup();
  for (let i = 0; i < 10; i++) {
    a.settle('c', { stop: 'auto' });
    b.settle('c', { stop: 'thorough' });
  }
  assert.equal(a.cal.offset(1, 0.4, ladder).k, -2);
  assert.equal(b.cal.offset(1, 0.4, ladder).k, -1);
  // And a success under Fast counts in full.
  const f = setup();
  for (let i = 0; i < 5; i++) f.settle('c', { stop: 'fast' });
  assert.equal(f.cal.offset(1, 0.4, ladder).k, -1);
});

test('a task is marked once; a card sent back flips its mark to rework, once', () => {
  const s = setup();
  const id = s.settle('.', { card: 'card1' });
  assert.equal(s.outcome(id), '.');
  s.cal.settle(id);
  s.cal.settle(id);
  assert.equal(s.db.getMeta<any>('sizing:1', null).bands.mid.n, 1, 'counted once');
  const before = s.db.getMeta<any>('sizing:1', null).bands.mid.off;
  assert.ok(Math.abs(before + 0.08) < 1e-9);
  s.cal.rework(1, 'card1');
  assert.equal(s.outcome(id), 'R');
  const after = s.db.getMeta<any>('sizing:1', null).bands.mid;
  assert.ok(Math.abs(after.off - 0.75) < 1e-9, `the clean mark is undone and rework added: ${after.off}`);
  assert.equal(after.n, 1);
  assert.deepEqual(after.recent, [{ id, m: 'R' }]);
  s.cal.rework(1, 'card1');
  assert.ok(Math.abs(s.db.getMeta<any>('sizing:1', null).bands.mid.off - 0.75) < 1e-9, 'flips once');
  // Only a finished task can be sent back: a blocked one already counts as it is, and a tag's is nobody's lesson.
  const blocked = s.settle('F', { card: 'card2' });
  s.cal.rework(1, 'card2');
  assert.equal(s.outcome(blocked), 'F');
  const tagged = s.settle('.', { card: 'card3', pick_src: 'tag' });
  s.cal.rework(1, 'card3');
  assert.equal(s.outcome(tagged), '-');
  s.cal.rework(1, 'no such card');
  // A task that retried and was then sent back: the retry mark gives way too.
  const retried = s.settle('f', { card: 'card4' });
  const was = s.db.getMeta<any>('sizing:1', null).bands.mid.off;
  s.cal.rework(1, 'card4');
  assert.equal(s.outcome(retried), 'R');
  assert.ok(Math.abs(s.db.getMeta<any>('sizing:1', null).bands.mid.off - (was - 0.25 + 0.75)) < 1e-9);
});

test('catching up at boot marks tasks that ended unmarked, and leaves running ones alone', () => {
  const s = setup();
  const ended = [s.task('.'), s.task('F'), s.task('c')];
  const running = s.task('.', { state: 'running' });
  s.cal.catchUp();
  assert.deepEqual(ended.map(s.outcome), ['.', 'F', 'c']);
  assert.equal(s.outcome(running), null);
  s.cal.catchUp();
  assert.equal(s.db.getMeta<any>('sizing:1', null).bands.mid.n, 3);
});

test('with learning turned off, nothing is moved', () => {
  const s = setup(() => ({ ...DEFAULT_SETTINGS, calibrate: false }));
  for (let i = 0; i < 6; i++) s.settle('F');
  assert.deepEqual(s.cal.offset(1, 0.4, ladder), { k: 0, why: '' });
});

test('a card whose last round failed or was sent back starts a rung above what that round ran on', () => {
  const s = setup();
  const usage = new UsageTracker(s.db);
  const ctx = { db: s.db, settings: () => DEFAULT_SETTINGS, usage, estimator: new Estimator(s.db, usage), calibrator: s.cal, runner: { usageFor: () => usage } } as unknown as Ctx;
  const ap = new Autopilot(ctx);
  const project = { id: 1, dial: PRESET_DIAL.balanced } as Project;
  const card = { id: 'card9', title: 'Fix the login bug', body: '', checked: false };
  assert.equal(`${ap.plan(project, '', card, 'claude').choice.model}/${ap.plan(project, '', card, 'claude').choice.effort}`, 'opus/medium');
  // The first round ran on opus/medium and was blocked.
  s.settle('F', { card: 'card9' });
  const again = ap.plan(project, '', card, 'claude');
  assert.equal(`${again.choice.model}/${again.choice.effort}`, 'opus/high');
  assert.match(again.route.why, /↑ above last round \(it was blocked\)/);
  // Sent back instead: the same.
  const back = setup();
  const usage2 = new UsageTracker(back.db);
  const ap2 = new Autopilot({ ...ctx, db: back.db, calibrator: back.cal, usage: usage2, estimator: new Estimator(back.db, usage2), runner: { usageFor: () => usage2 } } as unknown as Ctx);
  back.settle('.', { card: 'card9' });
  back.cal.rework(1, 'card9');
  assert.equal(ap2.plan(project, '', card, 'claude').choice.effort, 'high');
  assert.match(ap2.plan(project, '', card, 'claude').route.why, /it was sent back/);
  // A tag or a pin is never lifted by it, and neither is a card with the escalation turned off.
  assert.equal(ap.plan(project, '', { ...card, title: 'Fix the login bug #opus medium' }, 'claude').choice.effort, 'medium');
  assert.equal(ap.plan({ ...project, model: 'opus', effort: 'medium' }, '', card, 'claude').choice.effort, 'medium');
  const off = new Autopilot({ ...ctx, settings: () => ({ ...DEFAULT_SETTINGS, escalate: false }) } as unknown as Ctx);
  assert.equal(off.plan(project, '', card, 'claude').choice.effort, 'medium');
});
