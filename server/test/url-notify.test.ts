// Notifications sent to a URL (server/src/urlNotify.ts): ntfy's JSON publish, a plain webhook, retries, and the routes.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppState, LiveStatus } from '../../shared/types.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-urlnotify-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_NO_DESKTOP = '1';
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.CLAUTO_CODEX_BIN = join(root, 'no-codex');
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });

const { createApp } = await import('../src/app.ts');
const { Db } = await import('../src/db.ts');
const { UrlNotifier, splitNtfy, urlProblem } = await import('../src/urlNotify.ts');
const { statusText } = await import('../src/ntfyStatus.ts');

let n = 0;
const db = () => new Db(join(root, `u${++n}.db`));

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** A stand-in server: answers each request with the next status in `statuses` (200 once they run out). */
function server(statuses: (number | 'down')[] = []) {
  const sent: Sent[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : {} });
    const s = statuses.shift() ?? 200;
    if (s === 'down') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    return new Response(s === 200 ? '{"id":"x"}' : '{"error":"nope"}', { status: s });
  }) as unknown as typeof globalThis.fetch;
  return { sent, fetch };
}

const notice = { kind: 'testing' as const, title: 'Ready in Testing: Fix login…', body: 'Shop · Fixed it · 4%', lines: ['Fixed it', '1 commit on clauto/fix-login', 'Used 4%'], project: 'Shop', path: '/projects/3' };

test('ntfy addresses split into server and topic, and bad ones are refused', () => {
  assert.deepEqual(splitNtfy('http://localhost:8090/clauto'), { server: 'http://localhost:8090/', topic: 'clauto' });
  assert.deepEqual(splitNtfy('https://example.com/ntfy/my_topic-1/'), { server: 'https://example.com/ntfy/', topic: 'my_topic-1' });
  assert.equal(splitNtfy('http://localhost:8090/'), null);
  assert.equal(urlProblem('http://localhost:8090/', 'ntfy') !== null, true);
  assert.equal(urlProblem('http://localhost:8090/', 'json'), null, 'a webhook needs no topic');
  assert.match(urlProblem('ftp://x/y', 'ntfy')!, /http/);
  assert.match(urlProblem('http://me:pw@localhost/t', 'ntfy')!, /token/);
  assert.match(urlProblem('localhost/t', 'ntfy')!, /full address/);
});

test('ntfy gets a JSON publish with priority, tags, a tap that opens Clauto, and the token', async () => {
  const s = server();
  const u = new UrlNotifier(db(), { fetch: s.fetch, secureUrl: async () => 'https://pc.tail1.ts.net' });
  u.set({ url: 'http://localhost:8090/clauto', token: 'tk_abc', on: true });
  u.send(notice);
  await u.flush();
  assert.equal(s.sent.length, 1);
  const [r] = s.sent;
  assert.equal(r.url, 'http://localhost:8090/', 'published to the server, the topic in the body');
  assert.equal(r.headers.authorization, 'Bearer tk_abc');
  assert.equal(r.body.topic, 'clauto');
  assert.equal(r.body.title, 'Ready in Testing: Fix login…');
  assert.equal(r.body.message, 'Fixed it\n1 commit on clauto/fix-login\nUsed 4%');
  assert.equal(r.body.priority, 3);
  assert.deepEqual(r.body.tags, ['test_tube', 'Shop']);
  assert.equal(r.body.click, 'https://pc.tail1.ts.net/#/projects/3');
  assert.equal(r.body.icon, 'https://pc.tail1.ts.net/icon-192.png');
  assert.deepEqual(r.body.actions, [{ action: 'view', label: 'Review', url: 'https://pc.tail1.ts.net/#/projects/3', clear: true }]);
  assert.deepEqual(u.view().last && { ok: u.view().last!.ok, error: u.view().last!.error }, { ok: true, error: null });
});

test('a usage alert brings its own emoji, priority and tags, and its event reaches a webhook', async () => {
  const s = server();
  const u = new UrlNotifier(db(), { fetch: s.fetch, secureUrl: async () => null });
  const usage = { kind: 'usage' as const, title: "Claude's 5-hour window reset", body: 'A fresh window starts.', emoji: 'arrows_counterclockwise', priority: 4, tags: ['Claude'], event: 'reset', path: '/' };
  u.set({ url: 'http://localhost:8090/clauto', on: true });
  u.send(usage);
  await u.flush();
  assert.deepEqual(s.sent[0].body.tags, ['arrows_counterclockwise', 'Claude']);
  assert.equal(s.sent[0].body.priority, 4);
  u.set({ url: 'https://hooks.example.com/in', format: 'json' });
  u.send(usage);
  await u.flush();
  assert.equal(s.sent[1].body.kind, 'usage');
  assert.equal(s.sent[1].body.event, 'reset');
  assert.equal(s.sent[1].body.priority, 4);
});

test('without a secure address or a link override, nothing to tap; an override wins', async () => {
  const s = server();
  const u = new UrlNotifier(db(), { fetch: s.fetch });
  u.set({ url: 'http://localhost:8090/clauto', on: true });
  u.send({ kind: 'blocked', title: 'Blocked: X', body: 'why' });
  await u.flush();
  assert.equal(s.sent[0].body.click, undefined);
  assert.equal(s.sent[0].body.priority, 4);
  assert.equal(s.sent[0].body.message, 'why');
  u.set({ linkBase: 'http://100.64.0.1:4711/' });
  u.send({ kind: 'blocked', title: 'Blocked: X', body: 'why', path: '/projects/1' });
  await u.flush();
  assert.equal(s.sent[1].body.click, 'http://100.64.0.1:4711/#/projects/1');
  assert.equal(u.view().linkUsed, 'http://100.64.0.1:4711');
});

test('the webhook format posts plain JSON to the address as given', async () => {
  const s = server();
  const u = new UrlNotifier(db(), { fetch: s.fetch, now: () => 1000 });
  u.set({ url: 'https://hooks.example.test/in/abc', format: 'json', on: true });
  u.send(notice);
  await u.flush();
  assert.equal(s.sent[0].url, 'https://hooks.example.test/in/abc');
  assert.equal(s.sent[0].headers.authorization, undefined);
  assert.deepEqual(s.sent[0].body, { source: 'clauto', kind: 'testing', priority: 3, title: notice.title, body: notice.body, text: notice.lines.join('\n'), project: 'Shop', url: null, at: 1000 });
});

test('off, nothing is sent; a failure that may pass is retried, one that will not is not', async () => {
  const s = server(['down', 503, 401]);
  const waits: number[] = [];
  const u = new UrlNotifier(db(), { fetch: s.fetch, sleep: async (ms) => void waits.push(ms) });
  u.set({ url: 'http://localhost:8090/clauto' });
  u.send(notice);
  await u.flush();
  assert.equal(s.sent.length, 0, 'the channel is off');
  u.set({ on: true });
  u.send(notice);
  await u.flush();
  assert.equal(s.sent.length, 3, 'refused connection, then 503, then 401 which ends it');
  assert.deepEqual(waits, [3_000, 15_000]);
  assert.equal(u.view().last?.ok, false);
  assert.match(u.view().last!.error!, /Not allowed: nope\. Check the access token/);
});

test('a test goes out with the channel off and says what went wrong', async () => {
  const s = server(['down']);
  const u = new UrlNotifier(db(), { fetch: s.fetch });
  assert.deepEqual(await u.test(), { ok: false, error: 'Add the address first.' });
  u.set({ url: 'http://localhost:8090/clauto' });
  assert.deepEqual(await u.test(), { ok: false, error: 'Nothing is listening at that address' });
  assert.equal(s.sent.length, 1, 'a test is not retried');
  assert.deepEqual(await u.test(), { ok: true, error: null });
});

test('the address and token never reach the page, and only this computer or the tailnet may set them', async () => {
  const s = server();
  const inst = createApp({ db: db(), notifyFetch: s.fetch, tailscale: { status: async () => ({ state: 'ready', url: 'https://pc.tail1.ts.net', funnel: false }) } as never });
  try {
    const req = (path: string, method: string, json?: unknown, addr = '127.0.0.1') =>
      inst.app.request(path, { method, headers: { 'content-type': 'application/json' }, body: json === undefined ? undefined : JSON.stringify(json) }, { incoming: { socket: { remoteAddress: addr } } });
    assert.equal((await req('/api/notify/url', 'PUT', { url: 'http://localhost:8090/' })).status, 400);
    assert.equal((await req('/api/notify/url', 'PUT', { on: true })).status, 400, 'no address yet');
    const ok = await req('/api/notify/url', 'PUT', { url: 'http://localhost:8090/secret-topic', token: 'tk_abc', on: true });
    assert.equal(ok.status, 200);
    const state = (await (await req('/api/state', 'GET')).json()) as AppState;
    assert.equal(state.urlNotify.on, true);
    assert.equal(state.urlNotify.target, 'http://localhost:8090/se…ic');
    assert.equal(state.urlNotify.hasToken, true);
    assert.doesNotMatch(JSON.stringify(state), /secret-topic|tk_abc/);
    assert.notEqual((await req('/api/notify/url', 'PUT', { on: false }, '192.168.1.40')).status, 200, 'a LAN device cannot change it');
    assert.notEqual((await req('/api/notify/url/test', 'POST', {}, '192.168.1.40')).status, 200);

    // Events that are switched on go out; others stay in the app.
    inst.notifier.send('blocked', 'Blocked: A', 'Shop · why', { project: 'Shop', path: '/projects/1', lines: ['why'] });
    inst.notifier.send('info', 'Small news', '');
    inst.notifier.security('Terminal opened on phone', 'A shell…');
    await inst.notifier.url!.flush();
    assert.deepEqual(s.sent.map((r) => r.body.title), ['Blocked: A', 'Terminal opened on phone']);
    assert.equal(s.sent[0].body.click, 'https://pc.tail1.ts.net/#/projects/1');
    assert.deepEqual(s.sent[1].body.tags, ['lock']);

    const t = await req('/api/notify/url/test', 'POST', {});
    assert.deepEqual(await t.json(), { ok: true, error: null });
    assert.equal(s.sent.at(-1)!.body.title, 'Clauto can reach you here');
  } finally {
    inst.close();
  }
});

const H = 3600_000;
const T0 = Date.UTC(2026, 10, 14, 12, 0);
/** Clock times as "HH:MM" UTC, so the text doesn't depend on where the tests run. */
const clock = { now: T0, time: (ts: number) => new Date(ts).toISOString().slice(11, 16), day: (ts: number) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ts).getUTCDay()] };
function status(o: Partial<LiveStatus['autopilot']> = {}, extra: Partial<LiveStatus> = {}): LiveStatus {
  return {
    at: T0,
    avg: 37.4,
    providers: [
      { provider: 'claude', name: 'Claude', window: { usedPct: 37.4, resetsAt: T0 + 2 * H } as never, week: { usedPct: 52, resetsAt: T0 + 50 * H } as never, limitedUntil: null, error: null },
      { provider: 'codex', name: 'Codex', window: { usedPct: 100, resetsAt: T0 + H } as never, week: { usedPct: 80, resetsAt: null } as never, limitedUntil: T0 + H, error: null },
    ],
    autopilot: { mode: 'working', reason: '', nextWakeAt: null, task: { title: 'Fix login', project: 'Shop', step: 'running tests', startedAt: T0 - 0.25 * H, pick: 'Sonnet · low' }, queued: 3, next: 'Other', ...o },
    alert: null,
    ...extra,
  };
}

test('the status reads like the phone one, with clock times instead of countdowns', () => {
  const t = statusText(status(), clock);
  assert.equal(t.title, '37% used · Autopilot working');
  assert.equal(
    t.message,
    ['Claude 37% · resets 14:00', '    week 52% · resets Mon 14:00', 'Codex: limit hit, back 13:00', '    week 80%', '', 'Working since 11:45 · Sonnet · low', 'Fix login', 'Shop · running tests', '3 cards in This week', '', 'Updated 12:00'].join('\n'),
  );
  assert.deepEqual(t.actions.map((a) => a.action), ['pause', 'pause-after']);
  assert.deepEqual(statusText(status({ mode: 'paused', task: null }), clock).actions, [{ label: 'Resume', action: 'start' }]);
  const idle = statusText(status({ mode: 'waiting', task: null, nextWakeAt: T0 + 0.5 * H, reason: 'Outside active hours' }), clock).message;
  assert.match(idle, /Waiting · next check 12:30\nOutside active hours\nNext: Other\n3 cards/);
  const off = statusText(status({}, { offline: true }), clock);
  assert.equal(off.title, 'Clauto is offline');
  assert.match(off.message, /^Stopped at 12:00\. The last status:/);
  assert.deepEqual(off.actions, []);
  // On a window schedule with no window running, the next start instead of "no active window".
  const sched = status({}, { providers: [{ provider: 'claude', name: 'Claude', window: { usedPct: 0, resetsAt: null } as never, week: { usedPct: 10, resetsAt: null } as never, limitedUntil: null, error: null, nextWindow: { at: T0 + 3 * H, goal: 'New window at 15:00' } }] });
  assert.match(statusText(sched, clock).message, /^Claude 0% · next window 15:00\n/);
});

test('in simple mode the status has no autopilot and no buttons: usage, and the card you ran while it runs', () => {
  const running = statusText(status({ simple: true }), clock);
  assert.equal(running.title, '37% used · running a card');
  assert.match(running.message, /\n\nRunning since 11:45 · Sonnet · low\nFix login\nShop · running tests\n\nUpdated 12:00$/);
  assert.doesNotMatch(running.message, /This week|Autopilot/);
  assert.deepEqual(running.actions, []);
  const quiet = statusText(status({ simple: true, mode: 'off', task: null }), clock);
  assert.equal(quiet.title, '37% used');
  assert.match(quiet.message, /week 80%\n\nUpdated 12:00$/);
  assert.deepEqual(quiet.actions, []);
});

test('the live status replaces itself on ntfy, quietly, with buttons that reach Clauto', async () => {
  const s = server();
  const u = new UrlNotifier(db(), { fetch: s.fetch, secureUrl: async () => 'http://100.64.0.1:4711' });
  u.set({ url: 'http://localhost:8090/clauto' });
  await u.sendStatus(status());
  assert.equal(s.sent.length, 0, 'off until switched on');
  assert.throws(() => u.set({ format: 'json', status: true }), /ntfy/);
  u.set({ status: true });
  assert.equal(u.statusOn(), true);
  assert.equal(u.view().on, false, 'the events switch is its own');
  await u.sendStatus(status());
  await u.sendStatus(status({ mode: 'paused', task: null }));
  assert.equal(s.sent.length, 2);
  const [a, b] = s.sent.map((r) => r.body);
  assert.equal(a.sequence_id, 'clauto-status');
  assert.equal(b.sequence_id, 'clauto-status', 'the same ID, so the phone replaces it');
  assert.equal(a.priority, 2);
  assert.equal(a.click, 'http://100.64.0.1:4711/#/');
  assert.deepEqual(a.actions, [
    { action: 'http', label: 'Pause', url: 'http://100.64.0.1:4711/api/autopilot', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"pause"}' },
    { action: 'http', label: 'Stop after task', url: 'http://100.64.0.1:4711/api/autopilot', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"pause-after"}' },
    { action: 'view', label: 'Open', url: 'http://100.64.0.1:4711/#/' },
  ]);
  assert.equal((b.actions as { label: string }[])[0].label, 'Resume');
  assert.equal(u.view().last, null, 'status updates are not "the last send"');

  // Switched off: taken off the phone.
  u.set({ status: false });
  await u.flush();
  assert.deepEqual(s.sent.at(-1)!.method, 'DELETE');
  assert.equal(s.sent.at(-1)!.url, 'http://localhost:8090/clauto/clauto-status');
  await u.sendStatus(status());
  assert.equal(s.sent.length, 3);
});

test("a status that can't be sent says why in Settings, until one goes through", async () => {
  const s = server([500]);
  const u = new UrlNotifier(db(), { fetch: s.fetch });
  u.set({ url: 'http://localhost:8090/clauto', status: true });
  await u.sendStatus(status());
  assert.match(u.view().statusError!, /HTTP 500/);
  assert.equal(s.sent.length, 1, 'not retried: the next update supersedes it');
  assert.equal(s.sent[0].body.actions, undefined, 'no buttons without an address that reaches Clauto');
  await u.sendStatus(status());
  assert.equal(u.view().statusError, null);
});

test('switching the status on in Settings sends it at once', async () => {
  const s = server();
  const inst = createApp({ db: db(), notifyFetch: s.fetch, tailscale: { status: async () => ({ state: 'ready', url: 'https://pc.tail1.ts.net', funnel: false }) } as never });
  try {
    const put = (json: unknown) => inst.app.request('/api/notify/url', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
    assert.equal((await put({ url: 'http://localhost:8090/clauto' })).status, 200);
    assert.equal((await put({ status: true })).status, 200);
    await inst.ntfyLive.flush();
    await inst.notifier.url!.flush();
    const sent = s.sent.filter((r) => r.body.sequence_id === 'clauto-status');
    assert.equal(sent.length, 1);
    assert.match(String(sent[0].body.title), /used · Autopilot/);
    assert.equal(sent[0].body.click, 'https://pc.tail1.ts.net/#/');
    const state = (await (await inst.app.request('/api/state', {}, { incoming: { socket: { remoteAddress: '127.0.0.1' } } })).json()) as AppState;
    assert.equal(state.urlNotify.status, true);
  } finally {
    inst.close();
  }
});
