// Phone access through Tailscale: is Clauto served over HTTPS inside the tailnet (`tailscale serve`), and if not,
// what is in the way. Setting it up runs `tailscale serve` for you. Nothing here ever turns on Funnel: Clauto must
// never be reachable from the internet (see SECURITY.md).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isMac, isWin, which } from './platform.ts';
import type { PhoneAccess } from '../../shared/types.ts';

export type { PhoneAccess };

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}
/** Run the Tailscale CLI. `until` sees the output so far; returning true stops the command early. */
export type TailscaleRun = (bin: string, args: string[], o: { timeoutMs: number; until?: (out: string) => boolean }) => Promise<RunResult>;

/** Where Tailscale turns on HTTPS certificates when the CLI didn't say. */
export const ADMIN_DNS_URL = 'https://login.tailscale.com/admin/dns';
/** The HTTPS ports tried, in order: the plain address first, then the usual alternative. */
const PORTS = [443, 8443];

/** The CLI, on PATH or where the installers put it: a service or the app launcher may start Clauto with a short PATH. */
export function findTailscale(): string | null {
  const onPath = which('tailscale');
  if (onPath) return onPath;
  const spots = isWin
    ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]
    : isMac
      ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale']
      : ['/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale', '/snap/bin/tailscale'];
  return spots.find((p) => existsSync(p)) ?? null;
}

const runCli: TailscaleRun = (bin, args, o) =>
  new Promise((resolve) => {
    let out = '';
    let done = false;
    const child = execFile(bin, args, { timeout: o.timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      done = true;
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err && code === null ? err.message : '') });
    });
    const watch = (d: Buffer | string) => {
      out += String(d);
      if (!done && o.until?.(out)) child.kill();
    };
    child.stdout?.on('data', watch);
    child.stderr?.on('data', watch);
  });

/**
 * The page Tailscale prints when serving needs the tailnet admin's consent first. Only Tailscale's own site counts,
 * so whatever else ends up in the output can't become a link in Clauto.
 */
export function consentUrl(output: string): string | null {
  const m = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/.exec(output);
  return m ? m[0].replace(/[.,;:)]+$/, '') : null;
}

/** True for a handler that forwards to this Clauto: plain HTTP to a loopback address on its port. */
export function proxiesTo(proxy: unknown, port: number): boolean {
  if (typeof proxy !== 'string') return false;
  let u: URL;
  try {
    u = new URL(/^[a-z+]+:\/\//i.test(proxy) ? proxy : `http://${proxy}`);
  } catch {
    return false;
  }
  return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && Number(u.port || 80) === port && (u.pathname === '/' || u.pathname === '');
}

interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
}

/** Reads the state from `tailscale status --json` and `tailscale serve status --json`. Pure, for tests. */
export function readState(status: unknown, serve: ServeConfig, port: number): PhoneAccess {
  const s = (status ?? {}) as { BackendState?: string; Self?: { DNSName?: string }; CertDomains?: string[] | null };
  if (s.BackendState !== 'Running') {
    return {
      state: 'stopped',
      detail: s.BackendState === 'NeedsLogin' || s.BackendState === 'NeedsMachineAuth' ? 'Tailscale on this computer is not signed in.' : 'Tailscale is not connected on this computer.',
    };
  }
  const dns = (s.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase();
  if (!dns) return { state: 'error', detail: 'Tailscale did not say what this computer is called. Turn on MagicDNS in the Tailscale admin console.' };
  for (const [hostPort, web] of Object.entries(serve.Web ?? {})) {
    const at = hostPort.lastIndexOf(':');
    const host = hostPort.slice(0, at).toLowerCase();
    const p = Number(hostPort.slice(at + 1));
    if (host !== dns || !Number.isInteger(p) || !proxiesTo(web.Handlers?.['/']?.Proxy, port)) continue;
    return { state: 'ready', url: p === 443 ? `https://${dns}` : `https://${dns}:${p}`, funnel: !!serve.AllowFunnel?.[hostPort] };
  }
  if (!(s.CertDomains ?? []).map((d) => d.toLowerCase()).includes(dns)) return { state: 'no-https', enableUrl: ADMIN_DNS_URL };
  return freePort(serve) === null ? { state: 'busy' } : { state: 'off' };
}

function freePort(serve: ServeConfig): number | null {
  const used = new Set(Object.keys(serve.TCP ?? {}).map(Number));
  return PORTS.find((p) => !used.has(p)) ?? null;
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** Why the CLI failed, said for a person. */
function problem(r: RunResult): string {
  const text = `${r.stderr}\n${r.stdout}`.trim();
  if (/access denied|permission denied|not permitted|operator/i.test(text)) {
    return isWin || isMac
      ? 'Tailscale refused the change. Clauto must run as the user signed in to Tailscale.'
      : 'Tailscale needs permission once. Run `sudo tailscale set --operator=$USER` on this computer, then try again.';
  }
  if (r.code === null && !text) return 'Tailscale did not answer in time.';
  return text.split('\n').find((l) => l.trim())?.trim().slice(0, 300) ?? 'Tailscale failed.';
}

export class Tailscale {
  private cached: { at: number; value: PhoneAccess } | null = null;
  private reading: Promise<PhoneAccess> | null = null;
  private enabling: Promise<PhoneAccess> | null = null;
  /** The consent page Tailscale gave on the last try, kept so a later look still offers it. */
  private consent: string | null = null;

  private port: number;
  private run: TailscaleRun;
  private find: () => string | null;
  private now: () => number;

  /** `port`: the port this Clauto listens on, which Tailscale forwards to. */
  constructor(port: number, run: TailscaleRun = runCli, find: () => string | null = findTailscale, now: () => number = Date.now) {
    this.port = port;
    this.run = run;
    this.find = find;
    this.now = now;
  }

  /** The current state. Cached for a few seconds, so several screens asking at once run the CLI once. */
  status(): Promise<PhoneAccess> {
    if (this.cached && this.now() - this.cached.at < 3_000) return Promise.resolve(this.cached.value);
    this.reading ??= this.read().then(
      (value) => {
        this.cached = { at: this.now(), value };
        this.reading = null;
        return value;
      },
      (e) => {
        this.reading = null;
        throw e;
      },
    );
    return this.reading;
  }

  private async read(): Promise<PhoneAccess> {
    const bin = this.find();
    if (!bin) return { state: 'missing' };
    const st = await this.run(bin, ['status', '--json'], { timeoutMs: 8_000 });
    const status = parse(st.stdout);
    if (!status) {
      // Not running at all: the CLI can't reach its service.
      return /failed to connect|is tailscale running|connection refused|no such file|cannot find|pipe/i.test(st.stderr) || st.code !== 0
        ? { state: 'stopped', detail: 'Tailscale is not running on this computer.' }
        : { state: 'error', detail: problem(st) };
    }
    const sv = await this.run(bin, ['serve', 'status', '--json'], { timeoutMs: 8_000 });
    // Nothing served prints nothing, or `{}`.
    const serve = (sv.stdout.trim() ? parse(sv.stdout) : {}) as ServeConfig | null;
    if (!serve) return { state: 'error', detail: problem(sv) };
    const state = readState(status, serve, this.port);
    if (state.state === 'no-https' && this.consent) return { ...state, enableUrl: this.consent };
    if (state.state !== 'no-https') this.consent = null;
    return state;
  }

  /**
   * Serve Clauto inside the tailnet. Never with Funnel. An address someone published with Funnel is served again
   * as tailnet-only; the state read afterwards says whether Tailscale took Funnel off. A ready setup is left as it is.
   */
  enable(): Promise<PhoneAccess> {
    this.enabling ??= this.doEnable().finally(() => {
      this.enabling = null;
      this.cached = null;
    });
    return this.enabling;
  }

  private async doEnable(): Promise<PhoneAccess> {
    this.cached = null;
    const now = await this.status();
    const funneled = now.state === 'ready' && now.funnel;
    if (now.state !== 'off' && now.state !== 'no-https' && !funneled) return now;
    const bin = this.find();
    if (!bin) return { state: 'missing' };
    let port: number | null;
    if (funneled) {
      port = Number(new URL(now.url).port || 443);
    } else {
      const serve = parse((await this.run(bin, ['serve', 'status', '--json'], { timeoutMs: 8_000 })).stdout.trim() || '{}') as ServeConfig | null;
      port = serve ? freePort(serve) : null;
    }
    if (port === null) return { state: 'busy' };
    // Without HTTPS on the tailnet, the CLI prints a consent page and waits for it: take the link and stop it.
    const r = await this.run(bin, ['serve', '--bg', `--https=${port}`, `http://127.0.0.1:${this.port}`], {
      timeoutMs: now.state === 'no-https' ? 15_000 : 30_000,
      until: (out) => consentUrl(out) !== null,
    });
    const consent = consentUrl(`${r.stdout}\n${r.stderr}`);
    if (consent) {
      this.consent = consent;
      return { state: 'no-https', enableUrl: consent };
    }
    this.cached = null;
    const after = await this.status();
    if (after.state === 'ready') return after;
    if (r.code !== 0) return { state: 'error', detail: problem(r) };
    return after;
  }
}
