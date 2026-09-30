import type { RunSummary } from '../../../../shared/types.ts';

export type Fit = { glyph: '✓' | '↑' | '↓'; ok: boolean; text: string };

/** Did the run land inside its estimate? ✓ in range, ↑ above, ↓ below; null without both numbers. */
export function fitOf(r: Pick<RunSummary, 'actualWindow' | 'estimate'>): Fit | null {
  const w = r.estimate?.window;
  if (r.actualWindow === null || r.actualWindow === undefined || !w) return null;
  if (r.actualWindow > w.hi) return { glyph: '↑', ok: false, text: 'Above the estimate' };
  if (r.actualWindow < w.lo) return { glyph: '↓', ok: false, text: 'Below the estimate' };
  return { glyph: '✓', ok: true, text: 'Within the estimate' };
}

/** First non-empty line of a prompt. */
export function firstLine(prompt: string): string {
  return prompt.split('\n').find((l) => l.trim())?.trim() ?? '(empty prompt)';
}
