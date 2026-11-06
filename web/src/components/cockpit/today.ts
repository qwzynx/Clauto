import type { BoardEvent, RunSummary } from '../../../../shared/types.ts';

/** The day's three lanes: prompts you ran, cards autopilot moved, cards you moved. */
export type Lane = 'prompt' | 'auto' | 'user';

export interface DayItem {
  key: string;
  lane: Lane;
  ts: number;
  run?: RunSummary;
  event?: BoardEvent;
}

const HOUR = 3600_000;

export function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Today's prompt runs and board moves, newest first. Autopilot's own task runs are left out: the board moves they
 * make (with what they used, the models and the note) already stand for them.
 */
export function dayItems(runs: RunSummary[], events: BoardEvent[], since: number): DayItem[] {
  const seen = new Set<string>();
  const items: DayItem[] = [];
  for (const r of runs) {
    if (r.kind !== 'prompt' || r.startedAt < since || seen.has(`r${r.id}`)) continue;
    seen.add(`r${r.id}`);
    items.push({ key: `r${r.id}`, lane: 'prompt', ts: r.startedAt, run: r });
  }
  for (const e of events) {
    if (e.ts < since || seen.has(`e${e.id}`)) continue;
    seen.add(`e${e.id}`);
    items.push({ key: `e${e.id}`, lane: e.actor === 'ai' ? 'auto' : 'user', ts: e.ts, event: e });
  }
  return items.sort((a, b) => b.ts - a.ts);
}

/**
 * The day strip's time axis: from the hour of the first thing today (at least eight hours back) to the next whole
 * hour, never before midnight. `at(ts)` places a time on it, 0..100; `hours` are the labelled ticks.
 */
export function dayAxis(items: DayItem[], now: number): { start: number; end: number; at: (ts: number) => number; hours: { ts: number; at: number }[] } {
  const day = startOfDay(now);
  const end = Math.ceil((now + 1) / HOUR) * HOUR;
  const first = items.reduce((m, i) => Math.min(m, i.ts), now);
  const start = Math.max(day, Math.min(Math.floor(first / HOUR) * HOUR, end - 8 * HOUR));
  const span = (end - start) / HOUR;
  const step = span <= 8 ? 2 : span <= 12 ? 3 : span <= 16 ? 4 : 6;
  const at = (ts: number) => Math.max(0, Math.min(100, ((ts - start) / (end - start)) * 100));
  const hours: { ts: number; at: number }[] = [];
  for (let t = start; t <= end; t += step * HOUR) hours.push({ ts: t, at: at(t) });
  return { start, end, at, hours };
}

/** The first line of a prompt, as a title. */
export function promptTitle(prompt: string): string {
  const line = prompt.trim().split('\n').find((l) => l.trim()) ?? '';
  return line.trim() || 'Prompt';
}
