import { untrack } from 'svelte';
import type { Provider, RunSummary } from '../../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { app } from '../../lib/store.svelte.ts';

// The runs Insights breaks down (by project, by model, per day), shared by the Insights page and the Cockpit boxes that
// show one of its charts: read once when a run finishes, however many of them are showing.
export const insightRuns = $state({ list: [] as RunSummary[], error: '', busy: false });

let readFor = -1;
let readAt = 0;
let seq = 0;

/** Read the runs again, unless they were read since the last run finished (`force`: read them anyway). */
export async function loadInsightRuns(force = false) {
  if (!force && readFor === app.runsDone && Date.now() - readAt < 60_000) return;
  readFor = app.runsDone;
  readAt = Date.now();
  const mine = ++seq;
  insightRuns.busy = true;
  try {
    // `slim` leaves the prompt and reply text out: only the numbers are used.
    const list = await api.get<RunSummary[]>('/runs?limit=500&slim=1');
    if (mine !== seq) return;
    insightRuns.list = list;
    insightRuns.error = '';
  } catch (e) {
    if (mine !== seq) return;
    insightRuns.error = e instanceof Error ? e.message : 'Request failed';
    readFor = -1;
  } finally {
    if (mine === seq) insightRuns.busy = false;
  }
}

/** In a component that shows the runs: read them now, and again each time a run finishes. */
export function useInsightRuns() {
  $effect(() => {
    void app.runsDone;
    untrack(() => void loadInsightRuns());
  });
}

export const DAY = 864e5;
export type Period = 'day' | 'week';

export const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
/** Local midnight of each of the last seven days, today last. */
export const lastSevenDays = (now: number) => Array.from({ length: 7 }, (_, i) => startOfDay(now) - (6 - i) * DAY);
export const spanOf = (period: Period) => (period === 'day' ? DAY : 7 * DAY);
export const periodText = (period: Period) => (period === 'day' ? 'last 24 hours' : 'last 7 days');

/** The finished runs, newest first, with any that finished since they were read. */
export function finishedRuns(): RunSummary[] {
  return insightRuns.list.map((r) => app.finished[r.id] ?? r).filter((r) => r.status !== 'running');
}

/** The finished runs on this account in the period, by the minute clock. */
export function runsIn(provider: Provider, period: Period): RunSummary[] {
  const from = app.minute - spanOf(period);
  return finishedRuns().filter((r) => r.startedAt >= from && r.provider === provider);
}

// Headings need ids of their own: a chart can be on the Cockpit more than once.
let uid = 0;
export const nextId = (base: string) => `${base}-${++uid}`;
