import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Db } from './db.ts';

export const COOKIE = 'clauto_auth';
const COOKIE_MAX_AGE_S = 60 * 60 * 24 * 365;

/** Localhost and the Tailscale tailnet are trusted; everything else needs the PIN. */
export function isTrustedAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  let ip = addr.trim();
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 127) return true;
    // Tailscale CGNAT range 100.64.0.0/10
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1') return true;
    // Tailscale IPv6 ULA fd7a:115c:a1e0::/48
    if (lower.startsWith('fd7a:115c:a1e0:')) return true;
  }
  return false;
}

export class Auth {
  private db: Db;
  private secret: Buffer;
  private attempts = new Map<string, number[]>();

  constructor(db: Db) {
    this.db = db;
    let secret = db.getMeta<string | null>('cookieSecret', null);
    if (!secret) {
      secret = randomBytes(32).toString('hex');
      db.setMeta('cookieSecret', secret);
    }
    this.secret = Buffer.from(secret, 'hex');
  }

  pinSet(): boolean {
    return this.db.getMeta<string | null>('pinHash', null) !== null;
  }

  setPin(pin: string) {
    if (!/^\d{4,12}$/.test(pin)) throw new Error('PIN must be 4–12 digits');
    const salt = randomBytes(16);
    const hash = scryptSync(pin, salt, 32);
    this.db.setMeta('pinHash', `${salt.toString('hex')}:${hash.toString('hex')}`);
    // Rotating the secret signs out every device that used the old PIN.
    const secret = randomBytes(32);
    this.db.setMeta('cookieSecret', secret.toString('hex'));
    this.secret = secret;
  }

  /** Returns false when the address is temporarily locked out. */
  allowAttempt(addr: string): boolean {
    const now = Date.now();
    const recent = (this.attempts.get(addr) ?? []).filter((t) => now - t < 60_000);
    this.attempts.set(addr, recent);
    return recent.length < 5;
  }

  checkPin(addr: string, pin: string): boolean {
    this.attempts.set(addr, [...(this.attempts.get(addr) ?? []), Date.now()]);
    const stored = this.db.getMeta<string | null>('pinHash', null);
    if (!stored) return false;
    const [saltHex, hashHex] = stored.split(':');
    const actual = scryptSync(pin, Buffer.from(saltHex, 'hex'), 32);
    return timingSafeEqual(actual, Buffer.from(hashHex, 'hex'));
  }

  issueCookie(): { value: string; maxAge: number } {
    const payload = `v1.${Date.now()}`;
    return { value: `${payload}.${this.sign(payload)}`, maxAge: COOKIE_MAX_AGE_S };
  }

  verifyCookie(value: string | undefined): boolean {
    if (!value) return false;
    const i = value.lastIndexOf('.');
    if (i < 0) return false;
    const payload = value.slice(0, i);
    const sig = Buffer.from(value.slice(i + 1));
    const expected = Buffer.from(this.sign(payload));
    if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return false;
    const issued = Number(payload.split('.')[1]);
    return Number.isFinite(issued) && Date.now() - issued < COOKIE_MAX_AGE_S * 1000;
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.secret).update(payload).digest('base64url');
  }
}
