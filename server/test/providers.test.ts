import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, DEFAULT_SETTINGS } from '../src/db.ts';
import { Calibrator } from '../src/usage/calibrate.ts';
import { UsageTracker } from '../src/usage/limits.ts';
import type { RateInfo } from '../src/claude/types.ts';
import { Estimator } from '../src/usage/estimator.ts';
import { Autopilot } from '../src/autopilot/loop.ts';
import type { Ctx } from '../src/autopilot/task.ts';
import { PRESET_DIAL } from '../src/usage/presets.ts';
import { modelProvider, providerSettings, tagProvider } from '../src/providers.ts';
import { limitsFor } from '../../shared/limits.ts';
import type { CardView, Project, Settings } from '../../shared/types.ts';

const HOUR = 3_600_000;
const tmpDb = () => new Db(join(mkdtempSync(join(tmpdir(), 'clauto-prov-')), 'c.db'));
const CODEX_LADDER = [
  { model: 'gpt-5-codex-mini', effort: 'medium' as const },
  { model: 'gpt-5-codex', effort: 'medium' as const },
  { model: 'gpt-5-codex', effort: 'high' as const },
];
const base: Settings = { ...DEFAULT_SETTINGS, providers: ['claude', 'codex'], codexLadder: CODEX_LADDER };

/** An autopilot over two accounts whose usage the test sets, with `settings` read live. */
function setup(settings: () => Settings = () => base) {
  const db = tmpDb();
  const claude = new UsageTracker(db);
  const codex = new UsageTracker(db, Date.now, () => null, null, 'codex');
  const antigravity = new UsageTracker(db, Date.now, () => null, null, 'antigravity');
  const providerErrors = { claude: null as string | null, codex: null as string | null, antigravity: null as string | null };
  const ctx = {
    db, settings, usage: claude, estimator: new Estimator(db, claude), calibrator: new Calibrator(db, settings),
    runner: { usageFor: (p: string) => (p === 'codex' ? codex : p === 'antigravity' ? antigravity : claude), providerErrors },
    notifier: { send() {} },
  } as unknown as Ctx;
  const use = (t: UsageTracker, windowPct: number, weekPct: number) =>
    t.applyRate({ status: 'allowed', windowPct, windowResetsAt: Date.now() + 2 * HOUR, weekPct, weekResetsAt: Date.now() + 72 * HOUR } satisfies RateInfo);
  return { db, ap: new Autopilot(ctx), claude, codex, antigravity, providerErrors, use };
}

const project = (extra: Partial<Project> = {}) => ({ id: 1, dial: PRESET_DIAL.balanced, provider: 'auto', leadProvider: 'claude', ...extra }) as Project;
const card = (title: string, body = ''): CardView => ({ id: null, title, body, checked: false });

test('limits are shared until Codex gets its own, and a provider sees its own ladder, Icebox model and limits', () => {
  const s: Settings = { ...base, windowBudgetPct: 60, weeklyCapPct: 80, codexLimits: { windowBudgetPct: 20, weeklyCapPct: 30, weeklyRamp: true, weeklyDays: [0, 0, 0, 0, 0, 50, 50] } };
  assert.equal(limitsFor(s, 'codex').windowBudgetPct, 60, 'shared while perProviderLimits is off');
  assert.deepEqual(limitsFor(s, 'claude'), limitsFor(s, 'codex'));
  const split = { ...s, perProviderLimits: true };
  assert.deepEqual(limitsFor(split, 'codex'), split.codexLimits);
  assert.equal(limitsFor(split, 'claude').windowBudgetPct, 60, 'Claude keeps the top-level ones');
  const cx = providerSettings(split, 'codex');
  assert.deepEqual([cx.windowBudgetPct, cx.weeklyCapPct, cx.weeklyRamp], [20, 30, true]);
  assert.deepEqual(cx.ladder, CODEX_LADDER);
  assert.deepEqual(cx.ideas, split.codexIdeas);
  assert.equal(providerSettings(split, 'claude'), split);
});

test('a model or a card tag names its provider', () => {
  assert.equal(modelProvider(base, 'gpt-5-codex'), 'codex');
  assert.equal(modelProvider(base, 'opus'), 'claude');
  assert.equal(modelProvider(base, 'claude-sonnet-5-5'), 'claude');
  assert.equal(modelProvider(base, 'something-else'), null);
  assert.equal(tagProvider(base, 'Fix the login bug #gpt-5-codex high'), 'codex');
  assert.equal(tagProvider(base, 'Fix the login bug #opus max'), 'claude');
  assert.equal(tagProvider(base, 'Fix bug #123'), null);
});

test('Auto runs a card on the account with more room left under its own limits', () => {
  const { ap, claude, codex, use } = setup();
  use(claude, 30, 10);
  use(codex, 5, 10);
  const d = ap.decide(project(), '', card('Fix the login bug'));
  assert.equal(d.provider, 'codex');
  assert.equal(d.gate, null);
  assert.equal(d.plan.choice.provider, 'codex');
  assert.ok(CODEX_LADDER.some((r) => r.model === d.plan.choice.model), d.plan.choice.model);
  assert.match(d.plan.route.why, /^[\w.-]+\/\w+ · auto → Codex: more room left \(\d+% of its limits, Claude \d+%\)/);

  // The week counts too: Claude's window is fresh but its week nearly spent.
  use(claude, 0, 75);
  use(codex, 30, 10);
  assert.equal(ap.decide(project(), '', card('Fix the login bug')).provider, 'codex');
  use(claude, 0, 10);
  use(codex, 0, 70);
  assert.equal(ap.decide(project(), '', card('Fix the login bug')).provider, 'claude');
});

test('Auto takes the default provider when both have about the same room', () => {
  let s = base;
  const { ap, claude, codex, use } = setup(() => s);
  use(claude, 0, 40);
  use(codex, 0, 42);
  const d = ap.decide(project(), '', card('Fix the login bug'));
  assert.equal(d.provider, 'claude');
  assert.match(d.plan.route.why, /auto → Claude: the default provider, with about as much room left as Codex/);
  s = { ...base, defaultProvider: 'codex' };
  assert.equal(ap.decide(project(), '', card('Fix the login bug')).provider, 'codex');
});

test('Auto passes over an account that is held back, and waits for the one that frees up first', () => {
  const { ap, claude, codex, use } = setup();
  use(claude, 10, 85); // past the 80% weekly cap
  use(codex, 30, 20);
  const d = ap.decide(project(), '', card('Fix the login bug'));
  assert.equal(d.provider, 'codex');
  assert.equal(d.gate, null);
  assert.match(d.plan.route.why, /auto → Codex: Claude is at its weekly cap/);

  // Both held back: wait on the one that frees up by itself (the cap waits for the limits to change, rechecking hourly).
  use(codex, 65, 20); // past the 60% window budget, which resets in 2 hours
  const both = ap.decide(project(), '', card('Fix the login bug'));
  assert.equal(both.provider, 'codex');
  assert.equal(both.gate?.kind, 'budget');
  // Of two waits that lift by themselves, the sooner.
  use(claude, 65, 20);
  claude.setWeeklyCapHit(false);
  const sooner = ap.decide(project(), '', card('Fix the login bug'));
  assert.equal(sooner.gate?.kind, 'budget');
});

test('Auto keeps to Claude while Codex is not set up', () => {
  const { ap, claude, providerErrors, use } = setup();
  use(claude, 30, 50);
  providerErrors.codex = 'Codex usage is unavailable. Check your CLI installation and ChatGPT login.';
  const d = ap.decide(project(), '', card('Fix the login bug'));
  assert.equal(d.provider, 'claude');
  assert.match(d.plan.route.why, /auto → Claude: Codex isn't set up/);
});

test("on Auto a card's tag or the project's pinned model picks the provider; elsewhere the other provider's tag has no say", () => {
  const { ap, claude, codex, use } = setup();
  use(claude, 30, 60);
  use(codex, 0, 0);
  const tagged = ap.decide(project(), '', card('Fix the login bug #opus high'));
  assert.equal(tagged.provider, 'claude', 'even with less room');
  assert.deepEqual([tagged.plan.choice.model, tagged.plan.choice.effort], ['opus', 'high']);
  assert.match(tagged.plan.route.why, /auto → Claude: the card's tag names its model/);
  use(claude, 0, 0);
  use(codex, 30, 60);
  const codexTag = ap.decide(project(), '', card('Fix the login bug #gpt-5-codex high'));
  assert.equal(codexTag.provider, 'codex');
  assert.deepEqual([codexTag.plan.choice.model, codexTag.plan.choice.effort], ['gpt-5-codex', 'high']);
  assert.equal(ap.decide(project({ model: 'gpt-5-codex-mini' }), '', card('Fix the login bug')).provider, 'codex');

  // A Codex project given a Claude tag runs on Codex's own ladder, and never at a "max" Codex lacks.
  const onCodex = ap.decide(project({ provider: 'codex', effort: 'max' }), '', card('Fix the login bug #opus'));
  assert.equal(onCodex.provider, 'codex');
  assert.ok(CODEX_LADDER.some((r) => r.model === onCodex.plan.choice.model), onCodex.plan.choice.model);
  assert.equal(onCodex.plan.choice.effort, 'xhigh');
});

test("autopilot's provider setting overrides every project's, pairs included", () => {
  const { db, ap, claude, codex, use } = setup();
  use(claude, 10, 10);
  use(codex, 10, 10);
  const pair = project({ provider: 'both', leadProvider: 'codex' });
  assert.equal(ap.status.provider, 'project');
  assert.equal(ap.modeOf(pair), 'both');
  assert.equal(ap.decide(pair, '', card('Fix the login bug')).provider, 'codex');

  ap.setProvider('claude');
  assert.equal(db.getMeta('autopilotProvider', null), 'claude');
  assert.equal(ap.modeOf(pair), 'claude');
  const solo = ap.decide(pair, '', card('Fix the login bug'));
  assert.equal(solo.provider, 'claude');
  assert.equal(solo.plan.secondNeed, 0, 'no review on the other account');
  assert.equal(ap.decide(project({ provider: 'codex' }), '', card('Fix the login bug')).provider, 'claude');

  ap.setProvider('auto');
  assert.equal(ap.modeOf(project({ provider: 'claude' })), 'auto');
  // Kept across a restart.
  assert.equal(new Autopilot((ap as unknown as { c: Ctx }).c).status.provider, 'auto');
});

test("each account is held to its own limits once Codex has them", () => {
  let s: Settings = { ...base, perProviderLimits: true, codexLimits: { ...base.codexLimits, windowBudgetPct: 20, weeklyCapPct: 30 } };
  const { ap, claude, codex, use } = setup(() => s);
  use(claude, 25, 25);
  use(codex, 25, 25);
  assert.equal(ap.gate(0, 'claude'), null);
  assert.equal(ap.gate(0, 'codex')?.kind, 'budget');
  assert.match(ap.gate(0, 'codex')!.reason, /window budget used \(25% of 20%\)/);
  use(codex, 10, 35);
  assert.match(ap.gate(0, 'codex')!.reason, /weekly cap of 30% reached/);
  // Shared again: Codex is under Claude's 60% and 80%.
  s = { ...s, perProviderLimits: false };
  codex.setWeeklyCapHit(false);
  assert.equal(ap.gate(0, 'codex'), null);
});

test("a provider you didn't add is never read or run: Auto picks among the ones you did, and a project on it waits saying so", async () => {
  const { db, ap, claude, codex, use } = setup(() => ({ ...base, providers: ['claude'] }));
  use(claude, 30, 60);
  use(codex, 0, 0);
  const d = ap.decide(project(), '', card('Fix the login bug'));
  assert.equal(d.provider, 'claude', 'even with less room');
  assert.match(d.plan.route.why, /auto → Claude: the only provider added/);
  // A tag naming its model has no say either, and isn't passed on to Claude.
  const tagged = ap.decide(project(), '', card('Fix the login bug #gpt-5-codex high'));
  assert.equal(tagged.provider, 'claude');
  assert.notEqual(tagged.plan.choice.model, 'gpt-5-codex');

  const gate = ap.gate(0, 'codex');
  assert.equal(gate?.kind, 'off');
  assert.match(gate!.reason, /Codex isn't added/);
  assert.equal(ap.decide(project({ provider: 'codex' }), '', card('Fix the login bug')).gate?.kind, 'off');
  assert.equal(ap.decide(project({ provider: 'both' }), '', card('Fix the login bug')).gate?.kind, 'off', 'a pair needs both');
  assert.equal(await ap.syncUsage('codex'), false);
  // Autopilot set to run everything on it (saved before it was taken away) goes back to each project's choice.
  db.setMeta('autopilotProvider', 'codex');
  assert.equal(new Autopilot((ap as unknown as { c: Ctx }).c).status.provider, 'project');
});

test('Antigravity participates in Auto routing, model tags, per-provider limits, and paired review', () => {
  const AGY_LADDER = [
    { model: 'gemini-3.8-flash', effort: 'low' as const },
    { model: 'gemini-4-argon', effort: 'medium' as const },
    { model: 'gemini-4-argon', effort: 'high' as const },
  ];
  let s: Settings = {
    ...base,
    providers: ['claude', 'codex', 'antigravity'],
    antigravityLadder: AGY_LADDER,
    perProviderLimits: true,
    antigravityLimits: { ...base.antigravityLimits, windowBudgetPct: 50, weeklyCapPct: 70 },
  };
  const { ap, claude, codex, antigravity, use } = setup(() => s);
  use(claude, 45, 50);
  use(codex, 45, 50);
  use(antigravity, 5, 10);

  const d = ap.decide(project(), '', card('Add caching layer'));
  assert.equal(d.provider, 'antigravity');
  assert.equal(d.gate, null);
  assert.ok(AGY_LADDER.some((r) => r.model === d.plan.choice.model), d.plan.choice.model);

  const tagged = ap.decide(project(), '', card('Add caching layer #gemini-3.8-flash low'));
  assert.equal(tagged.provider, 'antigravity');
  assert.deepEqual([tagged.plan.choice.model, tagged.plan.choice.effort], ['gemini-3.8-flash', 'low']);

  const pair = ap.decide(project({ provider: 'both', leadProvider: 'antigravity' }), '', card('Add caching layer'));
  assert.equal(pair.provider, 'antigravity');
  assert.ok(pair.plan.secondNeed > 0, 'paired review reserves room on a reviewer account');

  use(antigravity, 55, 10);
  assert.equal(ap.gate(0, 'antigravity')?.kind, 'budget');
});

