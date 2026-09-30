import { app } from '../../lib/store.svelte.ts';

/** The newest line the run has logged since this page opened, as a short status ("→ Grep 'x' in src"). */
export function liveLine(id: number): string {
  const l = app.logs[id]?.at(-1);
  if (!l) return '';
  return l.kind === 'tool' ? `→ ${l.line}` : l.line;
}
