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
// notification, replaced in place. Collapsed it reads the average usage, autopilot's state and each account's use;
// expanded, when each account resets, and what autopilot is doing.

const TAG = 'clauto-status';

const MODE = { off: 'off', idle: 'idle', waiting: 'waiting', working: 'working', pausing: 'finishing', paused: 'paused' };

/** "5:50 PM" or "17:50"; with the weekday when it is further than 20 hours out: "Thu 9:00 AM". In the phone's own time zone. */
function when(ts, now) {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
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

/** "5:50 PM · in 2h 10m": when it happens and how long until then, as every reset in Clauto reads. */
const at = (ts, now) => (ts > now ? `${when(ts, now)} · in ${left(ts, now)}` : 'now');
const pct = (v) => (v === null || v === undefined ? '–' : `${Math.round(v)}%`);
const since = (ts, now) => left(now + (now - ts), now);
const limited = (p, now) => !!p.limitedUntil && p.limitedUntil > now;
const cards = (n) => (n === 1 ? '1 card' : `${n} cards`);

// Android shows the title and the first line of the text until the notification is expanded, each on one line,
// so every line is kept short enough to fit on its own and the first one says the most in the fewest words.

/** The line that shows collapsed: each account's 5-hour use, "Claude 37% · Codex 13%". */
const headline = (s, now) => s.providers.map((p) => (limited(p, now) ? `${p.name} limit hit` : `${p.name} ${pct(p.window.usedPct)}`)).join(' · ');

function usageLines(p, now) {
  const lines = [
    limited(p, now)
      ? `${p.name} limit hit, back ${at(p.limitedUntil, now)}`
      : `${p.name} ${pct(p.window.usedPct)} · ${p.window.resetsAt && p.window.resetsAt > now ? `resets ${at(p.window.resetsAt, now)}` : p.nextWindow ? `next window ${at(p.nextWindow.at, now)}` : 'no active window'}`,
    `   week ${pct(p.week.usedPct)}${p.week.resetsAt && p.week.resetsAt > now ? ` · ${at(p.week.resetsAt, now)}` : ''}`,
  ];
  if (p.error) lines.push(`   ${p.error}`);
  return lines;
}

function autopilotLines(a, now) {
  const lines = [];
  // Simple mode has no autopilot to report on: only a card you ran yourself, while it runs.
  if (a.simple) {
    if (!a.task || (a.mode !== 'working' && a.mode !== 'pausing')) return lines;
    const where = [a.task.project, a.task.step].filter(Boolean).join(' · ');
    return [`Running ${since(a.task.startedAt, now)}${a.task.pick ? ` · ${a.task.pick}` : ''}`, a.task.title, ...(where ? [where] : [])];
  }
  const name = MODE[a.mode][0].toUpperCase() + MODE[a.mode].slice(1);
  if (a.task && (a.mode === 'working' || a.mode === 'pausing')) {
    lines.push(`${name} ${since(a.task.startedAt, now)}${a.task.pick ? ` · ${a.task.pick}` : ''}`, a.task.title);
    const where = [a.task.project, a.task.step].filter(Boolean).join(' · ');
    if (where) lines.push(where);
  } else if (a.mode === 'waiting' || a.mode === 'idle') {
    lines.push(a.nextWakeAt && a.nextWakeAt > now ? `${name} · next check ${at(a.nextWakeAt, now)}` : name);
    if (a.reason && !['stopped', 'starting'].includes(a.reason)) lines.push(a.reason);
  } else {
    lines.push(a.mode === 'paused' && a.task ? `${name}: ${a.task.title}` : name);
  }
  // What it takes on next, unless it is busy with (or holding) a card of its own.
  if (a.next && !a.task) lines.push(`Next: ${a.next}`);
  lines.push(`${cards(a.queued)} in This week`);
  return lines;
}

/** Two buttons (what Android shows): pause or start autopilot, and stop after the task or read the usage again. */
function actions(a) {
  if (a.simple) return [{ action: 'refresh', title: 'Refresh' }];
  const on = a.mode === 'idle' || a.mode === 'waiting' || a.mode === 'working';
  const first = on ? { action: 'pause', title: 'Pause' } : { action: 'start', title: a.mode === 'paused' ? 'Resume' : a.mode === 'pausing' ? 'Keep going' : 'Start' };
  const second = a.mode === 'working' ? { action: 'pause-after', title: 'Stop after task' } : { action: 'refresh', title: 'Refresh' };
  return [first, second];
}

/**
 * Draws the status. An alert goes on top (collapsed, its title is the line that shows) and the phone buzzes once
 * for each new one; every other update is silent. `prev` is the status shown before, to tell a new alert from one
 * already announced.
 */
function show(s, note, prev) {
  const now = Date.now();
  const a = s.autopilot;
  const top = s.offline ? [`Since ${when(s.at, now)} · last status below`] : s.alert ? [s.alert.title, ...(s.alert.body ? [s.alert.body] : [])] : [headline(s, now)];
  const ap = autopilotLines(a, now);
  const body = [...top, ...(note ? [note] : []), '', ...s.providers.flatMap((p) => usageLines(p, now)), ...(ap.length ? ['', ...ap] : [])].join('\n');
  const fresh = !!s.alert && s.alert.at !== prev?.alert?.at;
  // No large icon: on Android it takes the right of the notification, and the text needs the width.
  const title = a.simple ? `${pct(s.avg)} used${ap.length ? ' · running a card' : ''}` : `${pct(s.avg)} used · Autopilot ${MODE[a.mode]}`;
  return self.registration.showNotification(s.offline ? 'Clauto is offline' : title, {
    tag: TAG,
    body,
    badge: '/badge-96.png',
    timestamp: s.at,
    silent: !fresh,
    renotify: fresh,
    ...(fresh ? { vibrate: [80, 60, 80] } : {}),
    data: s,
    // Offline, autopilot can't be reached; Refresh says so, and works again once Clauto is back.
    actions: s.offline ? [{ action: 'refresh', title: 'Refresh' }] : actions(a),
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
    return latest ? show(latest, undefined, shown) : self.registration.showNotification('Clauto', { tag: TAG, body: 'Live status', badge: '/badge-96.png', silent: true });
  }));
});

const post = (path, body) =>
  fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' }).then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Clauto answered ${r.status}`);
    return r.json();
  });

async function act(action, shown) {
  // The status the server answers with has no alert: the one on top stays for its 10 minutes, without buzzing again.
  const redraw = (s) => show({ ...s, alert: shown?.alert && Date.now() - shown.alert.at < 10 * 60_000 ? shown.alert : null }, undefined, shown);
  try {
    if (action === 'refresh') return await redraw(await post('/api/push/refresh', {}));
    if (!['start', 'pause', 'pause-after'].includes(action)) return;
    await post('/api/autopilot', { action });
    const r = await fetch('/api/push/status', { credentials: 'same-origin' });
    return await (r.ok ? redraw(await r.json()) : show(shown, undefined, shown));
  } catch (err) {
    // Off the tailnet, or Clauto isn't running: say so and leave the last status up.
    if (shown) return show(shown, `Couldn't reach Clauto (${err?.message || 'offline'})`, shown);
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
