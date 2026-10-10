// The desktop widget's colour for how much of a limit is used: green with plenty left, then amber,
// orange and red as it nears 100%, blended smoothly between those. Built from the theme's status
// colours, so it follows light, dark and the colour-blind palette.

/** % used → colour token, for what is drawn (rings, bars). */
const FILL: [number, string][] = [
  [0, '--good'],
  [50, '--good'],
  [70, '--warning'],
  [85, '--limit'],
  [95, '--critical'],
];
/** The same for text, from the darker (in dark mode lighter) tokens that read on the panel. */
const INK: [number, string][] = [
  [0, '--good-ink'],
  [50, '--good-ink'],
  [70, '--warning-ink'],
  [95, '--critical-ink'],
];

function along(stops: [number, string][], pct: number): string {
  const v = Math.max(0, Math.min(100, pct));
  for (let i = 1; i < stops.length; i++) {
    const [b, to] = stops[i];
    if (v > b) continue;
    const [a, from] = stops[i - 1];
    if (from === to) return `var(${to})`;
    const k = Math.round(((v - a) / (b - a)) * 100);
    return `color-mix(in oklab, var(${to}) ${k}%, var(${from}))`;
  }
  return `var(${stops[stops.length - 1][1]})`;
}

/** How close to the limit `pct` (0..100) is, as a colour; grey without a reading. */
export const heat = (pct: number | null) => (pct === null || !Number.isFinite(pct) ? 'var(--neutral)' : along(FILL, pct));
export const heatInk = (pct: number | null) => (pct === null || !Number.isFinite(pct) ? 'var(--ink-3)' : along(INK, pct));
