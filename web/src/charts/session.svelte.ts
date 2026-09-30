import { persisted } from '../lib/prefs.svelte.ts';

/** Charts draw once per session: set when a chart has had its first reveal. */
export const drawn = { usage: false, estimates: false, cards: false };

/** Which charts show their table view (persisted: clauto.ui.chartTables). */
const tables = persisted<Record<string, boolean>>('clauto.ui.chartTables', {});
export const chartTable = {
  get: (k: 'usage' | 'estimates' | 'cards') => !!tables.value[k],
  set: (k: 'usage' | 'estimates' | 'cards', v: boolean) => (tables.value = { ...tables.value, [k]: v }),
};
