import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from '../src/db.ts';
import { AUTOPILOT_EFFORTS, EFFORTS, type AutopilotEffort, type Effort, type Rung } from '../../shared/types.ts';
import { escalationCap, lean, rangeOf, relCost, stepUp } from '../src/usage/lean.ts';
import { modelScale, rangeBounds } from '../../shared/scale.ts';
import { route, type RouteIn } from '../src/usage/route.ts';
import { CODEX_EFFORTS, providerSettings } from '../src/providers.ts';
import { rungIndex } from '../src/usage/presets.ts';

const ladder = DEFAULT_SETTINGS.ladder;
const rung = (model: string, effort: Effort): Rung => ({ model, effort });
const show = (r: Rung) => `${r.model}/${r.effort}`;

test('stepUp: the next option up within the cap, effort only for a pin or a tag without one', () => {
  // On the ladder: opus medium → opus high, as far as the cap allows.
  assert.equal(show(stepUp(ladder, rung('opus', 'medium'), 12, false)), 'opus/high');
  assert.equal(show(stepUp(ladder, rung('opus', 'medium'), 7, false)), 'opus/medium', 'the next rung costs more than the cap');
  assert.equal(show(stepUp(ladder, rung('opus', 'max'), 1000, false)), 'opus/max', 'nothing is above the top');
  // The card's own model at every effort counts, not only the ladder's rungs: sonnet high → sonnet xhigh before opus.
  assert.equal(show(stepUp(ladder, rung('sonnet', 'high'), 100, false)), 'sonnet/xhigh');
  assert.equal(show(stepUp(ladder, rung('sonnet', 'xhigh'), 100, false)), 'sonnet/max');
  assert.equal(show(stepUp(ladder, rung('sonnet', 'max'), 100, false)), 'opus/medium');
  // A pin or a tag without an effort only ever gets more effort.
  assert.equal(show(stepUp(ladder, rung('sonnet', 'xhigh'), 100, true)), 'sonnet/max');
  assert.equal(show(stepUp(ladder, rung('fable', 'low'), 100, true)), 'fable/medium');
  assert.equal(show(stepUp(ladder, rung('sonnet', 'max'), 100, true)), 'sonnet/max');
  // Haiku has no effort to raise: it moves on to the next rung that costs more, unless the model must stay.
  assert.equal(show(stepUp(ladder, rung('haiku', 'low'), 100, false)), 'sonnet/medium');
  assert.equal(show(stepUp(ladder, rung('haiku', 'low'), 100, true)), 'haiku/low');
  // Codex has no "max".
  assert.equal(show(stepUp(providerSettings(DEFAULT_SETTINGS, 'codex').ladder, rung('default', 'xhigh'), 100, false, CODEX_EFFORTS)), 'default/xhigh');
  assert.equal(show(stepUp(providerSettings(DEFAULT_SETTINGS, 'codex').ladder, rung('default', 'high'), 100, false, CODEX_EFFORTS)), 'default/xhigh');
  // Each escalation costs more than the last, never more than the cap.
  let cur = rung('sonnet', 'low');
  const cap = escalationCap(rung('sonnet', 'low'), 'thorough');
  for (let i = 0; i < 6; i++) {
    const next = stepUp(ladder, cur, cap, false);
    assert.ok(relCost(next) >= relCost(cur) && relCost(next) <= cap);
    cur = next;
  }
});

test('lean with pace: one effort step either way, inside what the settings span', () => {
  for (const base of ladder) {
    // Auto leaning up is Thorough, and Thorough leaning down is Auto.
    assert.deepEqual(lean(ladder, base, 'auto', false, 1), lean(ladder, base, 'thorough', false), show(base));
    assert.deepEqual(lean(ladder, base, 'thorough', false, -1), base, show(base));
    // Fastest can't go lower, Max can't go higher.
    assert.deepEqual(lean(ladder, base, 'fastest', false, -1), lean(ladder, base, 'fastest', false));
    assert.deepEqual(lean(ladder, base, 'max', false, 1), lean(ladder, base, 'max', false));
    // Leaning down on Auto never costs more than Auto, leaning up never less.
    assert.ok(relCost(lean(ladder, base, 'auto', false, -1)) <= relCost(base));
    assert.ok(relCost(lean(ladder, base, 'auto', false, 1)) >= relCost(base));
    // No pace is no change.
    for (const e of AUTOPILOT_EFFORTS) assert.deepEqual(lean(ladder, base, e, false, 0), lean(ladder, base, e, false));
  }
  // A pinned model only changes effort.
  assert.equal(lean(ladder, rung('opus', 'high'), 'auto', true, -1).model, 'opus');
  assert.ok(relCost(lean(ladder, rung('opus', 'high'), 'auto', true, -1)) < relCost(rung('opus', 'high')));
});

const base = (extra: Partial<RouteIn> = {}): RouteIn => ({
  provider: 'claude', ladder, economyNote: 'economy', dial: 0.5, pin: {}, tag: null, cx: 0.25, sizeWhy: 'task', stop: 'auto', ...extra,
});

test('route: the size picks a rung, what was learned moves it, tags and pins stay as written', () => {
  // cx .25 on Auto is the fourth rung of nine: Auto starts above Haiku and a small card stays low.
  assert.equal(show(route(base()).choice), 'sonnet/medium');
  assert.equal(route(base()).src, 'auto');
  // What recent cards of this size taught moves it by whole rungs, within the ladder.
  assert.equal(show(route(base({ offset: { k: 1, why: 'x' } })).choice), 'sonnet/high');
  assert.equal(show(route(base({ offset: { k: -2, why: 'x' } })).choice), 'haiku/medium');
  assert.equal(show(route(base({ cx: 1, offset: { k: 2, why: 'x' } })).choice), 'opus/max');
  assert.equal(show(route(base({ cx: 0, offset: { k: -2, why: 'x' } })).choice), 'haiku/low');
  // On a dial that isn't Auto the band may stretch one rung and no more.
  const lowDial = base({ dial: 0.33, cx: 1 });
  assert.equal(rungIndex(ladder.length, 0.33, 1).idx, 5);
  assert.equal(show(route({ ...lowDial, offset: { k: 2, why: 'x' } }).choice), 'opus/high');
  assert.equal(route(lowDial).src, 'dial');
  assert.equal(show(route({ ...base({ dial: 0.15, cx: 0 }), offset: { k: -2, why: 'x' } }).choice), 'haiku/low');
  assert.equal(show(route({ ...base({ dial: 0.33, cx: 1 }), offset: { k: 2, why: 'x' } }).choice), 'opus/high', 'one rung past the band, not two');

  const off = { k: 2, why: 'x' };
  const pace = { step: -1 as const, why: 'pacing ↓' };
  const floor = { rung: rung('opus', 'xhigh'), why: 'it was blocked' };
  // A tag that names its effort runs exactly as written, whatever else is going on.
  for (const stop of AUTOPILOT_EFFORTS) {
    const r = route(base({ tag: { model: 'opus', effort: 'max' }, stop, offset: off, pace, floor }));
    assert.equal(show(r.choice), 'opus/max', stop);
    assert.equal(r.src, 'tag');
    assert.equal(r.cap, relCost(rung('opus', 'max')), 'and never escalates');
  }
  // A tag without an effort: the model stays, the effort follows the size and the setting, never the offset or the pace.
  const tagged = route(base({ tag: { model: 'opus' }, offset: off, pace, floor }));
  assert.equal(tagged.choice.model, 'opus');
  assert.deepEqual(route(base({ tag: { model: 'opus' } })).choice, tagged.choice);
  assert.equal(route(base({ tag: { model: 'opus' }, stop: 'fastest' })).choice.model, 'opus');
  // A pinned model and effort: the same, with the effort turned by the setting only.
  const pinned = route(base({ pin: { model: 'sonnet', effort: 'high' }, offset: off, pace, floor }));
  assert.equal(show(pinned.choice), 'sonnet/high');
  assert.equal(pinned.src, 'pin');
  assert.equal(route(base({ pin: { model: 'opus', effort: 'max' }, stop: 'fast' })).choice.effort, 'medium');
  // A pin of only the effort keeps that effort and takes the model from the size.
  assert.equal(show(route(base({ pin: { effort: 'low' } })).choice), 'sonnet/low');
  // A failed round starts a rung above what it ran on; a tag or a pin ignore that.
  assert.equal(show(route(base({ cx: 0.1, floor: { rung: rung('opus', 'medium'), why: 'it was blocked' } })).choice), 'opus/high');
  assert.equal(show(route(base({ cx: 0.1 })).choice), 'sonnet/low');
  assert.equal(show(route(base({ floor })).choice), 'opus/max');
  assert.equal(show(route(base({ floor: { rung: rung('sonnet', 'high'), why: 'it was sent back' } })).choice), 'sonnet/xhigh');
  assert.match(route(base({ floor })).why, /above last round \(it was blocked\)/);
});

test('route: the effort setting and the pace lean the pick, and the cap a retry may reach follows what Auto picked', () => {
  const r = (stop: AutopilotEffort, extra: Partial<RouteIn> = {}) => route(base({ cx: 0.55, stop, ...extra }));
  const auto = r('auto');
  assert.equal(show(auto.choice), 'opus/high');
  assert.equal(show(r('fast').choice), 'opus/low');
  assert.equal(r('fast').choice.preset, 'low');
  assert.equal(r('fast').choice.appendNote, 'economy');
  assert.equal(r('thorough').choice.appendNote, '');
  assert.deepEqual(r('fast').autoBase, auto.autoBase, 'the cap is relative to what Auto picked, not what the setting leaned it to');
  // The room a retry has grows with the setting; Fast and Fastest stay within what Auto picked (plus a rung's rounding).
  assert.ok(r('fastest').cap <= r('fast').cap && r('fast').cap < auto.cap && auto.cap < r('thorough').cap && r('thorough').cap < r('max').cap);
  assert.equal(auto.cap, escalationCap(auto.autoBase, 'auto'));
  // Pace leans Auto one step: up is what Thorough picks, and its words say why.
  const up = r('auto', { pace: { step: 1, why: 'pacing ↑: 2.0 days left' } });
  assert.deepEqual(up.choice.model + up.choice.effort, r('thorough').choice.model + r('thorough').choice.effort);
  assert.match(up.why, /pacing ↑/);
  const down = r('auto', { pace: { step: -1, why: 'pacing ↓: heading for 110%' } });
  assert.ok(relCost(down.choice) < relCost(auto.choice));
  // The reasons read in order: pick, size, what was learned, the setting, the pace.
  const full = r('fast', { sizeWhy: 'feature, 3 criteria, 2 files', offset: { k: 1, why: '3 of last 6 mid cards needed a fix' }, pace: { step: 0, why: 'pacing: on track' } });
  assert.match(full.why, /^opus\/\w+ · size \.55 \(feature, 3 criteria, 2 files\) · \+1 rung: 3 of last 6 mid cards needed a fix · Fast: effort ↓ · pacing: on track$/);
  assert.ok(r('auto', { sizeWhy: 'x'.repeat(400) }).why.length <= 200);
  // The tag and the pin are named in the reasons.
  assert.match(r('auto', { tag: { model: 'opus', effort: 'max' } }).why, /tag opus max/);
  assert.match(r('auto', { pin: { model: 'sonnet' } }).why, /pinned sonnet/);
});

test('route: Codex picks an effort on its own ladder and never "max"; the reviewer sits a rung below and follows the setting, the tag and the pin', () => {
  const codexLadder = providerSettings(DEFAULT_SETTINGS, 'codex').ladder;
  for (const stop of AUTOPILOT_EFFORTS) {
    for (const cx of [0, 0.3, 0.6, 1]) {
      const r = route({ ...base({ provider: 'codex', ladder: codexLadder, cx, stop, pace: { step: 1, why: '' } }) });
      assert.ok(CODEX_EFFORTS.includes(r.choice.effort), `${stop} ${cx}: ${r.choice.effort}`);
      assert.equal(r.choice.provider, 'codex');
    }
  }
  // The reviewer: a rung below what implementing would pick.
  const work = route(base({ cx: 0.55 }));
  const review = route(base({ cx: 0.55, role: 'review' }));
  assert.equal(show(work.choice), 'opus/high');
  assert.equal(show(review.choice), 'opus/medium');
  assert.match(review.why, /review/);
  // It follows the effort setting too (it used to ignore it).
  assert.ok(relCost(route(base({ cx: 0.55, role: 'review', stop: 'fastest' })).choice) < relCost(review.choice));
  assert.ok(relCost(route(base({ cx: 0.55, role: 'review', stop: 'max' })).choice) > relCost(review.choice));
  // A tag or a pin carries over its effort only: the model is the implementer's.
  const codexReview = (extra: Partial<RouteIn>) => route(base({ provider: 'codex', ladder: codexLadder, cx: 0.55, role: 'review', ...extra })).choice;
  assert.equal(codexReview({ tag: { model: 'opus', effort: 'low' } }).effort, 'low');
  assert.equal(codexReview({ tag: { model: 'opus', effort: 'low' } }).model, 'default');
  assert.equal(codexReview({ pin: { model: 'opus', effort: 'xhigh' } }).effort, 'xhigh');
  assert.equal(codexReview({ pin: { model: 'opus' } }).model, 'default');
  assert.equal(codexReview({ tag: { model: 'opus' } }).effort, codexReview({}).effort);
});

test('Auto: a rename runs on the bottom of the ladder above Haiku, a change across several parts on opus high', () => {
  const pick = (cx: number) => show(route(base({ cx })).choice);
  assert.equal(pick(0), 'sonnet/low');
  assert.equal(pick(0.2), 'sonnet/low', 'the most a mechanical card can be');
  assert.equal(pick(0.55), 'opus/high');
  assert.equal(pick(0.7), 'opus/high');
  assert.equal(pick(1), 'opus/max');
  // Never dearer than a bigger card.
  for (let cx = 0; cx < 1; cx += 0.05) assert.ok(relCost(route(base({ cx })).choice) <= relCost(route(base({ cx: cx + 0.05 })).choice));
  // A ladder without Haiku starts at its first rung.
  assert.equal(show(route(base({ cx: 0, ladder: ladder.filter((r) => r.model !== 'haiku') })).choice), 'sonnet/low');
});

test('route: the range keeps what autopilot picks itself between its ends, retries included; a tag or a pin runs as written', () => {
  const range = { min: rung('sonnet', 'low'), max: rung('opus', 'high') };
  // Clamped at the top, and the reasons say so.
  const big = route(base({ cx: 1, range }));
  assert.equal(show(big.choice), 'opus/high');
  assert.match(big.why, /range ≤ opus\/high/);
  // Max leans up but not past the top end.
  assert.equal(show(route(base({ cx: 0.55, stop: 'max', range })).choice), 'opus/high');
  // Fastest leans below the bottom end without a range, and stops at it with one.
  const floorRange = { min: rung('sonnet', 'medium'), max: null };
  assert.equal(show(route(base({ cx: 0.25, stop: 'fastest' })).choice), 'sonnet/low');
  const low = route(base({ cx: 0.25, stop: 'fastest', range: floorRange }));
  assert.equal(show(low.choice), 'sonnet/medium');
  assert.match(low.why, /range ≥ sonnet\/medium/);
  // Learning and a failed round stay inside it too.
  assert.equal(show(route(base({ cx: 0.9, offset: { k: 2, why: 'x' }, range })).choice), 'opus/high');
  assert.equal(show(route(base({ floor: { rung: rung('opus', 'high'), why: 'it was blocked' }, range })).choice), 'opus/high');
  // A tag or a pin is the user's own choice.
  assert.equal(show(route(base({ tag: { model: 'opus', effort: 'max' }, range })).choice), 'opus/max');
  assert.equal(show(route(base({ pin: { model: 'opus', effort: 'max' }, range })).choice), 'opus/max');
  // The reviewer is held to it as well.
  assert.equal(show(route(base({ cx: 1, role: 'review', stop: 'max', range })).choice), 'opus/high');
  // A retry never climbs past the top end.
  const { allow } = rangeOf(ladder, range);
  assert.equal(show(stepUp(ladder, rung('opus', 'high'), 1000, false, EFFORTS, allow)), 'opus/high');
  assert.equal(show(stepUp(ladder, rung('opus', 'medium'), 1000, false, EFFORTS, allow)), 'opus/high');
  // An end that isn't on the ladder any more leaves that side open.
  assert.equal(show(route(base({ cx: 1, range: { min: null, max: rung('gone', 'high') } })).choice), 'opus/max');
});

test('the scale runs weakest to strongest: each model on the ladder at each of its efforts, Haiku only as the ladder lists it', () => {
  const scale = modelScale(ladder, EFFORTS).map(show);
  assert.deepEqual(scale.slice(0, 3), ['haiku/low', 'haiku/medium', 'sonnet/low']);
  assert.equal(scale.length, 2 + 5 + 5);
  assert.equal(scale.at(-1), 'opus/max');
  assert.deepEqual(rangeBounds(modelScale(ladder, EFFORTS), { min: rung('opus', 'high'), max: rung('sonnet', 'low') }), { lo: 2, hi: 9 }, 'ends given the wrong way round swap');
});
