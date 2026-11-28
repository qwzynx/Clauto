/** The query parameter a fresh load carries, removed again as the page starts (main.ts). */
export const FRESH_PARAM = 'fresh';

/**
 * Load the page again from the server, for the build an update just installed. A plain reload may be answered by
 * the browser's cache or an older service worker; a URL neither has seen can only come from the server.
 */
export function reloadFresh() {
  location.replace(`${location.pathname}?${FRESH_PARAM}=${Date.now()}${location.hash}`);
}

/** The script a page starts from: its build's own name (`/assets/index-<hash>.js`), or null under the dev server. */
const entryOf = (html: string) => /<script[^>]*type="module"[^>]*src="(\/assets\/[^"]+)"/.exec(html)?.[1] ?? null;

/**
 * Calls `onNew` once the server serves another build than the one this page runs. A rebuild alone (`npm run build`)
 * doesn't restart the server, so a page that only reloads after a restart would keep the old build. Under the dev
 * server there is nothing to watch: Vite reloads the page itself. Returns the function that stops watching.
 */
export function watchBuild(onNew: () => void, everyMs = 60_000): () => void {
  const mine = document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src') ?? null;
  if (!mine) return () => {};
  let done = false;
  const t = setInterval(async () => {
    try {
      const res = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
      const served = res.ok ? entryOf(await res.text()) : null;
      if (served && served !== mine && !done) {
        done = true;
        clearInterval(t);
        onNew();
      }
    } catch {
      // the server is down or restarting: the next check, or its new instance, will tell
    }
  }, everyMs);
  return () => clearInterval(t);
}
