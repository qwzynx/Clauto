// App-shell cache so Clauto opens like an app. API calls always go to the network.
// Bump the version when what is cached here changes; activate drops every older cache.
const CACHE = 'clauto-v4';
const SHELL = ['/', '/icon.svg', '/manifest.webmanifest'];
// Files that never change under the same name: Vite hashes everything in /assets/, icons and the manifest are fixed.
const STATIC = new Set(['/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/badge-96.png', '/manifest.webmanifest']);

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

// --- The live status notification ---
// The server pushes a LiveStatus (shared/types.ts) when it changes and every minute; this writes it as one
// notification, replaced in place. Collapsed it reads the average usage and autopilot's state; expanded, every
// account's usage with when it resets, and what autopilot is doing.

const TAG = 'clauto-status';

const MODE = { off: 'off', idle: 'idle', waiting: 'waiting', working: 'working', pausing: 'finishing up', paused: 'paused' };

/** "14:30"; with the weekday when it is further than 20 hours out: "Thu 09:00". In the phone's own time zone. */
function when(ts, now) {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return ts - now < 20 * 3600_000 ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** "2h 10m", "45m", "2d 3h", "<1m". */
function left(ts, now) {
  const m = Math.max(0, Math.floor((ts - now) / 60_000));
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** "14:30 · in 2h 10m": when it happens and how long until then, as every reset in Clauto reads. */
const at = (ts, now) => (ts > now ? `${when(ts, now)} · in ${left(ts, now)}` : 'now');
const pct = (v) => (v === null || v === undefined ? '–' : `${Math.round(v)}%`);
const since = (ts, now) => left(now + (now - ts), now);

function usageLines(p, now) {
  if (p.limitedUntil && p.limitedUntil > now) return [`${p.name} limit hit · back ${at(p.limitedUntil, now)}`];
  const lines = [
    `${p.name} ${pct(p.window.usedPct)} · ${p.window.resetsAt && p.window.resetsAt > now ? `resets ${at(p.window.resetsAt, now)}` : 'no active window'}`,
    `${p.name} week ${pct(p.week.usedPct)}${p.week.resetsAt && p.week.resetsAt > now ? ` · resets ${at(p.week.resetsAt, now)}` : ''}`,
  ];
  if (p.error) lines.push(`${p.name}: ${p.error}`);
  return lines;
}

const cards = (n) => (n === 1 ? '1 card' : `${n} cards`);

/** The one line that shows collapsed, under the title. */
function headline(a) {
  if (a.task && (a.mode === 'working' || a.mode === 'pausing')) return a.task.project ? `${a.task.title} · ${a.task.project}` : a.task.title;
  if (a.mode === 'waiting') return a.reason || 'Waiting';
  if (a.mode === 'paused') return a.task ? `Paused: ${a.task.title}` : 'Paused';
  if (a.mode === 'idle') return a.queued ? `${cards(a.queued)} in This week` : 'Nothing in This week';
  return a.queued ? `Off · ${cards(a.queued)} in This week` : 'Off';
}

function autopilotLines(a, now) {
  const lines = [];
  if (a.task && (a.mode === 'working' || a.mode === 'pausing')) {
    lines.push(`Autopilot ${MODE[a.mode]} for ${since(a.task.startedAt, now)}${a.task.pick ? ` on ${a.task.pick}` : ''}`);
    if (a.task.step) lines.push(`Step: ${a.task.step}`);
    if (a.mode === 'pausing' && a.reason) lines.push(a.reason);
  } else {
    // Waiting and paused already say why in the headline.
    const why = a.mode !== 'waiting' && a.mode !== 'paused' && a.reason && !['stopped', 'starting'].includes(a.reason) ? `: ${a.reason}` : '';
    lines.push(`Autopilot ${MODE[a.mode]}${why}`);
  }
  if (a.nextWakeAt && a.nextWakeAt > now && (a.mode === 'waiting' || a.mode === 'idle')) lines.push(`Next check ${at(a.nextWakeAt, now)}`);
  lines.push(`${cards(a.queued)} left in This week`);
  return lines;
}

/** Two buttons (what Android shows): pause or start autopilot, and stop after the task or read the usage again. */
function actions(a) {
  const on = a.mode === 'idle' || a.mode === 'waiting' || a.mode === 'working';
  const first = on ? { action: 'pause', title: 'Pause' } : { action: 'start', title: a.mode === 'paused' ? 'Resume' : a.mode === 'pausing' ? 'Keep going' : 'Start' };
  const second = a.mode === 'working' ? { action: 'pause-after', title: 'Stop after task' } : { action: 'refresh', title: 'Refresh' };
  return [first, second];
}

function show(s, note) {
  const now = Date.now();
  const a = s.autopilot;
  const body = [headline(a), ...(note ? [note] : []), '', ...s.providers.flatMap((p) => usageLines(p, now)), '', ...autopilotLines(a, now)].join('\n');
  return self.registration.showNotification(`Usage ${pct(s.avg)} · Autopilot ${MODE[a.mode]}`, {
    tag: TAG,
    body,
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    timestamp: s.at,
    silent: true,
    renotify: false,
    data: s,
    actions: actions(a),
  });
}

/** The status shown now, if any: a late push never replaces a newer one. */
async function current() {
  const [n] = await self.registration.getNotifications({ tag: TAG });
  return n?.data ?? null;
}

self.addEventListener('push', (e) => {
  let s = null;
  try {
    s = e.data?.json() ?? null;
  } catch {
    // shown below as the last status
  }
  e.waitUntil(current().then((shown) => {
    const latest = shown && (!s || shown.at > s.at) ? shown : s;
    // A push must show something; one that can't be read leaves the last status up.
    return latest ? show(latest) : self.registration.showNotification('Clauto', { tag: TAG, body: 'Live status', icon: '/icon-192.png', badge: '/badge-96.png', silent: true });
  }));
});

const post = (path, body) =>
  fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' }).then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Clauto answered ${r.status}`);
    return r.json();
  });

async function act(action, shown) {
  try {
    if (action === 'refresh') return await show(await post('/api/push/refresh', {}));
    if (!['start', 'pause', 'pause-after'].includes(action)) return;
    await post('/api/autopilot', { action });
    const r = await fetch('/api/push/status', { credentials: 'same-origin' });
    return await show(r.ok ? await r.json() : shown);
  } catch (err) {
    // Off the tailnet, or Clauto isn't running: say so and leave the last status up.
    if (shown) return show(shown, `Couldn't reach Clauto (${err?.message || 'offline'})`);
  }
}

async function openApp() {
  const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const win = open.find((c) => new URL(c.url).origin === location.origin);
  return win ? win.focus() : self.clients.openWindow('/');
}

self.addEventListener('notificationclick', (e) => {
  if (e.notification.tag !== TAG) return;
  // A tap opens Clauto and leaves the status up; a button acts and redraws it.
  e.waitUntil(e.action ? act(e.action, e.notification.data) : openApp());
});

const keyBytes = (b64u) => Uint8Array.from(atob(b64u.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

// The browser renewed the subscription: tell Clauto the new one, so the status keeps coming.
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const { publicKey } = await fetch('/api/push/key', { credentials: 'same-origin' }).then((r) => r.json());
    const sub = e.newSubscription ?? (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
    await post('/api/push/subscribe', { subscription: sub.toJSON() });
    if (e.oldSubscription) await post('/api/push/unsubscribe', { endpoint: e.oldSubscription.endpoint }).catch(() => {});
  })());
});
