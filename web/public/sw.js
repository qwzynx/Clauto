// App-shell cache so Clauto opens like an app. API calls always go to the network.
// Bump the version when what is cached here changes; activate drops every older cache.
const CACHE = 'clauto-v3';
const SHELL = ['/', '/icon.svg', '/manifest.webmanifest'];
// Files that never change under the same name: Vite hashes everything in /assets/, icons and the manifest are fixed.
const STATIC = new Set(['/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/manifest.webmanifest']);

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

/** Keep a copy only of a plain 200 for this site: never an error page, a redirect or a partial response. */
function remember(key, res) {
  if (res.status === 200 && res.type === 'basic' && !res.redirected) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(key, copy));
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    // Every page is the same app shell. Network first so an update shows up at once, the cached shell when offline.
    // Past the browser's own cache too, which may still hold the page from before an update.
    const html = (res) => (res.headers.get('content-type') ?? '').includes('text/html');
    e.respondWith(fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then((res) => (html(res) ? remember('/', res) : res)).catch(() => caches.match('/').then((r) => r || Response.error())));
    return;
  }
  if (url.pathname.startsWith('/assets/') || STATIC.has(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => remember(req, res))));
  }
  // anything else goes straight to the network, uncached
});
