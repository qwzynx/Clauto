import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { UsageTracker, WINDOW_MS } from '../src/usage/limits.ts';
import { WindowKicker, cheapest } from '../src/usage/kickoff.ts';
import type { ExecuteParams } from '../src/runner.ts';
import type { RateInfo } from '../src/claude/types.ts';
import type { Settings } from '../../shared/types.ts';

process.env.CLAUTO_DATA_DIR ??= mkdtempSync(join(tmpdir(), 'clauto-kick-'));

const rate = (w: number, resets: number | null, week = 10): RateInfo => ({ status: 'allowed', windowPct: w, windowResetsAt: resets, weekPct: week, weekResetsAt: 10 * WINDOW_MS });

function setup(over: Partial<Settings> = {}, ok = true) {
  const db = new Db(join(mkdtempSync(join(tmpdir(), 'clauto-db-')), 'c.db'));
  let now = 1_000_000;
  const usage = new UsageTracker(db, () => now);
  const sent: ExecuteParams[] = [];
  const runner = {
    usageFor: () => usage,
    run: async (p: ExecuteParams) => {
      sent.push(p);
      // A real message starts the window: Claude reports its new reset with the reply.
      if (ok) usage.recordRun(0.001, rate(1, now + WINDOW_MS));
      return { runId: sent.length, result: { ok, error: ok ? null : 'offline' }, actual: { window: null, week: null } } as any;
    },
  };
  const settings = () => ({ ...DEFAULT_SETTINGS, ...over });
  const models = async () => ({
    models: [{ id: 'default', label: 'Default' }, { id: 'gemini-4-argon', label: 'Argon' }, { id: 'gemini-3.8-flash', label: 'Flash' }, { id: 'claude-sonnet-5-5', label: 'Sonnet' }],
    error: null,
  });
  const k = new WindowKicker(db, runner, settings, () => now, models);
  /** A run of the user's own (a prompt, a card) that started at `at`. */
  const ran = (provider: string, at: number, status = 'done') =>
    db.sql.prepare("INSERT INTO runs (kind, model, effort, preset, prompt, appended, status, started_at, provider) VALUES ('prompt', 'sonnet', 'low', 'low', 'hi', '', ?, ?, ?)").run(status, at, provider);
  return { k, usage, sent, ran, setNow: (t: number) => (now = t), now: () => now };
}

test('a window that has reset gets the cheapest message, once', async () => {
  const t = setup();
  t.usage.applyRate(rate(40, t.now() + 60_000));
  assert.equal(await t.k.check('claude'), false); // still running
  t.setNow(t.now() + 61_000);
  assert.equal(await t.k.check('claude'), true);
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].kind, 'probe');
  assert.equal(t.sent[0].choice.model, 'haiku');
  assert.equal(t.sent[0].choice.effort, 'low');
  // The reply started a new window: nothing more to send.
  assert.equal(await t.k.check('claude'), false);
  assert.equal(t.sent.length, 1);
});

test('a window that never started (no reset reported) is started', async () => {
  const t = setup();
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), true);
});

test('a reset reported for an unused window counts once the known window has ended', async () => {
  const t = setup({ providers: ['codex'], defaultProvider: 'codex' });
  t.usage.applyRate(rate(30, t.now() + 60_000));
  assert.equal(await t.k.check('codex'), false);
  t.setNow(t.now() + 61_000);
  // The provider already shows the next window's reset, with nothing used in it.
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS));
  assert.equal(await t.k.check('codex'), true);
  assert.equal(t.sent[0].choice.provider, 'codex');
  assert.equal(t.sent[0].choice.effort, 'low');
});

test('a window shown as 0% with 4:59 left has not started, even with nothing seen before', async () => {
  const t = setup({ providers: ['codex'], defaultProvider: 'codex' });
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS - 60_000));
  assert.equal(await t.k.check('codex'), true);
});

test('a window that is really counting down is left alone, even at 0%', async () => {
  const t = setup();
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS - 10 * 60_000)); // 4:50 left
  assert.equal(await t.k.check('claude'), false);
  assert.equal(t.sent.length, 0);
});

test('a window that still shows 4:59 after the message is tried again after the wait, not every minute', async () => {
  const t = setup({ providers: ['codex'], defaultProvider: 'codex' });
  // A provider that keeps showing a full, unused window: its reset slides along with the clock.
  const slide = () => t.usage.applyRate(rate(0, t.now() + WINDOW_MS));
  slide();
  assert.equal(await t.k.check('codex'), true);
  for (let m = 1; m < 15; m++) {
    t.setNow(t.now() + 60_000);
    slide();
    assert.equal(await t.k.check('codex'), false);
  }
  t.setNow(t.now() + 60_000);
  slide();
  assert.equal(await t.k.check('codex'), true);
  assert.equal(t.sent.length, 2);
});

test('a window the message started, read at 0% for a while, is not sent another', async () => {
  const t = setup();
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), true);
  const reset = t.now() + WINDOW_MS;
  for (let m = 1; m <= 30; m++) {
    t.setNow(t.now() + 60_000);
    t.usage.applyRate(rate(0, reset));
    assert.equal(await t.k.check('claude'), false);
  }
  assert.equal(t.sent.length, 1);
});

test('a window something else just started, still reading 4:59, gets no message', async () => {
  const t = setup();
  t.ran('claude', t.now() - 2 * 60_000); // your own prompt, two minutes ago
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS - 60_000));
  assert.equal(await t.k.check('claude'), false);
  // A run that failed may never have reached the provider, and one on another provider says nothing about this one.
  const u = setup();
  u.ran('claude', u.now() - 60_000, 'error');
  u.ran('codex', u.now() - 60_000);
  u.usage.applyRate(rate(0, u.now() + WINDOW_MS - 60_000));
  assert.equal(await u.k.check('claude'), true);
});

test('off, on API billing, with the week used up or no data: nothing is sent', async () => {
  for (const [over, r] of [
    [{ startNextWindow: false }, rate(0, null)],
    [{ billing: 'api' }, rate(0, null)],
    [{}, rate(0, null, 100)],
    [{}, null],
  ] as const) {
    const t = setup(over as Partial<Settings>);
    if (r) t.usage.applyRate(r);
    assert.equal(await t.k.check('claude'), false);
    assert.equal(t.sent.length, 0);
  }
});

test('a ping that fails waits before trying again', async () => {
  const t = setup({}, false);
  t.usage.applyRate(rate(0, null));
  assert.equal(await t.k.check('claude'), true);
  assert.equal(await t.k.check('claude'), false);
  t.setNow(t.now() + 16 * 60_000);
  assert.equal(await t.k.check('claude'), true);
  assert.equal(t.sent.length, 2);
});

test('Antigravity is sent its Flash model, which has the 5-hour window, not the default', async () => {
  const t = setup({ providers: ['antigravity'], defaultProvider: 'antigravity' });
  t.usage.applyRate(rate(0, t.now() + WINDOW_MS));
  assert.equal(await t.k.check('antigravity'), true);
  assert.deepEqual([t.sent[0].choice.model, t.sent[0].choice.effort], ['gemini-3.8-flash', 'low']);
  const list = [{ id: 'default', label: 'Default' }, { id: 'gemini-4-argon', label: 'Argon' }];
  assert.equal(cheapest(DEFAULT_SETTINGS, 'antigravity', list).model, 'default'); // no Flash listed: the ladder's bottom rung
});

test('cheapest picks the bottom rung of the other ladders', () => {
  const s = { ...DEFAULT_SETTINGS, codexLadder: [{ model: 'gpt-mini', effort: 'medium' as const }] };
  assert.deepEqual([cheapest(s, 'codex').model, cheapest(s, 'codex').effort], ['gpt-mini', 'low']);
});
