import { flushSync } from 'svelte';
import { motion } from './motion.svelte.ts';

/** Tiny hash router: #/, #/history, #/runs/12, #/projects/3, #/settings/limits … (+ optional ?a=b). */
export const route = $state({
  path: '/',
  parts: [] as string[],
  query: {} as Record<string, string>,
  /** Counts every navigation, including one to the hash we are already on. A page that scrolls to a
   *  section for a deep link reacts to this: the path alone doesn't change when the link is repeated. */
  nav: 0,
});

type Parsed = { path: string; parts: string[]; query: Record<string, string> };

/** What makes two addresses the same page: the sections of Settings (and its query) stay on one page, any other path is its own. */
export function routeKey(parts: string[]): string {
  return parts[0] === 'settings' ? 'settings' : `${parts[0] ?? ''}/${parts[1] ?? ''}`;
}

function parse(hash = location.hash): Parsed {
  const raw = hash.replace(/^#/, '') || '/';
  const [path, qs = ''] = raw.split('?');
  return { path: path || '/', parts: (path || '/').split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs)) };
}

function sync(bump = true) {
  const next = parse();
  const prevPage = route.parts[0];
  route.path = next.path;
  route.parts = next.parts;
  route.query = next.query;
  if (bump) route.nav++;
  committed = location.hash;
  return prevPage;
}

// ---- leaving a page with unsaved work ---------------------------------------------------------

/** Returns true to hold a navigation to `to` (the page has unsaved changes that it would lose). */
type Guard = (to: Parsed) => boolean;
const guards = new Set<Guard>();

/** The hash a held navigation was heading for; the shell shows a "Leave without saving?" dialog while it is set. */
export const held = $state<{ hash: string | null }>({ hash: null });

/** Register a guard for as long as a page is open. Returns the function that removes it. */
export function guardNavigation(guard: Guard): () => void {
  guards.add(guard);
  return () => guards.delete(guard);
}

let committed = location.hash;
// The next hashchange is the one "Leave anyway" asked for: don't hold it again.
let bypass = false;

/** Go ahead with the navigation the guard held. */
export function leaveAnyway() {
  const to = held.hash;
  held.hash = null;
  if (to === null || to === location.hash) return;
  bypass = true;
  location.hash = to;
}
/** Stay on the page. */
export function stay() {
  held.hash = null;
}

sync(false);
window.addEventListener('hashchange', () => {
  const skip = bypass;
  bypass = false;
  if (!skip && location.hash !== committed) {
    const to = parse();
    if ([...guards].some((g) => g(to))) {
      // Put the address back and ask first (a link, Back/Forward or go() all end up here).
      held.hash = location.hash;
      history.replaceState(history.state, '', committed || '#/');
      return;
    }
  }
  const leaving = routeKey(route.parts);
  const arriving = routeKey(parse().parts);
  const swap = () => {
    const prevPage = sync();
    // Moving between Settings sections (#/settings/<id>) keeps the scroll; the page scrolls to the section itself.
    if (!(prevPage === 'settings' && route.parts[0] === 'settings')) window.scrollTo({ top: 0 });
    // Apply the page change to the DOM now, inside a view transition's update callback, not on the next microtask.
    try {
      flushSync();
    } catch {
      // Navigated from inside an effect (flushSync can't nest): Svelte applies the change right after, just without the transition.
    }
  };
  // A different page: the old and new views cross-fade (styles/motion.css) while the new page's own entrance rises a few
  // pixels. The top bar and tab bar are kept out of the cross-fade (styles/motion.css), so they stay as they are.
  // Same page (a Settings section, a filter in the address): nothing to animate. Reduced motion, and browsers without
  // the API, swap at once.
  if (leaving !== arriving && !motion.reduced && typeof document.startViewTransition === 'function' && document.visibilityState === 'visible') {
    const t = document.startViewTransition(swap);
    // A skipped transition (a hidden tab, another one started) rejects these; the page has changed either way.
    t.ready.catch(() => {});
    t.updateCallbackDone.catch(() => {});
    t.finished.catch(() => {});
  } else swap();
});

/** Navigate. `replace` swaps the history entry instead of adding one; `silent` also leaves the page alone
 *  (no scroll, no `route.nav` bump) for URL changes that only mirror what is already on screen. */
export function go(path: string, opts: { replace?: boolean; silent?: boolean } = {}) {
  const hash = `#${path.startsWith('/') ? path : `/${path}`}`;
  if (opts.replace) {
    history.replaceState(history.state, '', hash);
    if (opts.silent) sync(false);
    else window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else if (location.hash === hash) {
    // Assigning the same hash fires nothing; let listeners know the link was followed again.
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = hash;
}

/** Update the query part of the current route (null/'' removes a key). Replaces the history entry. */
export function setQuery(q: Record<string, string | null | undefined>) {
  const next = { ...route.query };
  for (const [k, v] of Object.entries(q)) {
    if (v === null || v === undefined || v === '') delete next[k];
    else next[k] = v;
  }
  const qs = new URLSearchParams(next).toString();
  go(`${route.path}${qs ? `?${qs}` : ''}`, { replace: true });
}
