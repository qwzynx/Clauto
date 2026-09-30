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

export function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function dateTime(ts: number): string {
  return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
