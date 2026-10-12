/** The query parameter a fresh load carries, removed again as the page starts (main.ts). */
export const FRESH_PARAM = 'fresh';

/**
 * Load the page again from the server, for the build an update just installed. A plain reload may be answered by
 * the browser's cache or an older service worker; a URL neither has seen can only come from the server.
 */
export function reloadFresh() {
  location.replace(`${location.pathname}?${FRESH_PARAM}=${Date.now()}${location.hash}`);
}
