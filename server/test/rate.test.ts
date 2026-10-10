import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WINDOW_HOURS, windowRateLeft } from '../../shared/rate.ts';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;
const at = (usedPct: number | null, resetsAt: number | null) => ({ window: { usedPct, resetsAt } });

test('the rate left is what remains of the window budget over the hours to its reset', () => {
  const r = windowRateLeft(at(20, NOW + 2 * HOUR), 60, NOW)!;
  assert.equal(r.leftPct, 40);
  assert.equal(r.hoursLeft, 2);
  assert.equal(r.perHour, 20);
  assert.equal(r.fresh, false);
});

test('a budget already used up leaves nothing an hour', () => {
  const r = windowRateLeft(at(75, NOW + HOUR), 60, NOW)!;
  assert.equal(r.leftPct, 0);
  assert.equal(r.perHour, 0);
});

test('with no window running the whole budget spreads over a whole window', () => {
  for (const resetsAt of [null, NOW - 1000]) {
    const r = windowRateLeft(at(0, resetsAt), 60, NOW)!;
    assert.equal(r.fresh, true);
    assert.equal(r.hoursLeft, WINDOW_HOURS);
    assert.equal(r.perHour, 12);
  }
});

test('right before a reset the time left counts as five minutes, so the rate stays finite', () => {
  const r = windowRateLeft(at(50, NOW + 1000), 60, NOW)!;
  assert.equal(r.hoursLeft, 5 / 60);
  assert.ok(Math.abs(r.perHour - 120) < 1e-9);
});

test('no reading, no rate', () => {
  assert.equal(windowRateLeft(at(null, NOW + HOUR), 60, NOW), null);
});
