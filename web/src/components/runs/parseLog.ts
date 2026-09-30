import type { LogLine } from '../../lib/store.svelte.ts';

/** The stored log is one string: tool/info/error lines carry a "[kind] " prefix, text lines none. */
export function parseLog(log: string): LogLine[] {
  if (!log) return [];
  return log
    .replace(/\n$/, '')
    .split('\n')
    .map((l): LogLine => {
      const m = /^\[(tool|info|error)\] ?(.*)$/.exec(l);
      return m ? { kind: m[1] as LogLine['kind'], line: m[2] } : { kind: 'text', line: l };
    });
}
