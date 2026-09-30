/** Cross-component state between the composer and the Now panel (gauge ghost) and across remounts. */
export const composerState = $state({
  /** The window range (% of the 5h window) the typed prompt would use; mirrored as a ghost on the gauge. */
  estimate: null as { lo: number; hi: number } | null,
  /** The prompt run whose output the composer shows, with when it was sent (so elapsed survives a remount). */
  run: null as { id: number; startedAt: number } | null,
});
