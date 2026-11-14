// Notifications sent to a URL (server/src/urlNotify.ts): ntfy's JSON publish, a plain webhook, retries, and the routes.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppState } from '../../shared/types.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-urlnotify-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_NO_DESKTOP = '1';
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.CLAUTO_CODEX_BIN = join(root, 'no-codex');
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });

const { createApp } = await import('../src/app.ts');
const { Db } = await import('../src/db.ts');
const { UrlNotifier, splitNtfy, urlProblem } = await import('../src/urlNotify.ts');

let n = 0;
const db = () => new Db(join(root, `u${++n}.db`));

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** A stand-in server: answers each request with the next status in `statuses` (200 once they run out). */
function server(statuses: (number | 'down')[] = []) {
  const sent: Sent[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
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
