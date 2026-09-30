import type { Settings } from '../../../shared/types.ts';

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return ((h || 0) % 24) * 60 + ((m || 0) % 60);
}

/** Active hours may wrap past midnight (e.g. 23:00–07:00). */
export function inActiveHours(ah: Settings['activeHours'], at = new Date()): boolean {
  if (!ah.enabled) return true;
  const s = minutes(ah.start);
  const e = minutes(ah.end);
  const now = at.getHours() * 60 + at.getMinutes();
  if (s === e) return true;
  return s < e ? now >= s && now < e : now >= s || now < e;
}

/** The next local midnight. */
export function nextMidnight(at = new Date()): number {
  const d = new Date(at);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

export function nextActiveStart(ah: Settings['activeHours'], at = new Date()): number {
  const s = minutes(ah.start);
  const d = new Date(at);
  d.setSeconds(0, 0);
  d.setHours(Math.floor(s / 60), s % 60);
  if (d.getTime() <= at.getTime()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
