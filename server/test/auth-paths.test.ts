import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, scryptSync } from 'node:crypto';
import { Db } from '../src/db.ts';
import { Auth, HostAllowlist, csrfProblem, forwardedClient, hostnameOf, isTrustedAddress } from '../src/auth.ts';
import { PathGuard, resolveBoardFile } from '../src/paths.ts';

const newDb = (name = 'c.db') => new Db(join(mkdtempSync(join(tmpdir(), 'clauto-auth-')), name));

test('trusts localhost and the tailnet only', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '100.64.0.1', '100.101.102.103', '::ffff:100.127.255.254', 'fd7a:115c:a1e0::1'])
    assert.equal(isTrustedAddress(a), true, a);
  for (const a of ['192.168.1.20', '10.0.0.5', '100.63.255.255', '100.128.0.1', '::ffff:192.168.1.2', 'fe80::1', undefined, ''])
    assert.equal(isTrustedAddress(a as string), false, String(a));
});

test('a tailnet peer must also have arrived on a Tailscale address of this machine', () => {
  // The ISP's CGNAT range is 100.64/10 too: such a peer on the LAN reaches a LAN address, not a Tailscale one.
  assert.equal(isTrustedAddress('100.101.1.1', '192.168.1.10'), false);
  assert.equal(isTrustedAddress('100.101.1.1', '::ffff:192.168.1.10'), false);
  assert.equal(isTrustedAddress('100.101.1.1', '100.90.0.5'), true);
  assert.equal(isTrustedAddress('100.101.1.1', '::ffff:100.90.0.5'), true);
  assert.equal(isTrustedAddress('fd7a:115c:a1e0::2', 'fd7a:115c:a1e0::1'), true);
  assert.equal(isTrustedAddress('fd7a:115c:a1e0::2', 'fe80::1'), false);
  assert.equal(isTrustedAddress('100.101.1.1'), true, 'unknown local address keeps the old behaviour');
  assert.equal(isTrustedAddress('127.0.0.1', '192.168.1.10'), true, 'loopback needs no local check');
  assert.equal(isTrustedAddress('192.168.1.5', '100.90.0.5'), false);
});

test('a loopback proxy names its client in X-Forwarded-For or Forwarded, nearest hop last', () => {
  const get = (h: Record<string, string>) => (n: string) => h[n];
  assert.equal(forwardedClient(get({})), undefined);
  assert.equal(forwardedClient(get({ 'x-forwarded-for': '100.64.0.9' })), '100.64.0.9');
  assert.equal(forwardedClient(get({ 'x-forwarded-for': '100.64.0.9, 203.0.113.7' })), '203.0.113.7');
  assert.equal(forwardedClient(get({ 'x-forwarded-for': '203.0.113.7:5555' })), '203.0.113.7');
  assert.equal(forwardedClient(get({ 'x-forwarded-for': '[2001:db8::1]:80' })), '2001:db8::1');
  assert.equal(forwardedClient(get({ forwarded: 'for=192.0.2.60;proto=http, for="[2001:db8:cafe::17]:4711"' })), '2001:db8:cafe::17');
  assert.equal(forwardedClient(get({ forwarded: 'by=203.0.113.43;For=100.100.1.1' })), '100.100.1.1');
  assert.equal(forwardedClient(get({ forwarded: 'for=_hidden' })), '_hidden');
});

test('Host headers: this machine, its addresses and tailnet names; others only when allowed', () => {
  let now = 1_000_000;
  let lookups = 0;
  let addresses = [{ address: '192.168.1.20' }];
  const list = new HostAllowlist(
    'my.example.com, *.corp.test',
    () => now,
    () => (lookups++, { eth0: addresses } as any),
    () => 'Gaming-PC',
  );
  for (const h of ['localhost:4711', 'LOCALHOST', 'app.localhost', '127.0.0.1:5173', '[::1]:4711', '::1', 'box.tail1234.ts.net', 'gaming-pc:4711', 'Gaming-PC.local', '192.168.1.20:4711', 'my.example.com', 'a.corp.test'])
    assert.equal(list.allows(h), true, h);
  for (const h of ['evil.com', 'evil.com:4711', 'localhost.evil.com', '10.9.9.9:4711', 'ts.net.evil.com', undefined, ''])
    assert.equal(list.allows(h as string), false, String(h));
  const seen = lookups;
  assert.ok(seen >= 1 && seen <= 2, 'interfaces are looked up lazily');
  // A new interface (Tailscale starting later) is picked up, but only once per 30 s.
  addresses = [{ address: '192.168.1.20' }, { address: '100.88.0.1' }];
  assert.equal(list.allows('100.88.0.1:4711'), false);
  now += 31_000;
  assert.equal(list.allows('100.88.0.1:4711'), true);
  for (let i = 0; i < 5; i++) list.allows('nope.example');
  assert.equal(lookups, seen + 1, 'a miss refreshes at most once per 30 s');
  assert.equal(hostnameOf('[fe80::1]:80'), 'fe80::1');
  assert.equal(hostnameOf('Example.COM.:8080'), 'example.com');
});

test('changing requests must be same-origin JSON', () => {
  const base = { method: 'POST', host: 'localhost:4711', contentType: 'application/json', hasBody: true };
  assert.equal(csrfProblem(base), null);
  assert.equal(csrfProblem({ ...base, contentType: 'application/json; charset=utf-8' }), null);
  assert.equal(csrfProblem({ ...base, method: 'GET', contentType: undefined }), null);
  assert.equal(csrfProblem({ ...base, origin: 'http://localhost:4711', fetchSite: 'same-origin' }), null);
  assert.equal(csrfProblem({ ...base, fetchSite: 'none' }), null);
  assert.equal(csrfProblem({ ...base, contentType: 'text/plain;charset=UTF-8' })?.status, 415);
  assert.equal(csrfProblem({ ...base, contentType: 'application/x-www-form-urlencoded' })?.status, 415);
  assert.equal(csrfProblem({ ...base, origin: 'https://evil.com' })?.status, 403);
  assert.equal(csrfProblem({ ...base, origin: 'null' })?.status, 403);
  assert.equal(csrfProblem({ ...base, origin: 'http://localhost:9999' })?.status, 403);
  assert.equal(csrfProblem({ ...base, fetchSite: 'cross-site' })?.status, 403);
  assert.equal(csrfProblem({ ...base, fetchSite: 'same-site' })?.status, 403);
  // A DELETE has no body and no content type: it has to prove it is same-origin.
  const empty = { method: 'DELETE', host: 'localhost:4711', hasBody: false };
  assert.equal(csrfProblem(empty)?.status, 415);
  assert.equal(csrfProblem({ ...empty, fetchSite: 'same-origin' })?.status, 415);
  assert.equal(csrfProblem({ ...empty, origin: 'http://localhost:4711' })?.status, 415);
  assert.equal(csrfProblem({ ...empty, fetchSite: 'same-origin', origin: 'http://localhost:4711' }), null);
  assert.equal(csrfProblem({ ...empty, fetchSite: 'same-origin', origin: 'http://evil.com' })?.status, 403);
  assert.equal(csrfProblem({ ...empty, fetchSite: 'same-origin', origin: 'http://localhost:4711', hasBody: true })?.status, 415);
});

test('PIN and cookies', () => {
  const auth = new Auth(newDb());
  assert.equal(auth.pinSet(), false);
  for (const bad of ['12', '4711', '12345', '1234567890123', '12345a', ''])
    assert.throws(() => auth.setPin(bad), /6–12 digits/, bad);
  auth.setPin('471100');
  assert.equal(auth.checkPin('x', '000000'), false);
  assert.equal(auth.checkPin('x', '471100'), true);
  const c = auth.issueCookie();
  assert.equal(auth.verifyCookie(c.value), true);
  assert.equal(auth.verifyCookie(c.value.slice(0, -2) + 'xx'), false);
  assert.equal(auth.verifyCookie(undefined), false);
  auth.setPin('999999'); // rotating the PIN signs every device out
  assert.equal(auth.verifyCookie(c.value), false);
});

test('a PIN of 4 or 5 digits set by an older version still works', () => {
  const db = newDb();
  const salt = randomBytes(16);
  db.setMeta('pinHash', `${salt.toString('hex')}:${scryptSync('4711', salt, 32).toString('hex')}`);
  const auth = new Auth(db);
  assert.equal(auth.pinSet(), true);
  assert.equal(auth.checkPin('x', '4711'), true);
  assert.equal(auth.checkPin('x', '4712'), false);
});

test('a PIN change made by another process signs old cookies out within seconds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-auth-'));
  let now = Date.now();
  const server = new Auth(new Db(join(dir, 'c.db')), () => now);
  server.setPin('123456');
  const cookie = server.issueCookie().value;
  assert.equal(server.verifyCookie(cookie), true);
  new Auth(new Db(join(dir, 'c.db'))).setPin('654321'); // `clauto set-pin`
  assert.equal(server.verifyCookie(cookie), true, 'the secret is re-read every few seconds, not on every request');
  now += 6_000;
  assert.equal(server.verifyCookie(cookie), false);
  assert.equal(server.verifyCookie(server.issueCookie().value), true);
});

test('rate-limits PIN attempts per address', () => {
  const auth = new Auth(newDb());
  auth.setPin('123456');
  for (let i = 0; i < 5; i++) {
    assert.equal(auth.allowAttempt('a'), true);
    auth.checkPin('a', '000000');
  }
  assert.equal(auth.allowAttempt('a'), false);
  assert.equal(auth.allowAttempt('b'), true);
});

test('too many wrong PINs from anywhere lock PIN login for 15 minutes, once notified, and survive a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-auth-'));
  const file = join(dir, 'c.db');
  let now = Date.now();
  const auth = new Auth(new Db(file), () => now);
  auth.setPin('123456');
  let alerts = 0;
  auth.onLockout = () => alerts++;
  // 29 wrong PINs spread over many addresses (each stays under the per-address limit)
  for (let i = 0; i < 29; i++) {
    assert.equal(auth.allowAttempt(`10.0.0.${i}`), true);
    assert.equal(auth.checkPin(`10.0.0.${i}`, '000000'), false);
    now += 10_000;
  }
  assert.equal(alerts, 0);
  assert.equal(auth.allowAttempt('10.0.1.1'), true);
  auth.checkPin('10.0.1.1', '000000'); // the 30th
  assert.equal(alerts, 1);
  assert.equal(auth.allowAttempt('10.0.2.2'), false, 'everyone is locked out, even with the right PIN');
  assert.ok(auth.lockedFor() > 14 * 60_000);
  // a restart doesn't reset it
  const again = new Auth(new Db(file), () => now);
  assert.equal(again.allowAttempt('10.0.2.2'), false);
  now += 14 * 60_000;
  assert.equal(again.allowAttempt('10.0.2.2'), false);
  now += 2 * 60_000;
  assert.equal(again.allowAttempt('10.0.2.2'), true);
  assert.equal(again.lockedFor(), 0);
  assert.equal(alerts, 1);
});

test('failures older than 15 minutes do not count toward the global lock', () => {
  let now = Date.now();
  const auth = new Auth(newDb(), () => now);
  auth.setPin('123456');
  let alerts = 0;
  auth.onLockout = () => alerts++;
  for (let i = 0; i < 40; i++) {
    auth.checkPin(`10.0.0.${i}`, '000000');
    now += 60_000; // one a minute: never 30 inside 15 minutes
  }
  assert.equal(alerts, 0);
  assert.equal(auth.allowAttempt('10.9.9.9'), true);
});

test('path guard allows configured roots only, even through symlinks', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'clauto-guard-'));
  const proj = join(base, 'proj');
  const vault = join(base, 'vault');
  mkdirSync(proj);
  mkdirSync(join(vault, 'Journal'), { recursive: true });
  writeFileSync(join(vault, 'Journal', 'secret.md'), 'x');
  // A junction needs no privilege on Windows; a plain symlink does, so skip that part where it is refused.
  let linked = true;
  try {
    symlinkSync(join(vault, 'Journal'), join(proj, 'sneaky'), process.platform === 'win32' ? 'junction' : undefined);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    linked = false;
  }
  const guard = new PathGuard([], [proj, join(vault, 'Board.md')]);
  assert.equal(guard.allows(join(proj, 'src/a.ts')), true);
  assert.equal(guard.allows(join(vault, 'Board.md')), true);
  assert.equal(guard.allows(join(vault, 'Journal', 'secret.md')), false);
  assert.equal(guard.allows(proj + '-other/x'), false);
  if (!linked) return t.skip('this account may not create symlinks');
  assert.equal(guard.allows(join(proj, 'sneaky', 'secret.md')), false);
});

test('finds the kanban file inside a folder by its frontmatter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-kb-'));
  writeFileSync(join(dir, 'A notes.md'), '# not a board');
  writeFileSync(join(dir, 'B board.md'), '---\n\nkanban-plugin: board\n\n---\n\n## Icebox\n');
  const guard = new PathGuard([], [dir]);
  assert.equal(resolveBoardFile(dir, guard), join(dir, 'B board.md'));
});

test('only the head of each note is read, and the board found is remembered until it goes away', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-kb-'));
  // front matter pushed past the first 400 bytes is not a board's front matter
  writeFileSync(join(dir, 'A late.md'), `${'x'.repeat(500)}\n---\nkanban-plugin: board\n---\n`);
  writeFileSync(join(dir, 'B big.md'), `---\nkanban-plugin: board\n---\n${'y'.repeat(2_000_000)}`);
  const guard = new PathGuard([], [dir]);
  assert.equal(resolveBoardFile(dir, guard), join(dir, 'B big.md'));
  writeFileSync(join(dir, 'AA first.md'), '---\nkanban-plugin: board\n---\n');
  assert.equal(resolveBoardFile(dir, guard), join(dir, 'B big.md'), 'cached');
  renameSync(join(dir, 'B big.md'), join(dir, 'moved.txt'));
  assert.equal(resolveBoardFile(dir, guard), join(dir, 'AA first.md'), 'rescanned once the cached file is gone');
  renameSync(join(dir, 'AA first.md'), join(dir, 'moved2.txt'));
  assert.equal(resolveBoardFile(dir, guard), null);
});

test('a database from a newer Clauto is refused; reopening an up-to-date one changes nothing', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'clauto-db-')), 'c.db');
  const first = new Db(file);
  first.setMeta('keep', 1);
  const version = (first.sql.prepare('SELECT v FROM schema_version').get() as { v: number }).v;
  first.sql.close();
  const second = new Db(file); // nothing re-runs: an ALTER TABLE ADD COLUMN would throw on a second run
  assert.equal(second.getMeta('keep', 0), 1);
  assert.equal((second.sql.prepare('SELECT COUNT(*) AS n FROM schema_version').get() as { n: number }).n, 1);
  second.sql.prepare('UPDATE schema_version SET v = ?').run(version + 1);
  second.sql.close();
  assert.throws(() => new Db(file), /newer version of Clauto/);
});

test('the data folder is private on systems that have file modes', { skip: process.platform === 'win32' }, () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'clauto-mode-')), 'data');
  const saved = process.env.CLAUTO_DATA_DIR;
  process.env.CLAUTO_DATA_DIR = dir;
  try {
    const db = new Db();
    db.setMeta('x', 1);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, 'clauto.db')).mode & 0o777, 0o600);
    db.sql.close();
  } finally {
    if (saved === undefined) delete process.env.CLAUTO_DATA_DIR;
    else process.env.CLAUTO_DATA_DIR = saved;
  }
});
