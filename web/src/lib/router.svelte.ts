/** Tiny hash router: #/, #/history, #/runs/12, #/projects/3, #/settings/limits … (+ optional ?a=b). */
export const route = $state({ path: '/', parts: [] as string[], query: {} as Record<string, string> });

function parse() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs = ''] = raw.split('?');
  return { path: path || '/', parts: (path || '/').split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs)) };
}

function sync() {
  const next = parse();
  const prevPage = route.parts[0];
  route.path = next.path;
  route.parts = next.parts;
  route.query = next.query;
  return prevPage;
}

sync();
window.addEventListener('hashchange', () => {
  const prevPage = sync();
  // Moving between Settings sections (#/settings/<id>) keeps the scroll; the page scrolls to the section itself.
  if (!(prevPage === 'settings' && route.parts[0] === 'settings')) window.scrollTo({ top: 0 });
});

/** Navigate. `replace` swaps the history entry instead of adding one. */
export function go(path: string, opts: { replace?: boolean } = {}) {
  const hash = `#${path.startsWith('/') ? path : `/${path}`}`;
  if (opts.replace) {
    history.replaceState(history.state, '', hash);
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
