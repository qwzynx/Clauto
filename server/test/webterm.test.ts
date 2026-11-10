// The in-app terminal: who may open it (the gate), the shells themselves on a real pseudo-terminal, and the API
// end to end through `app.request`, peers simulated the way @hono/node-server reports them.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TailscaleRun } from '../src/tailscale.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-webterm-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_NO_DESKTOP = '1';
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.CLAUTO_CODEX_BIN = join(root, 'no-codex');
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });

const { TerminalGate } = await import('../src/webterm/access.ts');
const { TermSession, TermSessions, shellEnv } = await import('../src/webterm/session.ts');
const { createApp } = await import('../src/app.ts');
const { Db } = await import('../src/db.ts');
const { COOKIE } = await import('../src/auth.ts');

const OWNER = 42;
const PHONE = '100.101.1.2';
const STRANGER = '100.101.1.3';
const SHARED = '100.101.1.4';
const TAGGED = '100.101.1.5';

/** A fake `tailscale` CLI: this computer belongs to OWNER; each address is someone. */
function fakeTailscale(o: { selfTagged?: boolean; calls?: string[][] } = {}): TailscaleRun {
  const nodes: Record<string, unknown> = {
    [PHONE]: { Node: { Name: 'pixel.tail1.ts.net.', Hostinfo: { Hostname: 'Pixel 9' } }, UserProfile: { ID: OWNER, LoginName: 'me@example.com' } },
    [STRANGER]: { Node: { Name: 'laptop.tail1.ts.net.' }, UserProfile: { ID: 7, LoginName: 'friend@example.com' } },
    [SHARED]: { Node: { Name: 'guest.tail1.ts.net.', Sharer: 9 }, UserProfile: { ID: 9, LoginName: 'guest@example.com' } },
    [TAGGED]: { Node: { Name: 'ci.tail1.ts.net.', Tags: ['tag:ci'] }, UserProfile: { ID: 1, LoginName: 'tagged-devices' } },
  };
  return async (_bin, args) => {
    o.calls?.push(args);
    if (args[0] === 'status') return { code: 0, stdout: JSON.stringify({ Self: { UserID: OWNER, Tags: o.selfTagged ? ['tag:server'] : null } }), stderr: '' };
    if (args[0] === 'whois') {
      const n = nodes[args[2]];
      return n ? { code: 0, stdout: JSON.stringify(n), stderr: '' } : { code: 1, stdout: '', stderr: 'no match for IP' };
    }
    return { code: 1, stdout: '', stderr: 'unknown' };
  };
}
const gateWith = (o: Parameters<typeof fakeTailscale>[0] = {}) => new TerminalGate({ run: fakeTailscale(o), find: () => '/usr/bin/tailscale' });

// ---- the gate ---------------------------------------------------------------------------------

test('this computer may always open the terminal, even with it off for other devices', async () => {
  const v = await gateWith().check({ client: '127.0.0.1', trusted: true }, false);
  assert.deepEqual(v, { ok: true, local: true, device: 'this computer', login: null });
});

test('a LAN device signed in with the PIN never gets a shell', async () => {
  const v = await gateWith().check({ client: '192.168.1.20', trusted: false }, true);
  assert.equal(v.ok, false);
  assert.equal(!v.ok && v.code, 'lan');
});

test('an ISP address in 100.64/10 that the API does not trust is refused like the LAN', async () => {
  const v = await gateWith().check({ client: PHONE, trusted: false }, true);
  assert.equal(!v.ok && v.code, 'lan');
});

test('tailnet devices need the switch on', async () => {
  const v = await gateWith().check({ client: PHONE, trusted: true }, false);
  assert.equal(!v.ok && v.code, 'off');
});

test('your own phone on the tailnet gets in, named as Tailscale knows it', async () => {
  const v = await gateWith().check({ client: PHONE, trusted: true }, true);
  assert.deepEqual(v, { ok: true, local: false, device: 'Pixel 9', login: 'me@example.com' });
});

test('another account, a shared-in device and a tagged device are refused', async () => {
  const gate = gateWith();
  const at = (client: string) => gate.check({ client, trusted: true }, true);
  const stranger = await at(STRANGER);
  assert.equal(!stranger.ok && stranger.code, 'not-owner');
  assert.match(!stranger.ok ? stranger.reason : '', /friend@example\.com/);
  const shared = await at(SHARED);
  assert.equal(!shared.ok && shared.code, 'shared');
  const tagged = await at(TAGGED);
  assert.equal(!tagged.ok && tagged.code, 'tagged');
});

test('a tagged computer has no owner, so only it can open a shell', async () => {
  const v = await gateWith({ selfTagged: true }).check({ client: PHONE, trusted: true }, true);
  assert.equal(!v.ok && v.code, 'tagged');
});

test('when Tailscale cannot say who a device is, the terminal stays closed', async () => {
  const unknown = await gateWith().check({ client: '100.101.9.9', trusted: true }, true);
  assert.equal(!unknown.ok && unknown.code, 'tailscale');
  const missing = await new TerminalGate({ find: () => null }).check({ client: PHONE, trusted: true }, true);
  assert.equal(!missing.ok && missing.code, 'tailscale');
});

test('who a device is gets asked once a minute, not on every keystroke', async () => {
  const calls: string[][] = [];
  const gate = gateWith({ calls });
  for (let i = 0; i < 5; i++) await gate.check({ client: PHONE, trusted: true }, true);
  assert.equal(calls.filter((c) => c[0] === 'whois').length, 1);
  assert.equal(calls.filter((c) => c[0] === 'status').length, 1);
});

test('a machine that cannot run it says why before anything else', async () => {
  const v = await gateWith().check({ client: '127.0.0.1', trusted: true }, true, 'no python3');
  assert.equal(!v.ok && v.code, 'unsupported');
});

// ---- the shells -------------------------------------------------------------------------------

/** A viewer that collects what it is sent. */
function collector() {
  const got = { screen: null as string | null, out: '', exit: undefined as number | null | undefined, size: [0, 0] };
  return {
    got,
    viewer: {
      snapshot: (screen: string, cols: number, rows: number) => {
        got.screen = screen;
        got.size = [cols, rows];
      },
      output: (d: string) => (got.out += d),
      exit: (code: number | null) => (got.exit = code),
    },
  };
}
async function until(ok: () => boolean, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const sessions: InstanceType<typeof TermSession>[] = [];
afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
});
const shell = (o: { cols?: number; rows?: number; detachedMs?: number } = {}) => {
  const s = new TermSession({ projectId: 1, dir: root, cols: o.cols ?? 80, rows: o.rows ?? 24, openedBy: 'this computer', argv: ['/bin/sh'], detachedMs: o.detachedMs });
  sessions.push(s);
  return s;
};

test('a shell runs on a real terminal in the project folder, at the size asked for', async () => {
  const s = shell({ cols: 91, rows: 27 });
  const c = collector();
  s.attach(c.viewer);
  s.write('stty size; pwd; echo "ok-$((40+2))"\n');
  await until(() => c.got.out.includes('ok-42'), 'the echo');
  assert.match(c.got.out, /27 91/);
  assert.ok(c.got.out.includes(root));
  assert.equal(c.got.screen, ''); // nothing had been printed yet when it attached
});

test('resizing reaches the program running in it', async () => {
  const s = shell();
  const c = collector();
  s.attach(c.viewer);
  s.resize(120, 33);
  s.write('stty size\n');
  await until(() => c.got.out.includes('33 120'), 'the new size');
  assert.deepEqual([s.cols, s.rows], [120, 33]);
});

test('a viewer that reconnects gets the screen as it was, and only what follows after', async () => {
  const s = shell();
  const first = collector();
  const detach = s.attach(first.viewer);
  s.write('echo before-$((1+1))\n');
  await until(() => first.got.out.includes('before-2'), 'the first output');
  detach();
  const second = collector();
  s.attach(second.viewer);
  await until(() => second.got.screen !== null, 'the snapshot');
  assert.match(second.got.screen!, /before-2/);
  s.write('echo after-$((2+1))\n');
  await until(() => second.got.out.includes('after-3'), 'the live output');
  assert.doesNotMatch(second.got.out, /before-2/);
});

test('the exit code reaches every viewer, and a viewer arriving late still learns it', async () => {
  const s = shell();
  const c = collector();
  s.attach(c.viewer);
  s.write('exit 7\n');
  await until(() => c.got.exit !== undefined, 'the exit');
  assert.equal(c.got.exit, 7);
  const late = collector();
  s.attach(late.viewer);
  await until(() => late.got.exit !== undefined, 'the late exit');
  assert.equal(late.got.exit, 7);
});

test('closing hangs the shell up', async () => {
  const s = shell();
  const c = collector();
  s.attach(c.viewer);
  s.close();
  await until(() => s.exited, 'the hangup');
});

test('a shell nobody watches ends on its own', async () => {
  const s = shell({ detachedMs: 150 });
  await until(() => s.exited, 'the detached timeout', 4000);
});

test('one shell per project, and a cap on how many', async () => {
  const all = new TermSessions();
  try {
    const a = all.open({ projectId: 1, dir: root, cols: 80, rows: 24, openedBy: 'this computer' });
    const again = all.open({ projectId: 1, dir: root, cols: 80, rows: 24, openedBy: 'this computer' });
    assert.equal(a.created, true);
    assert.equal(again.created, false);
    assert.equal(again.session.id, a.session.id);
    for (let i = 2; i <= 6; i++) all.open({ projectId: i, dir: root, cols: 80, rows: 24, openedBy: 'this computer' });
    assert.throws(() => all.open({ projectId: 7, dir: root, cols: 80, rows: 24, openedBy: 'this computer' }), /6 terminals/);
  } finally {
    all.closeAll();
  }
});

test("the shell gets a terminal's environment, not the service's", () => {
  const env = shellEnv({ PATH: '/bin', NODE_ENV: 'production', TMUX: '/tmp/x', HOME: '/home/me' });
  assert.equal(env.NODE_ENV, undefined);
  assert.equal(env.TMUX, undefined);
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.HOME, '/home/me');
});

// ---- the API ----------------------------------------------------------------------------------

type Inst = ReturnType<typeof createApp>;
const apps: Inst[] = [];
afterEach(() => {
  for (const i of apps.splice(0)) i.close();
});
let n = 0;
async function project(inst: Inst, name: string): Promise<number> {
  const dir = mkdtempSync(join(root, 'proj-'));
  const res = await call(inst, '/api/projects', { json: { name, dir, kanbanPath: join(dir, 'Board.md') } });
  assert.equal(res.status, 200);
  return ((await res.json()) as { id: number }).id;
}
async function fixture() {
  const inst = createApp({ db: new Db(join(root, `t${++n}.db`)), terminal: { gate: gateWith(), unsupported: () => null } });
  apps.push(inst);
  return { inst, projectId: await project(inst, 'Proj') };
}
const call = (inst: Inst, path: string, o: { method?: string; json?: unknown; addr?: string; local?: string; headers?: Record<string, string>; body?: string } = {}) =>
  inst.app.request(
    path,
    {
      method: o.method ?? (o.json !== undefined || o.body !== undefined ? 'POST' : 'GET'),
      headers: { host: 'localhost:4711', ...(o.json !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers },
      body: o.json !== undefined ? JSON.stringify(o.json) : o.body,
    },
    { incoming: { socket: { remoteAddress: o.addr ?? '127.0.0.1', localAddress: o.local } } },
  );
const phone = { addr: PHONE, local: '100.101.0.1' };
/** A response's JSON, for reading fields in the asserts. */
const json = (r: Response | Promise<Response>): Promise<any> => Promise.resolve(r).then((x) => x.json());

test('the API: off for the phone until turned on, then it opens, and a stranger can neither use nor enable it', async () => {
  const { inst, projectId } = await fixture();
  const before = await json(call(inst, '/api/terminal', phone));
  assert.equal(before.access.ok, false);
  assert.equal(before.access.code, 'off');
  assert.deepEqual(before.sessions, []);

  const refused = await call(inst, '/api/terminal/enabled', { method: 'PUT', json: { enabled: true }, addr: STRANGER, local: '100.101.0.1' });
  assert.equal(refused.status, 403);

  assert.equal((await call(inst, '/api/terminal/enabled', { method: 'PUT', json: { enabled: true }, ...phone })).status, 200);
  const open = await call(inst, '/api/terminal/sessions', { json: { projectId, cols: 60, rows: 20 }, ...phone });
  assert.equal(open.status, 200);
  const { session, created } = await json(open);
  assert.equal(created, true);
  assert.equal(session.openedBy, 'Pixel 9');

  const stranger = await call(inst, `/api/terminal/sessions/${session.id}/input`, { json: { data: 'id\n' }, addr: STRANGER, local: '100.101.0.1' });
  assert.equal(stranger.status, 403);
});

test('the API: a PIN-signed LAN device is refused even with a valid sign-in', async () => {
  const { inst, projectId } = await fixture();
  inst.auth.setPin('123456');
  const cookie = `${COOKIE}=${inst.auth.issueCookie().value}`;
  // Signed in: the rest of the API answers this device.
  assert.equal((await call(inst, '/api/state', { addr: '192.168.1.20', headers: { cookie } })).status, 200);
  const r = await call(inst, '/api/terminal/sessions', { json: { projectId }, addr: '192.168.1.20', headers: { cookie } });
  assert.equal(r.status, 403);
  assert.equal((await json(r)).code, 'lan');
});

test('the API: keystrokes must be same-origin JSON, like every other change', async () => {
  const { inst, projectId } = await fixture();
  const { session } = await json(call(inst, '/api/terminal/sessions', { json: { projectId } }));
  const form = await call(inst, `/api/terminal/sessions/${session.id}/input`, { body: 'data=id', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 415);
  const crossSite = await call(inst, `/api/terminal/sessions/${session.id}/input`, { json: { data: 'id\n' }, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
  const stream = await call(inst, `/api/terminal/sessions/${session.id}/stream`, { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(stream.status, 403);
});

test('the API: the stream starts with the screen and carries what the shell prints', async () => {
  const { inst, projectId } = await fixture();
  const { session } = await json(call(inst, '/api/terminal/sessions', { json: { projectId, cols: 70, rows: 20 } }));
  const res = await call(inst, `/api/terminal/sessions/${session.id}/stream`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let text = '';
  const read = async (want: RegExp) => {
    const end = Date.now() + 8000;
    while (!want.test(text)) {
      if (Date.now() > end) throw new Error(`stream never showed ${want}: ${text.slice(-400)}`);
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
  };
  await read(/event: snapshot/);
  assert.match(text, /"cols":70,"rows":20/);
  assert.equal((await call(inst, `/api/terminal/sessions/${session.id}/input`, { json: { data: 'echo "streamed-$((3*3))"\n' } })).status, 200);
  await read(/streamed-9/);
  assert.equal((await call(inst, `/api/terminal/sessions/${session.id}`, { method: 'DELETE', json: {} })).status, 200);
  await read(/event: exit/);
  await reader.cancel();
});

test('the API: turning it off ends the shells other devices opened, not the one on this computer', async () => {
  const { inst, projectId } = await fixture();
  const other = { id: await project(inst, 'Other') };
  await call(inst, '/api/terminal/enabled', { method: 'PUT', json: { enabled: true } });
  const fromPhone = (await json(call(inst, '/api/terminal/sessions', { json: { projectId }, ...phone }))).session;
  const here = (await json(call(inst, '/api/terminal/sessions', { json: { projectId: other.id } }))).session;
  const off = await json(call(inst, '/api/terminal/enabled', { method: 'PUT', json: { enabled: false }, ...phone }));
  assert.equal(off.ended, 1);
  await until(() => inst.terminal.sessions.get(fromPhone.id)?.exited === true, 'the phone shell to end');
  assert.equal(inst.terminal.sessions.get(here.id)?.exited, false);
});
