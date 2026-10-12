// Web Push for the phone's live status: the encryption and signing against the RFCs, which push services the
// server will post to, the API, and when the live status is sent.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveStatus } from '../../shared/types.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-push-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_NO_DESKTOP = '1';
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.CLAUTO_CODEX_BIN = join(root, 'no-codex');
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });

const { encrypt, endpointProblem, parseSubscription, vapidAuth, WebPush } = await import('../src/webpush.ts');
const { LiveNotifier } = await import('../src/live.ts');
type LiveBase = import('../src/live.ts').LiveBase;
const { createApp } = await import('../src/app.ts');
const { Db } = await import('../src/db.ts');

const b64u = (b: Buffer) => b.toString('base64url');
let n = 0;
const live: { close(): void }[] = [];
afterEach(() => {
  for (const i of live.splice(0)) i.close();
});

/** A browser's side of a subscription: its key pair and auth secret, to read what was sent to it. */
function device(endpoint = `https://fcm.googleapis.com/fcm/send/dev${++n}`) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, sub: { endpoint, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } } };
}

/** RFC 8291's decryption, from the receiving end. */
function decrypt(body: Buffer, d: ReturnType<typeof device>): string {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const hmac = (k: Buffer, v: Buffer) => createHmac('sha256', k).update(v).digest();
  const secret = d.ecdh.computeSecret(asPublic);
  const ikm = hmac(hmac(d.auth, secret), Buffer.concat([Buffer.from('WebPush: info\0'), d.ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const data = body.subarray(21 + idlen);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
  assert.equal(plain[plain.length - 1], 2, 'the last record ends with 0x02');
  return plain.subarray(0, -1).toString();
}

/** A stand-in push service that keeps what it was sent. */
function pushService(status = 201) {
  const sent: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
  const post = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: init.body as Buffer });
    return new Response(null, { status });
  }) as typeof fetch;
  return { sent, post };
}

test('encryption matches the example in RFC 8291', () => {
  const out = encrypt(
    Buffer.from('When I grow up, I want to be a watermelon'),
    { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } },
    { privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'), salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url') },
  );
  assert.equal(
    out.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});

test('each message has its own key and salt, and the device can read it', () => {
  const d = device();
  const a = encrypt(Buffer.from('{"hi":1}'), d.sub);
  const b = encrypt(Buffer.from('{"hi":1}'), d.sub);
  assert.notDeepEqual(a, b);
  assert.equal(decrypt(a, d), '{"hi":1}');
});

test('the VAPID header is an ES256 token for the push service, signed by the key it names', () => {
  const push = new WebPush(new Db(join(root, `v${++n}.db`)));
  const key = push.publicKey();
  assert.equal(push.publicKey(), key, 'the key is made once and kept');
  const jwk = (push as unknown as { keys(): { kty: string; crv: string; x: string; y: string; d: string } }).keys();
  const header = vapidAuth('https://fcm.googleapis.com/fcm/send/abc', jwk, 'https://example.com', 1_000_000);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert.ok(m, header);
  assert.equal(m[4], key);
  assert.deepEqual(JSON.parse(Buffer.from(m[2], 'base64url').toString()), { aud: 'https://fcm.googleapis.com', exp: 1000 + 12 * 3600, sub: 'https://example.com' });
  const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
});

test('only the browsers\' push services are posted to', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-par02p.notify.windows.com/w/?token=x', 'https://web.push.apple.com/x']) {
    assert.equal(endpointProblem(ok), null, ok);
  }
  for (const bad of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://192.168.1.10/x', 'https://evil.com/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.com/x', 'https://fcm.googleapis.com:8443/x', 'https://user@fcm.googleapis.com/x', 'not a url', 42]) {
    assert.ok(endpointProblem(bad), String(bad));
  }
  assert.match(String(parseSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'AAAA', auth: b64u(randomBytes(16)) } })), /p256dh/);
  assert.match(String(parseSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: device().sub.keys.p256dh, auth: 'AAAA' } })), /auth/);
});

function fixture(status = 201) {
  const service = pushService(status);
  const inst = createApp({ db: new Db(join(root, `a${++n}.db`)), pushFetch: service.post });
  live.push(inst);
  return { inst, ...service };
}
const call = (inst: ReturnType<typeof createApp>, path: string, json?: unknown, addr = '127.0.0.1') =>
  inst.app.request(path, json === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }, { incoming: { socket: { remoteAddress: addr } } });

test('subscribing sends the status to that device at once; unsubscribing stops it', async () => {
  const { inst, sent } = fixture();
  const d = device();
  assert.equal((await call(inst, '/api/push/subscribe', { subscription: { ...d.sub, endpoint: 'https://10.0.0.1/x' } })).status, 400);
  const res = await call(inst, '/api/push/subscribe', { subscription: d.sub });
  assert.deepEqual(await res.json(), { ok: true, devices: 1 });
  await inst.live.flush();
  assert.equal(sent.length, 1);
  const [msg] = sent;
  assert.equal(msg.url, d.sub.endpoint);
  assert.equal(msg.headers['content-encoding'], 'aes128gcm');
  assert.equal(msg.headers.topic, 'clauto-status');
  assert.match(msg.headers.authorization, /^vapid t=.+, k=/);
  const status = JSON.parse(decrypt(msg.body, d)) as LiveStatus;
  assert.deepEqual(status.providers.map((p) => p.provider), ['claude']);
  assert.equal(status.autopilot.mode, 'off');
  assert.equal(status.autopilot.queued, 0);

  assert.deepEqual(await (await call(inst, '/api/push/check', { endpoint: d.sub.endpoint })).json(), { subscribed: true, devices: 1 });
  assert.deepEqual(await (await call(inst, '/api/push/unsubscribe', { endpoint: d.sub.endpoint })).json(), { ok: true, devices: 0 });
  assert.deepEqual(await (await call(inst, '/api/push/check', { endpoint: d.sub.endpoint })).json(), { subscribed: false, devices: 0 });
});

test('the push routes need the PIN like every other route', async () => {
  const { inst } = fixture();
  inst.auth.setPin('123456');
  assert.equal((await call(inst, '/api/push/status', undefined, '192.168.1.20')).status, 401);
  assert.equal((await call(inst, '/api/push/subscribe', { subscription: device().sub }, '192.168.1.20')).status, 401);
});

test('a subscription the push service says is gone is dropped', async () => {
  const { inst } = fixture(410);
  await call(inst, '/api/push/subscribe', { subscription: device().sub });
  await inst.live.flush();
  assert.equal(inst.webPush.count, 0);
});

test('the status the notification buttons redraw from', async () => {
  const { inst } = fixture();
  const s = (await (await call(inst, '/api/push/status')).json()) as LiveStatus;
  assert.equal(typeof s.at, 'number');
  assert.equal(s.avg, null);
  assert.deepEqual(Object.keys(s.autopilot).sort(), ['mode', 'next', 'nextWakeAt', 'queued', 'reason', 'task']);
  assert.equal(s.alert, null);
});

test('the live status goes out when what it shows changes, and on the minute otherwise', async () => {
  const sends: LiveStatus[] = [];
  const fake = { count: 1, send: async (s: unknown) => void sends.push(s as LiveStatus) } as unknown as InstanceType<typeof WebPush>;
  let state: LiveBase = { at: 0, avg: 40, providers: [], autopilot: { mode: 'idle', reason: '', nextWakeAt: null, task: null, queued: 2, next: 'A card' } };
  let now = 1_000_000;
  const notifier = new LiveNotifier(fake, () => ({ ...state, at: now }), () => now, { refreshMs: 60_000, minGapMs: 50, settleMs: 1 });
  const wait = () => new Promise((r) => setTimeout(r, 20));

  notifier.check(false);
  await notifier.flush();
  assert.equal(sends.length, 1, 'the first status goes out');

  now += 10;
  notifier.check(false);
  await notifier.flush();
  assert.equal(sends.length, 1, 'nothing changed: nothing sent');

  state = { ...state, avg: 40.3 };
  notifier.check(false);
  assert.equal(sends.length, 1, 'a change too small to show is not sent');

  state = { ...state, autopilot: { ...state.autopilot, mode: 'working' } };
  notifier.poke();
  await wait();
  await notifier.flush();
  assert.equal(sends.length, 1, 'too soon after the last one it waits');
  now += 50;
  await new Promise((r) => setTimeout(r, 80));
  await notifier.flush();
  assert.equal(sends.length, 2, 'then goes out with what is current');
  assert.equal(sends[1].autopilot.mode, 'working');

  now += 60_000;
  notifier.check(false);
  await notifier.flush();
  assert.equal(sends.length, 3, 'a minute on, the countdowns are sent again');
  notifier.stop();
});

test('an event switched on in Settings goes out at once as an alert, and drops off after 10 minutes', async () => {
  const sends: LiveStatus[] = [];
  const fake = { count: 1, send: async (s: unknown) => void sends.push(s as LiveStatus) } as unknown as InstanceType<typeof WebPush>;
  let now = 5_000_000;
  const base: LiveBase = { at: 0, avg: 10, providers: [], autopilot: { mode: 'working', reason: '', nextWakeAt: null, task: null, queued: 1, next: null } };
  const notifier = new LiveNotifier(fake, () => ({ ...base, at: now }), () => now, { refreshMs: 60_000, minGapMs: 5_000, settleMs: 1 });
  notifier.check(false);
  await notifier.flush();
  now += 1_000;
  notifier.alert('testing', 'Ready in Testing: Fix login', 'Shop · tests passed');
  await notifier.flush();
  assert.equal(sends.length, 2, 'not held back by the gap between updates');
  assert.deepEqual(sends[1].alert, { kind: 'testing', title: 'Ready in Testing: Fix login', body: 'Shop · tests passed', at: now });

  now += 10 * 60_000;
  notifier.check(false);
  await notifier.flush();
  assert.equal(sends.at(-1)!.alert, null);
  notifier.stop();
});

test('only events switched on in Settings become alerts', async () => {
  const { inst } = fixture();
  const seen: string[] = [];
  (inst.live as unknown as { alert(k: string): void }).alert = (k) => void seen.push(k);
  inst.db.saveSettings({ ...inst.db.getSettings(), notifications: { ...inst.db.getSettings().notifications, done: false, blocked: true, desktop: false } });
  inst.notifier.send('done', 'Ready in Done', '');
  inst.notifier.send('blocked', 'Blocked: x', '');
  inst.notifier.send('info', 'Resuming task', '');
  assert.deepEqual(seen, ['blocked'], 'desktop notifications off makes no difference');
});

test('shutting down tells the phone the status is no longer live', async () => {
  const sends: { s: LiveStatus; ttl: number }[] = [];
  const fake = { count: 1, send: async (s: unknown, o: { ttl: number }) => void sends.push({ s: s as LiveStatus, ttl: o.ttl }) } as unknown as InstanceType<typeof WebPush>;
  const notifier = new LiveNotifier(fake, () => ({ at: 1, avg: 10, providers: [], autopilot: { mode: 'idle', reason: '', nextWakeAt: null, task: null, queued: 0, next: null } }));
  await notifier.goodbye();
  assert.equal(sends[0].s.offline, true);
  assert.ok(sends[0].ttl >= 3600, 'kept for a phone that is off for a while');
});

test('with no device subscribed nothing is built', () => {
  let built = 0;
  const fake = { count: 0, send: async () => {} } as unknown as InstanceType<typeof WebPush>;
  const notifier = new LiveNotifier(fake, () => (built++, {} as LiveBase));
  notifier.check(true);
  notifier.poke();
  assert.equal(built, 0);
  notifier.stop();
});
