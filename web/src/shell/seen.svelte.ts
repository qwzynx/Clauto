/** "New on History": the newest board event id the person has seen there (clauto.ui.seenEvent). */
import { app } from '../lib/store.svelte.ts';
import { readPref, writePref } from '../lib/prefs.svelte.ts';
import { route } from '../lib/router.svelte.ts';

const KEY = 'clauto.ui.seenEvent';
const seen = $state({ id: readPref<number>(KEY, 0) });

export function newestEventId(): number {
  return app.recentEvents.reduce((m, e) => Math.max(m, e.id), 0);
}

/** True when a board event is newer than the last one seen on History. */
export function hasUnseenEvents(): boolean {
  return newestEventId() > seen.id;
}

/** Call from an effect: while History is open, everything is seen. */
export function trackSeen() {
  if (route.parts[0] !== 'history' || route.query.view === 'runs') return;
  const n = newestEventId();
  if (n > seen.id) {
    seen.id = n;
    writePref(KEY, n);
  }
}
