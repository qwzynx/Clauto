import type { Provider } from '../../../../shared/types.ts';

/** Cross-component state between the composer and the Now panel (gauge ghost) and across remounts. */
export const composerState = $state({
  /** The window range (% of the usage window) the typed prompt would use on its provider's account; mirrored as a ghost on that gauge. */
  estimate: null as { lo: number; hi: number; provider: Provider } | null,
  /** The prompt run whose output the composer shows, with when it was sent (so elapsed survives a remount). */
  run: null as { id: number; startedAt: number } | null,
});
