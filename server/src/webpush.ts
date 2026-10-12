// Web Push without a library: VAPID (RFC 8292) to say who sends, and aes128gcm (RFC 8291) so the push service
// carries the message without being able to read it. Only node:crypto and fetch.
import { createECDH, createHmac, createCipheriv, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { Db } from './db.ts';

/** What a browser's PushSubscription.toJSON() gives, which is all the server needs to reach it. */
export interface PushSubscriptionJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface StoredSubscription extends PushSubscriptionJSON {
  addedAt: number;
}

/** The server's VAPID key pair, as a JWK, kept in meta. */
interface VapidJwk { kty: string; crv: string; x: string; y: string; d: string }

export interface SendOptions {
  /** Seconds the push service keeps the message for a phone that is off. */
  ttl: number;
  /** A message waiting for the phone is replaced by the next one with the same topic. */
  topic?: string;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
}

/**
 * The push services browsers subscribe with. The endpoint comes from the client, so the server never posts to
 * anything else: an endpoint is not a way to make Clauto send requests into your network.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];

export function endpointProblem(endpoint: unknown): string | null {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return 'endpoint must be a push service address';
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return 'endpoint must be a push service address';
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return 'endpoint must be an https push service address';
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) ? null : `${host} is not a known push service`;
}

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const unb64u = (s: string) => Buffer.from(s, 'base64url');

/** A subscription as it may be stored: a known push service and keys of the right length. */
export function parseSubscription(v: unknown): PushSubscriptionJSON | string {
  const s = v as Partial<PushSubscriptionJSON> | null;
  if (!s || typeof s !== 'object') return 'subscription must be an object';
  const problem = endpointProblem(s.endpoint);
  if (problem) return problem;
  const p256dh = typeof s.keys?.p256dh === 'string' ? unb64u(s.keys.p256dh) : null;
  const auth = typeof s.keys?.auth === 'string' ? unb64u(s.keys.auth) : null;
  if (!p256dh || p256dh.length !== 65 || p256dh[0] !== 4) return 'keys.p256dh must be an uncompressed P-256 public key';
  if (!auth || auth.length !== 16) return 'keys.auth must be 16 bytes';
  return { endpoint: s.endpoint!, keys: { p256dh: b64u(p256dh), auth: b64u(auth) } };
}

const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();

/**
 * The aes128gcm body for one subscription (RFC 8291): a fresh key pair and salt per message, the payload in a
 * single record. `fixed` pins the key and salt for the RFC's test vector.
 */
export function encrypt(payload: Buffer, sub: PushSubscriptionJSON, fixed?: { privateKey: Buffer; salt: Buffer }): Buffer {
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  const ecdh = createECDH('prime256v1');
  if (fixed) ecdh.setPrivateKey(fixed.privateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(uaPublic);
  const salt = fixed?.salt ?? randomBytes(16);
  // HKDF with one block of output is a single HMAC over the info and 0x01.
  const ikm = hmac(hmac(authSecret, secret), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 ends the last (and only) record, with no padding after it.
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** The VAPID Authorization header for an endpoint's push service, signed with ES256. */
export function vapidAuth(endpoint: string, jwk: VapidJwk, subject: string, now = Date.now()): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = createPrivateKey({ key: jwk, format: 'jwk' });
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${publicKeyOf(jwk)}`;
}

/** The public key as browsers take it for applicationServerKey: the uncompressed point, base64url. */
const publicKeyOf = (jwk: VapidJwk) => b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)]));

/** Who sends: browsers' push services ask for a contact, and Apple's refuses a message without one. */
const SUBJECT = 'https://github.com/qwzynx/Clauto';

/**
 * This server's push subscriptions (one per phone or browser that turned the live status on) and the sending.
 * A subscription the push service says is gone (404, 410) is dropped.
 */
export class WebPush {
  private db: Db;
  private post: typeof fetch;

  constructor(db: Db, post: typeof fetch = fetch) {
    this.db = db;
    this.post = post;
  }

  /** Made the first time it is asked for. A new key would make every phone subscribe again, so it is kept. */
  private keys(): VapidJwk {
    let jwk = this.db.getMeta<VapidJwk | null>('vapid', null);
    if (!jwk) {
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const { kty, crv, x, y, d } = privateKey.export({ format: 'jwk' });
      jwk = { kty: kty!, crv: crv!, x: x!, y: y!, d: d! };
      this.db.setMeta('vapid', jwk);
    }
    return jwk;
  }

  publicKey(): string {
    return publicKeyOf(this.keys());
  }

  list(): StoredSubscription[] {
    return this.db.getMeta<StoredSubscription[]>('pushSubscriptions', []);
  }

  get count() {
    return this.list().length;
  }

  has(endpoint: string): boolean {
    return this.list().some((s) => s.endpoint === endpoint);
  }

  /** Adds or refreshes one (a browser may hand out new keys for the same endpoint). */
  add(sub: PushSubscriptionJSON) {
    const rest = this.list().filter((s) => s.endpoint !== sub.endpoint);
    this.db.setMeta('pushSubscriptions', [...rest, { ...sub, addedAt: Date.now() }].slice(-20));
  }

  remove(endpoint: string): boolean {
    const all = this.list();
    const rest = all.filter((s) => s.endpoint !== endpoint);
    if (rest.length !== all.length) this.db.setMeta('pushSubscriptions', rest);
    return rest.length !== all.length;
  }

  /** To every subscription, or to the given ones. Resolves once each has been tried; failures are logged, not thrown. */
  async send(message: unknown, opts: SendOptions, to: PushSubscriptionJSON[] = this.list()): Promise<void> {
    if (!to.length) return;
    const payload = Buffer.from(JSON.stringify(message));
    const jwk = this.keys();
    await Promise.all(to.map(async (sub) => {
      try {
        const res = await this.post(sub.endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            'content-encoding': 'aes128gcm',
            ttl: String(opts.ttl),
            ...(opts.topic ? { topic: opts.topic } : {}),
            ...(opts.urgency ? { urgency: opts.urgency } : {}),
            authorization: vapidAuth(sub.endpoint, jwk, SUBJECT),
          },
          body: encrypt(payload, sub),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 404 || res.status === 410) this.remove(sub.endpoint);
        else if (!res.ok) console.error(`[push] ${new URL(sub.endpoint).host} answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
      } catch (e) {
        console.error(`[push] ${new URL(sub.endpoint).host}: ${(e as Error).message}`);
      }
    }));
  }
}
