/** Reduced motion: the person's choice in Settings › Accessibility (system / reduce / full), else the OS setting.
 *  CSS handles itself (styles/motion.css, via data-motion on <html>, which lib/a11y.svelte.ts keeps);
 *  JS tweens and Svelte transitions pass their duration through dur(). */
import { a11y } from './a11y.svelte.ts';

const mq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const os = $state({ reduced: mq?.matches ?? false });
mq?.addEventListener('change', (e) => (os.reduced = e.matches));

export const motion = {
  get reduced(): boolean {
    return a11y.motion === 'reduce' || (a11y.motion === 'system' && os.reduced);
  },
};

/** A duration in ms, or 0 when motion is reduced. */
export function dur(ms: number): number {
  return motion.reduced ? 0 : ms;
}

/** An opacity-only duration: kept (capped at 150ms) when motion is reduced. */
export function fadeDur(ms: number): number {
  return motion.reduced ? Math.min(ms, 150) : ms;
}

const introduced = new Set<string>();
/** True the first time `key` is asked for in this session, false after: the `.rise` entrance is for a page's first
 *  paint, so call this once while the component is created, not from anything that re-runs on updates. */
export function firstPaint(key: string): boolean {
  if (introduced.has(key)) return false;
  introduced.add(key);
  return true;
}

/** Motion tokens in ms, for JS (mirror of styles/motion.css). */
export const DUR = { d1: 80, d2: 140, d3: 220, d4: 320, data: 700, draw: 900, wash: 1600 } as const;
