import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import type { Db } from './db.ts';

export const COOKIE = 'clauto_auth';
const COOKIE_MAX_AGE_S = 60 * 60 * 24 * 365;

/** Strip an IPv4-mapped IPv6 prefix and any zone id, so "::ffff:1.2.3.4" and "fe80::1%eth0" compare plainly. */
function plain(addr: string): string {
  let ip = addr.trim().replace(/%.*$/, '');
  if (ip.toLowerCase().startsWith('::ffff:') && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  return ip;
}

export function isLoopback(addr: string | undefined): boolean {
  if (!addr) return false;
  const ip = plain(addr);
  if (isIP(ip) === 4) return Number(ip.split('.')[0]) === 127;
  return isIP(ip) === 6 && ip.toLowerCase() === '::1';
}

/** Tailscale's own ranges: CGNAT 100.64.0.0/10 and the IPv6 ULA fd7a:115c:a1e0::/48. */
export function isTailnetAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const ip = plain(addr);
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 100 && b >= 64 && b <= 127;
  }
  return isIP(ip) === 6 && ip.toLowerCase().startsWith('fd7a:115c:a1e0:');
}

/**
 * Localhost and the Tailscale tailnet are trusted; everything else needs the PIN.
 * 100.64/10 is also what some ISPs hand out on a LAN, so when the address the connection
 * arrived on (`local`) is known it must be a Tailscale address too.
 */
export function isTrustedAddress(addr: string | undefined, local?: string): boolean {
  if (!addr) return false;
  if (isLoopback(addr)) return true;
  if (!isTailnetAddress(addr)) return false;
  return !local || isTailnetAddress(local);
}

/**
 * The client a loopback proxy (tailscale serve, a dev server, a tunnel agent) says it is forwarding for:
 * the right-most X-Forwarded-For entry (the one the nearest proxy added) or the last Forwarded `for=`.
 * Returns whatever it finds, even junk, so it can only ever make a request less trusted.
 */
export function forwardedClient(get: (name: string) => string | undefined): string | undefined {
  const xff = get('x-forwarded-for')?.split(',').pop();
  const fwd = get('forwarded')?.split(',').pop()?.split(';').map((p) => p.trim()).find((p) => /^for=/i.test(p))?.slice(4);
  let t = (xff?.trim() || fwd?.trim() || '').replace(/^"|"$/g, '');
  if (!t) return undefined;
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(t);
  if (bracket) t = bracket[1];
  else if (/^[^:]+:\d+$/.test(t)) t = t.slice(0, t.lastIndexOf(':'));
  return t;
}

/** The hostname of a Host header or an Origin: no port, no brackets, lower case. */
export function hostnameOf(host: string): string {
  const h = host.trim().toLowerCase();
  if (isIP(h) === 6) return h;
  const m =/^\[([^\]]+)\](?::\d*)?$/.exec(h);
  return (m ? m[1] : h.replace(/:\d*$/, '')).replace(/\.$/, '');
}

/**
 * Which Host headers Clauto answers to. A page on some other site that re-points its DNS name at
 * this machine (DNS rebinding) still sends its own name, so refusing unknown names closes that hole.
 */
export class HostAllowlist {
  private ips = new Set<string>();
  private names = new Set<string>();
  private refreshedAt = -Infinity;
  private extra: string[];
  private now: () => number;
  private interfaces: () => ReturnType<typeof networkInterfaces>;
  private machine: () => string;

  constructor(
    extra = process.env.CLAUTO_ALLOWED_HOSTS ?? '',
    now: () => number = Date.now,
    interfaces: () => ReturnType<typeof networkInterfaces> = networkInterfaces,
    machine: () => string = hostname,
  ) {
    this.extra = extra.split(',').map((h) => hostnameOf(h)).filter(Boolean);
    this.now = now;
    this.interfaces = interfaces;
    this.machine = machine;
  }

  allows(hostHeader: string | undefined): boolean {
    if (!hostHeader) return false;
    const h = hostnameOf(hostHeader);
    if (this.known(h)) return true;
    // Interfaces come and go (Tailscale starting later, a new Wi-Fi network): look again on a miss, but not on every request.
    if (this.now() - this.refreshedAt < 30_000) return false;
    this.refresh();
    return this.known(h);
  }

  private known(h: string): boolean {
    return (
      h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '::1' || h.endsWith('.ts.net') ||
      this.ips.has(h) || this.names.has(h) ||
      this.extra.some((e) => (e.startsWith('*.') ? h.endsWith(e.slice(1)) : h === e))
    );
  }

  private refresh() {
    this.refreshedAt = this.now();
    this.ips = new Set(Object.values(this.interfaces()).flatMap((list) => (list ?? []).map((a) => plain(a.address).toLowerCase())));
    const name = this.machine().toLowerCase();
    this.names = new Set(name ? [name, `${name}.local`] : []);
  }
}

export interface CsrfInput {
  method: string;
  host: string;
  contentType?: string;
  /** True when the request carries a body. */
  hasBody: boolean;
  origin?: string;
  fetchSite?: string;
}

/**
 * Browsers attach cookies to cross-site requests, so a page elsewhere could otherwise make this one act.
 * Changing requests must be JSON (which cross-site forms can't send) from the same origin.
 * A request with no body and no content type (the UI's DELETE) must prove it is same-origin.
 */
export function csrfProblem(r: CsrfInput): { status: 403 | 415; error: string } | null {
  if (['GET', 'HEAD', 'OPTIONS'].includes(r.method)) return null;
  if (r.fetchSite && r.fetchSite !== 'same-origin' && r.fetchSite !== 'none') return { status: 403, error: 'Cross-site request refused' };
  let originHost: string | null = null;
  if (r.origin !== undefined) {
    try {
      originHost = new URL(r.origin).host.toLowerCase();
    } catch {
      originHost = '';
    }
    if (originHost !== r.host.toLowerCase()) return { status: 403, error: 'Cross-origin request refused' };
  }
  if (r.contentType?.toLowerCase().startsWith('application/json')) return null;
  if (!r.contentType && !r.hasBody && r.fetchSite === 'same-origin' && originHost !== null) return null;
  return { status: 415, error: 'Send changes as application/json' };
}

const ADDR_MAX = 5;
const ADDR_WINDOW_MS = 60_000;
const GLOBAL_MAX = 30;
const GLOBAL_WINDOW_MS = 15 * 60_000;
const LOCK_MS = 15 * 60_000;
const SECRET_TTL_MS = 5_000;

/** Failed-login bookkeeping, kept in meta so a restart doesn't hand an attacker a fresh allowance. */
interface Throttle {
  /** Recent attempts (right or wrong) per address. */
  addrs: Record<string, number[]>;
  /** Wrong PINs from anyone. */
  fails: number[];
  lockedUntil: number;
}

export class Auth {
  private db: Db;
  private secret: Buffer;
  private secretReadAt: number;
  private now: () => number;
  /** Called once when too many wrong PINs, from anywhere, lock PIN login for everyone. */
  onLockout: ((until: number) => void) | null = null;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    let secret = db.getMeta<string | null>('cookieSecret', null);
    if (!secret) {
      secret = randomBytes(32).toString('hex');
      db.setMeta('cookieSecret', secret);
    }
    this.secret = Buffer.from(secret, 'hex');
    this.secretReadAt = now();
  }

  pinSet(): boolean {
    return this.db.getMeta<string | null>('pinHash', null) !== null;
  }

  /** New PINs are 6 to 12 digits; PINs set when 4 and 5 were allowed keep working. */
  setPin(pin: string) {
    if (!/^\d{6,12}$/.test(pin)) throw new Error('PIN must be 6–12 digits');
    const salt = randomBytes(16);
    const hash = scryptSync(pin, salt, 32);
    this.db.setMeta('pinHash', `${salt.toString('hex')}:${hash.toString('hex')}`);
    // Rotating the secret signs out every device that used the old PIN.
    const secret = randomBytes(32);
    this.db.setMeta('cookieSecret', secret.toString('hex'));
    this.secret = secret;
    this.secretReadAt = this.now();
  }

  private throttle(): Throttle {
    const now = this.now();
    const stored = this.db.getMeta<Partial<Throttle>>('pinThrottle', {});
    const addrs: Record<string, number[]> = {};
    for (const [addr, times] of Object.entries(stored.addrs ?? {})) {
      const recent = times.filter((t) => now - t < ADDR_WINDOW_MS);
      if (recent.length) addrs[addr] = recent;
    }
    return { addrs, fails: (stored.fails ?? []).filter((t) => now - t < GLOBAL_WINDOW_MS), lockedUntil: stored.lockedUntil ?? 0 };
  }

  /** Milliseconds left of a global lockout, 0 when PIN login is open. */
  lockedFor(): number {
    return Math.max(0, this.throttle().lockedUntil - this.now());
  }

  /** Returns false when the address, or everyone, is temporarily locked out. */
  allowAttempt(addr: string): boolean {
    const t = this.throttle();
    return t.lockedUntil <= this.now() && (t.addrs[addr]?.length ?? 0) < ADDR_MAX;
  }

  checkPin(addr: string, pin: string): boolean {
    const now = this.now();
    const t = this.throttle();
    t.addrs[addr] = [...(t.addrs[addr] ?? []), now];
    const stored = this.db.getMeta<string | null>('pinHash', null);
    let ok = false;
    if (stored) {
      const [saltHex, hashHex] = stored.split(':');
      ok = timingSafeEqual(scryptSync(pin, Buffer.from(saltHex, 'hex'), 32), Buffer.from(hashHex, 'hex'));
    }
    let tripped = false;
    if (!ok) {
      t.fails.push(now);
      if (t.fails.length >= GLOBAL_MAX && t.lockedUntil <= now) {
        t.lockedUntil = now + LOCK_MS;
        t.fails = [];
        tripped = true;
      }
    }
    this.db.setMeta('pinThrottle', t);
    if (tripped) this.onLockout?.(t.lockedUntil);
    return ok;
  }

  issueCookie(): { value: string; maxAge: number } {
    const payload = `v1.${this.now()}`;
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
    return Number.isFinite(issued) && this.now() - issued < COOKIE_MAX_AGE_S * 1000;
  }

  /** `clauto set-pin` runs in another process and rotates the secret there, so look it up again every few seconds. */
  private currentSecret(): Buffer {
    const now = this.now();
    if (now - this.secretReadAt >= SECRET_TTL_MS) {
      const hex = this.db.getMeta<string | null>('cookieSecret', null);
      if (hex) this.secret = Buffer.from(hex, 'hex');
      this.secretReadAt = now;
    }
    return this.secret;
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.currentSecret()).update(payload).digest('base64url');
  }
}
