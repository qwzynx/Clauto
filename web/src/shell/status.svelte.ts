/** Derived "global status" shared by the top bar, the phone pill, the status panel, the tab bar and the window title. */
import { app, providers, ui } from '../lib/store.svelte.ts';
import { countdown, countdownShort, elapsed, pct } from '../lib/format.ts';
import { limitsFor, weekCapToday } from '../../../shared/limits.ts';
import { windowRateLeft } from '../../../shared/rate.ts';
import type { Tone } from '../ui/StatusDot.svelte';
import { PROVIDER_INFO, PROVIDER_SHORT, type AutopilotMode, type Provider } from '../../../shared/types.ts';

export interface AutopilotView {
  mode: AutopilotMode;
  tone: Tone;
  /** "Autopilot off", "Idle", "Waiting", "Working", "Finishing up", "Paused" */
  headline: string;
  /** Phone pill word: "Off", "Idle", … */
  short: string;
  /** "next 4m 08s" / "46m 58s" / "4m 34s" or null */
  time: string | null;
  working: boolean;
  /** A task is running, or paused and waiting: Stop now can block it. */
  stoppable: boolean;
  reason: string;
}

const LOOK: Record<AutopilotMode, { tone: Tone; headline: string; short: string }> = {
  off: { tone: 'off', headline: 'Autopilot off', short: 'Off' },
  idle: { tone: 'idle', headline: 'Idle', short: 'Idle' },
  waiting: { tone: 'waiting', headline: 'Waiting', short: 'Waiting' },
  working: { tone: 'working', headline: 'Working', short: 'Working' },
  pausing: { tone: 'pausing', headline: 'Finishing up', short: 'Finishing' },
  paused: { tone: 'warning', headline: 'Paused', short: 'Paused' },
};

export function autopilotView(): AutopilotView | null {
  const s = app.state;
  if (!s) return null;
  const a = s.autopilot;
  const look = LOOK[a.mode];
  const working = a.mode === 'working' || a.mode === 'pausing';
  let time: string | null = null;
  if (working && a.current) time = elapsed(a.current.startedAt, app.now);
  else if (a.mode === 'idle' && a.nextWakeAt) time = `next ${countdown(a.nextWakeAt, app.now)}`;
  else if (a.mode === 'waiting' && a.nextWakeAt) time = countdown(a.nextWakeAt, app.now);
  const stoppable = working || (a.mode === 'paused' && !!a.current);
  return { mode: a.mode, ...look, time, working, stoppable, reason: a.reason };
}

export interface GaugeView {
  value: number | null;
  limit: number;
  resetsAt: number | null;
  label: string;
  short: string;
  /** e.g. "5-hour window 42% of 60% budget · resets in 2h 12m" */
  summary: string;
}

export function gauges(provider: Provider = 'claude'): { window: GaugeView; week: GaugeView } | null {
  const s = app.state;
  if (!s) return null;
  const usage = s.providerUsage[provider];
  const api = usage.source === 'api';
  // The account's own limits, when Codex is limited apart from Claude.
  const limits = limitsFor(s.settings, provider);
  const mk = (kind: 'window' | 'week'): GaugeView => {
    const w = usage[kind];
    const limit = kind === 'window' ? limits.windowBudgetPct : weekCapToday(limits, new Date(app.now), usage.week.resetsAt);
    const label = kind === 'window' ? PROVIDER_INFO[provider].windowName : 'This week';
    const what = kind === 'window' ? 'budget' : 'cap today';
    const reset = w.resetsAt ? ` · resets in ${countdownShort(w.resetsAt, app.now)}` : '';
    const extra = api && usage.spentUsd ? ` ($${usage.spentUsd[kind].toFixed(2)})` : '';
    return {
      value: w.usedPct,
      limit,
      resetsAt: w.resetsAt,
      label,
      short: kind === 'window' ? '5h' : 'Wk',
      summary: `${label} ${w.usedPct === null ? 'unknown' : pct(w.usedPct)}${extra} of ${pct(limit)} ${what}${reset}`,
    };
  };
  return { window: mk('window'), week: mk('week') };
}

export interface AverageView {
  window: GaugeView;
  week: GaugeView;
  /** The accounts with a reading, which the average is of. */
  of: Provider[];
}

/**
 * Every added account's usage averaged, the windows and the weeks apart, with the limits averaged the same way.
 * Accounts without a reading are left out, so it is never pulled down by one that reports nothing.
 * The quotas stay separate: this only says how much of all of them is spent, on the whole.
 */
export function averageGauges(): AverageView | null {
  if (!app.state) return null;
  const each = providers().map((p) => ({ p, g: gauges(p)! }));
  const mk = (kind: 'window' | 'week'): GaugeView => {
    const known = each.filter((e) => e.g[kind].value !== null);
    const from = known.length ? known : each;
    const mean = (f: (g: GaugeView) => number) => from.reduce((n, e) => n + f(e.g[kind]), 0) / from.length;
    const value = known.length ? mean((g) => g.value!) : null;
    const limit = mean((g) => g.limit);
    const what = kind === 'window' ? 'usage window' : 'week';
    const parts = known.map((e) => `${PROVIDER_SHORT[e.p]} ${pct(e.g[kind].value)}`).join(' and ');
    return {
      value,
      limit,
      resetsAt: null,
      label: `average ${what}`,
      short: kind === 'window' ? '5h' : 'Wk',
      summary: value === null ? `Average ${what}: no readings yet` : `Average ${what}: ${pct(value)} (${parts}), against a ${pct(limit)} ${kind === 'window' ? 'budget' : 'cap today'}`,
    };
  };
  return { window: mk('window'), week: mk('week'), of: each.filter((e) => e.g.window.value !== null || e.g.week.value !== null).map((e) => e.p) };
}

export interface RateView {
  provider: Provider;
  /** % of the window an hour that can still be used and end on the budget at the reset. */
  perHour: number;
  budget: number;
  used: number;
  leftPct: number;
  resetsAt: number | null;
  /** No window running: the budget starts over with the next prompt. */
  fresh: boolean;
  /** The pace of the last 90 minutes (see usage/forecast.ts), null without enough readings. */
  pace: number | null;
  /** When the budget runs out at that pace, if before the reset. */
  budgetAt: number | null;
  /** Using faster than the rate left, or nothing left. */
  over: boolean;
}

/** What is left of an account's window budget per hour until the window resets; null without a reading. */
export function rateLeft(provider: Provider): RateView | null {
  const s = app.state;
  if (!s) return null;
  const usage = s.providerUsage[provider];
  const budget = limitsFor(s.settings, provider).windowBudgetPct;
  const r = windowRateLeft(usage, budget, app.now);
  if (!r) return null;
  const fc = s.forecast?.[provider];
  const pace = r.fresh ? null : (fc?.window.ratePerHour ?? null);
  return {
    provider,
    perHour: r.perHour,
    budget,
    used: r.fresh ? 0 : (usage.window.usedPct ?? 0),
    leftPct: r.leftPct,
    resetsAt: r.fresh ? null : usage.window.resetsAt,
    fresh: r.fresh,
    pace,
    budgetAt: r.fresh ? null : (fc?.window.budgetAt ?? null),
    over: r.leftPct <= 0 || (pace !== null && pace > r.perHour),
  };
}

export interface AverageRateView {
  /** The accounts' rates left averaged, like the Usage panel's Average: accounts without a reading are left out. */
  perHour: number | null;
  /** What share of their budgets is left, averaged (0..1): the circle's ring. */
  leftShare: number | null;
  accounts: RateView[];
  tone: 'usage' | 'warning' | 'off';
}

export function averageRateLeft(): AverageRateView {
  const accounts = app.state ? providers().map(rateLeft).filter((r): r is RateView => r !== null) : [];
  if (!accounts.length) return { perHour: null, leftShare: null, accounts, tone: 'off' };
  const mean = (f: (r: RateView) => number) => accounts.reduce((n, r) => n + f(r), 0) / accounts.length;
  return {
    perHour: mean((r) => r.perHour),
    leftShare: mean((r) => (r.budget > 0 ? r.leftPct / r.budget : 0)),
    accounts,
    tone: accounts.some((r) => r.over) ? 'warning' : 'usage',
  };
}

export function isOver(g: GaugeView): boolean {
  return g.value !== null && g.value >= g.limit;
}

/** The project autopilot is working in right now, or null. */
export function workingProjectId(): number | null {
  const a = app.state?.autopilot;
  return a && (a.mode === 'working' || a.mode === 'pausing') && a.current ? a.current.projectId : null;
}

/** Total finished task branches waiting to be pushed, across projects. */
export function totalReady(): number {
  return app.state?.boards.reduce((n, b) => n + (b.ready || 0), 0) ?? 0;
}

export function readyFor(projectId: number): number {
  return app.state?.boards.find((b) => b.projectId === projectId)?.ready ?? 0;
}

export function blockedFor(projectId: number): number {
  return app.state?.boards.find((b) => b.projectId === projectId)?.counts?.Blocked ?? 0;
}

/** A run is live: a prompt run in the composer, or autopilot is on a task. */
export function runsBusy(): boolean {
  return ui.activeRunId !== null && !(ui.activeRunId in app.finished) ? true : autopilotView()?.working === true;
}
