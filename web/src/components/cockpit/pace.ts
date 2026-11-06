import type { AppState, Forecast, Provider, UsageState } from '../../../../shared/types.ts';
import { limitsFor, weekCapToday } from '../../../../shared/limits.ts';

/** Every provider's usage window is five hours; a week is seven days. */
export const WINDOW_MS = 5 * 3600_000;
export const WEEK_MS = 7 * 86400_000;

const clamp = (n: number) => Math.max(0, Math.min(100, n));

/** How much of a window's time has gone, 0..100, or null without a reset ahead. */
export function timeGone(resetsAt: number | null, length: number, now: number): number | null {
  if (!resetsAt || resetsAt <= now) return null;
  return clamp(100 * (1 - (resetsAt - now) / length));
}

/** Where the window's use lands by its reset if the last 90 minutes' pace holds, or null without a pace. */
export function windowAtReset(used: number | null, resetsAt: number | null, fc: Forecast | undefined, now: number): number | null {
  const rate = fc?.window.ratePerHour ?? null;
  if (used === null || rate === null || !resetsAt || resetsAt <= now) return null;
  return clamp(used + (rate * (resetsAt - now)) / 3600_000);
}

/** One instrument: the reading, the limit autopilot stops at, where the pace lands and how much of the time has gone. */
export interface Instrument {
  value: number | null;
  limit: number;
  projected: number | null;
  time: number | null;
  resetsAt: number | null;
}

export function instruments(s: AppState, provider: Provider, now: number): { window: Instrument; week: Instrument } {
  const u = s.providerUsage[provider];
  const lim = limitsFor(s.settings, provider);
  const fc = s.forecast?.[provider];
  return {
    window: {
      value: u.window.usedPct,
      limit: lim.windowBudgetPct,
      projected: windowAtReset(u.window.usedPct, u.window.resetsAt, fc, now),
      time: timeGone(u.window.resetsAt, WINDOW_MS, now),
      resetsAt: u.window.resetsAt,
    },
    week: {
      value: u.week.usedPct,
      limit: weekCapToday(lim, new Date(now), u.week.resetsAt),
      projected: fc?.week.projectedPct ?? null, // may pass 100: the pace runs out before the reset
      time: timeGone(u.week.resetsAt, WEEK_MS, now),
      resetsAt: u.week.resetsAt,
    },
  };
}

/** Stopped for now: rate limited, or the weekly cap reached. */
export function blocked(u: UsageState): boolean {
  return !!u.rateLimitedUntil || u.weeklyCapHit;
}

/**
 * The account with the most of its window budget left, when there is more than one to choose from and one clearly
 * leads: where a prompt typed now goes furthest. Null when they tie, or none has a reading.
 */
export function mostRoom(s: AppState, list: Provider[], now: number): Provider | null {
  if (list.length < 2) return null;
  const room = list
    .map((p) => {
      const u = s.providerUsage[p];
      const i = instruments(s, p, now);
      if (blocked(u) || i.window.value === null) return { p, left: -Infinity };
      const week = i.week.value === null ? Infinity : i.week.limit - i.week.value;
      return { p, left: Math.min(i.window.limit - i.window.value, week) };
    })
    .sort((a, b) => b.left - a.left);
  const [a, b] = room;
  return a.left > 0 && a.left - b.left >= 1 ? a.p : null;
}
