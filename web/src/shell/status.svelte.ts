/** Derived "global status" shared by the top bar, the phone pill, the status panel, the tab bar and the window title. */
import { app, ui } from '../lib/store.svelte.ts';
import { countdown, countdownShort, elapsed, pct } from '../lib/format.ts';
import { weekCapToday } from '../../../shared/limits.ts';
import type { Tone } from '../ui/StatusDot.svelte';
import type { AutopilotMode, Provider } from '../../../shared/types.ts';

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
  const mk = (kind: 'window' | 'week'): GaugeView => {
    const w = usage[kind];
    const limit = kind === 'window' ? s.settings.windowBudgetPct : weekCapToday(s.settings, new Date(app.now), usage.week.resetsAt);
    const label = kind === 'window' ? (provider === 'codex' ? 'Usage window' : '5-hour window') : 'This week';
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
