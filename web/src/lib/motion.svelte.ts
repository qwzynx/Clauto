/** Reduced motion follows the OS setting. CSS handles itself (styles/motion.css);
 *  JS tweens and Svelte transitions pass their duration through dur(). */
const mq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

export const motion = $state({ reduced: mq?.matches ?? false });

function apply() {
  if (typeof document !== 'undefined') {
    if (motion.reduced) document.documentElement.dataset.motion = 'reduce';
    else delete document.documentElement.dataset.motion;
  }
}
mq?.addEventListener('change', (e) => {
  motion.reduced = e.matches;
  apply();
});
apply();

/** A duration in ms, or 0 when motion is reduced. */
export function dur(ms: number): number {
  return motion.reduced ? 0 : ms;
}

/** An opacity-only duration: kept (capped at 150ms) when motion is reduced. */
export function fadeDur(ms: number): number {
  return motion.reduced ? Math.min(ms, 150) : ms;
}

/** Motion tokens in ms, for JS (mirror of styles/motion.css). */
export const DUR = { d1: 80, d2: 140, d3: 220, d4: 320, data: 700, draw: 900, wash: 1600 } as const;
