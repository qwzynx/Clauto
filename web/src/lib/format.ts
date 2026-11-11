export function pct(n: number | null | undefined, digits?: number): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '–';
  const d = digits ?? (n < 1 ? 1 : n < 10 ? 1 : 0);
  return `${n.toFixed(d).replace(/\.0$/, '')}%`;
}

export function range(lo: number, hi: number): string {
  const f = (n: number) => (n < 0.1 ? n.toFixed(2) : n < 1 ? n.toFixed(1) : n < 10 ? n.toFixed(1).replace(/\.0$/, '') : Math.round(n).toString());
  return f(lo) === f(hi) ? `~${f(lo)}%` : `~${f(lo)}–${f(hi)}%`;
}

export function usdRange(lo: number, hi: number): string {
  const f = (n: number) => (n < 1 ? n.toFixed(2) : n < 10 ? n.toFixed(1) : Math.round(n).toString());
  return f(lo) === f(hi) ? `~$${f(lo)}` : `~$${f(lo)}–${f(hi)}`;
}

export function countdown(to: number | null, now = Date.now()): string {
  if (!to) return '–';
  let s = Math.max(0, Math.round((to - now) / 1000));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

/** Time since `from`, e.g. "4m 12s". */
export function elapsed(from: number, now = Date.now()): string {
  return countdown(now + (now - from), now);
}

export function ago(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return 'never';
  const s = Math.round((now - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

// Built once: making an Intl formatter is slow, and these run per row and per chart label.
const clockFmt = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const weekdayFmt = new Intl.DateTimeFormat([], { weekday: 'short' });
const tightFmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
const hourFmt = new Intl.DateTimeFormat([], { hour: 'numeric' });

export function clock(ts: number): string {
  return clockFmt.format(ts);
}

export function dateTime(ts: number): string {
  return dateTimeFmt.format(ts);
}

/** "Mon", "Tue" (locale). */
export function weekdayShort(ts: number): string {
  return weekdayFmt.format(ts);
}

/** Wall-clock time, e.g. "16:08" / "4:08 PM" (locale). */
export function clockTime(ts: number): string {
  return clock(ts);
}

const DAY = 86400000;
function startOfDay(ts: number) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "Today 16:08", "Yesterday 09:12", "Mon 16:08" (this week), else "Sep 3, 16:08". */
export function dayTime(ts: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  const t = clock(ts);
  if (days === 0) return `Today ${t}`;
  if (days === 1) return `Yesterday ${t}`;
  if (days > 1 && days < 7) return `${weekdayFmt.format(ts)} ${t}`;
  return dateTime(ts);
}

/** A length of time in ms: "12s", "4m 12s", "1h 02m", "2d 3h". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Coarse time until `to`: "2h 12m", "4m", "12s", "3d 4h"; "–" without a target. */
export function countdownShort(to: number | null, now = Date.now()): string {
  if (!to) return '–';
  const s = Math.max(0, Math.round((to - now) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** A wall-clock time in the fewest characters, for the tightest places: "17:50", or "5:50p" where the locale uses AM/PM. */
export function clockTight(ts: number): string {
  return tightFmt
    .formatToParts(ts)
    .map((p) => (p.type === 'dayPeriod' ? p.value.trim()[0]?.toLowerCase() ?? '' : p.type === 'literal' && p.value.trim() === '' ? '' : p.value))
    .join('');
}

/** An hour on an axis, in the fewest characters: "17", or "5p" where the locale uses AM/PM. */
export function hourTight(ts: number): string {
  return hourFmt
    .formatToParts(ts)
    .map((p) => (p.type === 'dayPeriod' ? (p.value.trim()[0]?.toLowerCase() ?? '') : p.type === 'literal' ? '' : p.value))
    .join('');
}

/** When something ahead happens: "14:30", with the weekday when it is more than 20 hours out ("Thu 09:00"). */
export function aheadTime(ts: number, now = Date.now()): string {
  return ts - now < 20 * 3600_000 ? clock(ts) : `${weekdayFmt.format(ts)} ${clock(ts)}`;
}

/**
 * A reset as Clauto shows it everywhere: when it happens and how long until then, "14:30 · in 2h 10m"
 * ("Thu 09:00 · in 2d 3h" further out). `left` sets the countdown's precision; "–" without a time.
 */
export function resetAt(ts: number | null, now = Date.now(), left: (to: number, now: number) => string = countdownShort): string {
  if (!ts) return '–';
  return ts <= now ? 'now' : `${aheadTime(ts, now)} · in ${left(ts, now)}`;
}

/** The same for tight places: "14:30 · 2h 10m". */
export function resetTight(ts: number | null, now = Date.now(), left: (to: number, now: number) => string = countdownShort): string {
  if (!ts) return '–';
  return ts <= now ? 'now' : `${aheadTime(ts, now)} · ${left(ts, now)}`;
}

/** "1 run", "3 runs"; pass the plural for irregular words. */
export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

/** "claude-sonnet-5-5-20260101" → "Sonnet 5.5"; an alias like "opus" → "Opus". Other ids are shown as they are. */
export function modelName(id: string): string {
  const m = /^(?:claude-)?([a-z]+)(?:-(\d+(?:-\d{1,2})?))?(?:-\d{8})?(?:\[[^\]]*\])?$/i.exec(id);
  if (!m) return id;
  return m[1][0].toUpperCase() + m[1].slice(1) + (m[2] ? ` ${m[2].replace('-', '.')}` : '');
}
