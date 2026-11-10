// Who may use the in-app terminal. It is a shell on this computer, so it asks more than the rest of the API:
//   - this computer itself, always;
//   - a device on your Tailscale tailnet, only once you turn it on, and only one signed in to the same Tailscale
//     account as this computer, as Tailscale itself vouches (`tailscale whois`). A device someone shared into your
//     tailnet, or a tagged server, gets the rest of Clauto but never a shell;
//   - never a device that signed in with the PIN: that connection is plain HTTP on the LAN.
import { findTailscale, type RunResult, type TailscaleRun } from '../tailscale.ts';
import { execFile } from 'node:child_process';
import { isLoopback, isTailnetAddress } from '../auth.ts';

export type Refusal = 'lan' | 'off' | 'not-owner' | 'shared' | 'tagged' | 'tailscale' | 'unsupported';

export type Verdict =
  | { ok: true; local: boolean; device: string; login: string | null }
  | { ok: false; local: false; code: Refusal; reason: string };

/** What the gate needs to know about the request, worked out by the API (see `trusted` in app.ts). */
export interface Asker {
  /** The client: the socket peer, or the client a proxy on this computer forwarded for. */
  client: string | undefined;
  /** True when the rest of the API trusts it without a PIN (this computer or the tailnet). */
  trusted: boolean;
}

interface Identity {
  userId: number | null;
  login: string | null;
  device: string;
  tagged: boolean;
  shared: boolean;
}

const run: TailscaleRun = (bin, args, o) =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: o.timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) } satisfies RunResult);
    });
  });

const json = (text: string): Record<string, any> | null => {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};

/** A device's name as its owner knows it: "Pixel 9" rather than "pixel-9.tail1234.ts.net.". */
function deviceName(node: Record<string, any> | undefined): string {
  const host = String(node?.Hostinfo?.Hostname ?? '').trim();
  if (host && host.length <= 64) return host;
  return String(node?.ComputedName || node?.Name || '').replace(/\.$/, '').split('.')[0] || 'a tailnet device';
}

export class TerminalGate {
  private run: TailscaleRun;
  private find: () => string | null;
  private now: () => number;
  private owner: { at: number; userId: number | null; tagged: boolean } | null = null;
  private seen = new Map<string, { at: number; id: Identity | null }>();

  constructor(o: { run?: TailscaleRun; find?: () => string | null; now?: () => number } = {}) {
    this.run = o.run ?? run;
    this.find = o.find ?? findTailscale;
    this.now = o.now ?? Date.now;
  }

  /**
   * May this request use the terminal? `enabled`: the switch for other devices. `unsupported`: why this computer
   * can't run one at all, or null.
   */
  async check(a: Asker, enabled: boolean, unsupported: string | null = null): Promise<Verdict> {
    if (unsupported) return { ok: false, local: false, code: 'unsupported', reason: unsupported };
    if (a.client && isLoopback(a.client)) return { ok: true, local: true, device: 'this computer', login: null };
    if (!a.trusted || !a.client || !isTailnetAddress(a.client)) {
      return {
        ok: false,
        local: false,
        code: 'lan',
        reason: 'The terminal opens only on this computer or over Tailscale. A PIN sign-in on the local network is plain HTTP, which anyone on the network could read.',
      };
    }
    if (!enabled) {
      return { ok: false, local: false, code: 'off', reason: 'The terminal on other devices is off. Turn it on here, or in Settings → Access.' };
    }
    const [owner, id] = await Promise.all([this.ownerOf(), this.identity(a.client)]);
    if (!owner || !id) return { ok: false, local: false, code: 'tailscale', reason: 'Tailscale on this computer could not say who this device belongs to, so the terminal stays closed.' };
    if (owner.tagged) {
      return { ok: false, local: false, code: 'tagged', reason: 'This computer is a tagged device in Tailscale, so no device counts as its owner. The terminal only opens on this computer.' };
    }
    if (id.shared) return { ok: false, local: false, code: 'shared', reason: `${id.device} was shared into your tailnet by someone else. The terminal opens only on your own devices.` };
    if (id.tagged) return { ok: false, local: false, code: 'tagged', reason: `${id.device} is a tagged device, not one of yours. The terminal opens only on your own devices.` };
    if (id.userId === null || id.userId !== owner.userId) {
      return { ok: false, local: false, code: 'not-owner', reason: `${id.device} is signed in to ${id.login ?? 'another Tailscale account'}, not the account this computer uses. The terminal opens only on your own devices.` };
    }
    return { ok: true, local: false, device: id.device, login: id.login };
  }

  /** This computer's Tailscale user. Cached for a minute. */
  private async ownerOf(): Promise<{ userId: number | null; tagged: boolean } | null> {
    if (this.owner && this.now() - this.owner.at < 60_000) return this.owner;
    const bin = this.find();
    if (!bin) return null;
    const st = json((await this.run(bin, ['status', '--json', '--peers=false'], { timeoutMs: 6_000 })).stdout);
    const self = st?.Self;
    if (!self) return null;
    this.owner = { at: this.now(), userId: typeof self.UserID === 'number' ? self.UserID : null, tagged: Array.isArray(self.Tags) && self.Tags.length > 0 };
    return this.owner;
  }

  /** Who a tailnet address belongs to, from Tailscale. Cached for a minute, misses for ten seconds. */
  private async identity(ip: string): Promise<Identity | null> {
    const hit = this.seen.get(ip);
    if (hit && this.now() - hit.at < (hit.id ? 60_000 : 10_000)) return hit.id;
    const bin = this.find();
    let id: Identity | null = null;
    if (bin) {
      const w = json((await this.run(bin, ['whois', '--json', ip], { timeoutMs: 6_000 })).stdout);
      if (w?.Node) {
        id = {
          userId: typeof w.UserProfile?.ID === 'number' ? w.UserProfile.ID : null,
          login: typeof w.UserProfile?.LoginName === 'string' ? w.UserProfile.LoginName : null,
          device: deviceName(w.Node),
          tagged: Array.isArray(w.Node.Tags) && w.Node.Tags.length > 0,
          shared: !!w.Node.Sharer,
        };
      }
    }
    if (this.seen.size > 256) this.seen.clear();
    this.seen.set(ip, { at: this.now(), id });
    return id;
  }
}
