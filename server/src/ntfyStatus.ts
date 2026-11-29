// The live status as an ntfy notification: one notification, replaced in place (ntfy's sequence ID), with the same
// things the phone's Web Push status shows (web/public/sw.js). ntfy shows the text as sent, so times are clock times
// ("resets 14:30") rather than countdowns, which would be stale by the time you look.
import type { LiveStatus } from '../../shared/types.ts';

const MODE: Record<LiveStatus['autopilot']['mode'], string> = { off: 'off', idle: 'idle', waiting: 'waiting', working: 'working', pausing: 'finishing', paused: 'paused' };

export interface StatusText {
  title: string;
  message: string;
  /** What the buttons do to autopilot (POST /api/autopilot), first one first. */
  actions: { label: string; action: 'start' | 'pause' | 'pause-after' }[];
}

/** Formats times in this computer's own zone and locale. */
export interface Clock {
  now: number;
  /** "14:30" or "2:30 PM". */
  time: (ts: number) => string;
  /** "Thu". */
  day: (ts: number) => string;
}

export function systemClock(now = Date.now()): Clock {
  const t = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const d = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  return { now, time: (ts) => t.format(ts), day: (ts) => d.format(ts) };
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${Math.round(v)}%`);
const cards = (n: number) => (n === 1 ? '1 card' : `${n} cards`);

/** "14:30", or "Thu 9:00" when it is further than 20 hours out. */
export function when(ts: number, c: Clock) {
  return ts - c.now < 20 * 3600_000 ? c.time(ts) : `${c.day(ts)} ${c.time(ts)}`;
}

function usageLines(p: LiveStatus['providers'][number], c: Clock): string[] {
  const limited = !!p.limitedUntil && p.limitedUntil > c.now;
  const lines = [
    limited
      ? `${p.name}: limit hit, back ${when(p.limitedUntil!, c)}`
      : `${p.name} ${pct(p.window.usedPct)}${p.window.resetsAt && p.window.resetsAt > c.now ? ` · resets ${when(p.window.resetsAt, c)}` : p.nextWindow ? ` · next window ${when(p.nextWindow.at, c)}` : ' · no active window'}`,
    `    week ${pct(p.week.usedPct)}${p.week.resetsAt && p.week.resetsAt > c.now ? ` · resets ${when(p.week.resetsAt, c)}` : ''}`,
  ];
  if (p.error) lines.push(`    ${p.error}`);
  return lines;
}

function autopilotLines(a: LiveStatus['autopilot'], c: Clock): string[] {
  // Simple mode has no autopilot to report on: only a card you ran yourself, while it runs.
  if (a.simple) {
    if (!a.task || (a.mode !== 'working' && a.mode !== 'pausing')) return [];
    const where = [a.task.project, a.task.step].filter(Boolean).join(' · ');
    return [`Running since ${c.time(a.task.startedAt)}${a.task.pick ? ` · ${a.task.pick}` : ''}`, a.task.title, ...(where ? [where] : [])];
  }
  const name = MODE[a.mode][0].toUpperCase() + MODE[a.mode].slice(1);
  const lines: string[] = [];
  if (a.task && (a.mode === 'working' || a.mode === 'pausing')) {
    lines.push(`${name} since ${c.time(a.task.startedAt)}${a.task.pick ? ` · ${a.task.pick}` : ''}`, a.task.title);
    const where = [a.task.project, a.task.step].filter(Boolean).join(' · ');
    if (where) lines.push(where);
  } else if (a.mode === 'waiting' || a.mode === 'idle') {
    lines.push(a.nextWakeAt && a.nextWakeAt > c.now ? `${name} · next check ${when(a.nextWakeAt, c)}` : name);
    if (a.reason && !['stopped', 'starting'].includes(a.reason)) lines.push(a.reason);
  } else {
    lines.push(a.mode === 'paused' && a.task ? `${name}: ${a.task.title}` : name);
  }
  if (a.next && !a.task) lines.push(`Next: ${a.next}`);
  // The reason may already say it ("no cards in This week").
  if (!lines.some((l) => /this week/i.test(l))) lines.push(`${cards(a.queued)} in This week`);
  return lines;
}

/** The notification for a status: what it says, and which buttons it has. */
export function statusText(s: LiveStatus, c: Clock = systemClock()): StatusText {
  const a = s.autopilot;
  const lines = autopilotLines(a, c);
  const body = [...s.providers.flatMap((p) => usageLines(p, c)), ...(lines.length ? ['', ...lines] : [])];
  if (s.offline) {
    return { title: 'Clauto is offline', message: [`Stopped at ${c.time(s.at)}. The last status:`, '', ...body].join('\n'), actions: [] };
  }
  if (a.simple) {
    return { title: `${pct(s.avg)} used${lines.length ? ' · running a card' : ''}`, message: [...body, '', `Updated ${c.time(s.at)}`].join('\n'), actions: [] };
  }
  const on = a.mode === 'idle' || a.mode === 'waiting' || a.mode === 'working';
  const actions: StatusText['actions'] = [
    on ? { label: 'Pause', action: 'pause' } : { label: a.mode === 'paused' ? 'Resume' : a.mode === 'pausing' ? 'Keep going' : 'Start', action: 'start' },
  ];
  if (a.mode === 'working') actions.push({ label: 'Stop after task', action: 'pause-after' });
  return {
    title: `${pct(s.avg)} used · Autopilot ${MODE[a.mode]}`,
    message: [...body, '', `Updated ${c.time(s.at)}`].join('\n'),
    actions,
  };
}
