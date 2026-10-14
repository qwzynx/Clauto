// Phone access through Tailscale: reading the CLI's state, and setting up `tailscale serve` with a fake CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_DNS_URL, Tailscale, consentUrl, proxiesTo, readState, type TailscaleRun } from '../src/tailscale.ts';

const DNS = 'pc.tail1234.ts.net';
const running = (certs = true) => ({ BackendState: 'Running', Self: { DNSName: `${DNS}.` }, CertDomains: certs ? [DNS] : null });
const served = (port: number, target = 'http://127.0.0.1:4711', funnel = false) => ({
  TCP: { [port]: { HTTPS: true } },
  Web: { [`${DNS}:${port}`]: { Handlers: { '/': { Proxy: target } } } },
  ...(funnel ? { AllowFunnel: { [`${DNS}:${port}`]: true } } : {}),
});

test('readState: served to this port is ready, on the plain address or with its port', () => {
  assert.deepEqual(readState(running(), served(443), 4711), { state: 'ready', url: `https://${DNS}`, funnel: false });
  assert.deepEqual(readState(running(), served(8443, 'localhost:4711'), 4711), { state: 'ready', url: `https://${DNS}:8443`, funnel: false });
  assert.deepEqual(readState(running(), served(443, 'http://127.0.0.1:4711', true), 4711), { state: 'ready', url: `https://${DNS}`, funnel: true });
});

test('readState: something else on 443 leaves 8443, and both taken is busy', () => {
  assert.deepEqual(readState(running(), served(443, 'http://127.0.0.1:3000'), 4711), { state: 'off' });
  const both = { TCP: { 443: {}, 8443: {} }, Web: {} };
  assert.deepEqual(readState(running(), both, 4711), { state: 'busy' });
  assert.deepEqual(readState(running(), {}, 4711), { state: 'off' });
});

test('readState: no certificates, not signed in, not connected', () => {
  assert.deepEqual(readState(running(false), {}, 4711), { state: 'no-https', enableUrl: ADMIN_DNS_URL });
  assert.equal(readState({ BackendState: 'NeedsLogin' }, {}, 4711).state, 'stopped');
  assert.equal(readState({ BackendState: 'Stopped' }, {}, 4711).state, 'stopped');
  assert.equal(readState(null, {}, 4711).state, 'stopped');
});

test('proxiesTo: only plain HTTP to loopback on this port, at the root', () => {
  assert.ok(proxiesTo('http://127.0.0.1:4711', 4711));
  assert.ok(proxiesTo('http://localhost:4711/', 4711));
  assert.ok(proxiesTo('127.0.0.1:4711', 4711));
  assert.ok(!proxiesTo('http://127.0.0.1:4712', 4711));
  assert.ok(!proxiesTo('http://192.168.1.2:4711', 4711));
  assert.ok(!proxiesTo('https+insecure://localhost:4711', 4711));
  assert.ok(!proxiesTo('http://127.0.0.1:4711/sub', 4711));
  assert.ok(!proxiesTo(undefined, 4711));
});

test("consentUrl: only Tailscale's own site", () => {
  const out = 'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nABC123.\n';
  assert.equal(consentUrl(out), 'https://login.tailscale.com/f/serve?node=nABC123');
  assert.equal(consentUrl('see https://evil.example/login.tailscale.com/x'), null);
  assert.equal(consentUrl('nothing here'), null);
});

/** A fake `tailscale` CLI: answers status and serve status from its state, and records what was run. */
function fakeCli(o: { status?: unknown; serve?: object; onServe?: (args: string[]) => { stdout?: string; stderr?: string; code?: number; serve?: object } }) {
  const calls: string[][] = [];
  let serve = o.serve ?? {};
  const run: TailscaleRun = async (_bin, args, opts) => {
    calls.push(args);
    if (args[0] === 'status') return { code: 0, stdout: JSON.stringify(o.status ?? running()), stderr: '' };
    if (args[0] === 'serve' && args[1] === 'status') return { code: 0, stdout: JSON.stringify(serve), stderr: '' };
    const r = o.onServe?.(args) ?? {};
    if (r.serve) serve = r.serve;
    const stdout = r.stdout ?? '';
    // Like the real CLI, stopped early once the caller has what it needs.
    if (opts.until?.(stdout)) return { code: null, stdout, stderr: '' };
    return { code: r.code ?? 0, stdout, stderr: r.stderr ?? '' };
  };
  return { run, calls };
}

test('enable: serves on 443 to this port, never with Funnel', async () => {
  const cli = fakeCli({ onServe: () => ({ serve: served(443) }) });
  const ts = new Tailscale(4711, cli.run, () => 'tailscale');
  assert.deepEqual(await ts.enable(), { state: 'ready', url: `https://${DNS}`, funnel: false });
  const serveCall = cli.calls.find((a) => a[0] === 'serve' && a[1] !== 'status');
  assert.deepEqual(serveCall, ['serve', '--bg', '--https=443', 'http://127.0.0.1:4711']);
  assert.ok(!cli.calls.some((a) => a.includes('funnel')));
});

test('enable: leaves 443 alone when it serves something else', async () => {
  const cli = fakeCli({ serve: served(443, 'http://127.0.0.1:3000'), onServe: () => ({ serve: served(8443) }) });
  const ts = new Tailscale(4711, cli.run, () => 'tailscale');
  assert.deepEqual(await ts.enable(), { state: 'ready', url: `https://${DNS}:8443`, funnel: false });
  assert.ok(cli.calls.some((a) => a.join(' ') === 'serve --bg --https=8443 http://127.0.0.1:4711'));
});

test('enable: without HTTPS, hands back the consent page and keeps offering it', async () => {
  const cli = fakeCli({
    status: running(false),
    onServe: () => ({ stdout: 'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n   https://login.tailscale.com/f/serve?node=n1\n' }),
  });
  let t = 0;
  const ts = new Tailscale(4711, cli.run, () => 'tailscale', () => (t += 10_000));
  assert.deepEqual(await ts.enable(), { state: 'no-https', enableUrl: 'https://login.tailscale.com/f/serve?node=n1' });
  assert.deepEqual(await ts.status(), { state: 'no-https', enableUrl: 'https://login.tailscale.com/f/serve?node=n1' });
});

test('enable: a ready setup is left alone; a Funnel one is served again as tailnet-only', async () => {
  const ready = fakeCli({ serve: served(443) });
  assert.equal((await new Tailscale(4711, ready.run, () => 'tailscale').enable()).state, 'ready');
  assert.ok(!ready.calls.some((a) => a[0] === 'serve' && a[1] !== 'status'));

  const funnel = fakeCli({ serve: served(8443, 'http://127.0.0.1:4711', true), onServe: () => ({ serve: served(8443) }) });
  assert.deepEqual(await new Tailscale(4711, funnel.run, () => 'tailscale').enable(), { state: 'ready', url: `https://${DNS}:8443`, funnel: false });
  assert.ok(funnel.calls.some((a) => a.join(' ') === 'serve --bg --https=8443 http://127.0.0.1:4711'));
});

test('enable: says why the CLI failed, and what is missing', async () => {
  const denied = fakeCli({ onServe: () => ({ code: 1, stderr: 'Access denied: serve config denied' }) });
  const r = await new Tailscale(4711, denied.run, () => 'tailscale').enable();
  assert.equal(r.state, 'error');
  assert.match((r as { detail: string }).detail, /permission|refused/);
  assert.deepEqual(await new Tailscale(4711, denied.run, () => null).enable(), { state: 'missing' });
});

test('status: several asking at once run the CLI once', async () => {
  const cli = fakeCli({ serve: served(443) });
  const ts = new Tailscale(4711, cli.run, () => 'tailscale');
  await Promise.all([ts.status(), ts.status(), ts.status()]);
  assert.equal(cli.calls.filter((a) => a[0] === 'status').length, 1);
});
