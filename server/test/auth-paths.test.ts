import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db } from '../src/db.ts';
import { Auth, isTrustedAddress } from '../src/auth.ts';
import { PathGuard, resolveBoardFile } from '../src/paths.ts';

test('trusts localhost and the tailnet only', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '100.64.0.1', '100.101.102.103', '::ffff:100.127.255.254', 'fd7a:115c:a1e0::1'])
    assert.equal(isTrustedAddress(a), true, a);
  for (const a of ['192.168.1.20', '10.0.0.5', '100.63.255.255', '100.128.0.1', '::ffff:192.168.1.2', 'fe80::1', undefined, ''])
    assert.equal(isTrustedAddress(a as string), false, String(a));
});

test('PIN and cookies', () => {
  const db = new Db(join(mkdtempSync(join(tmpdir(), 'clauto-auth-')), 'c.db'));
  const auth = new Auth(db);
  assert.equal(auth.pinSet(), false);
  assert.throws(() => auth.setPin('12'), /4–12 digits/);
  auth.setPin('4711');
  assert.equal(auth.checkPin('x', '0000'), false);
  assert.equal(auth.checkPin('x', '4711'), true);
  const c = auth.issueCookie();
  assert.equal(auth.verifyCookie(c.value), true);
  assert.equal(auth.verifyCookie(c.value.slice(0, -2) + 'xx'), false);
  assert.equal(auth.verifyCookie(undefined), false);
  auth.setPin('9999'); // rotating the PIN signs every device out
  assert.equal(auth.verifyCookie(c.value), false);
});

test('rate-limits PIN attempts per address', () => {
  const db = new Db(join(mkdtempSync(join(tmpdir(), 'clauto-auth-')), 'c.db'));
  const auth = new Auth(db);
  auth.setPin('1234');
  for (let i = 0; i < 5; i++) {
    assert.equal(auth.allowAttempt('a'), true);
    auth.checkPin('a', '0000');
  }
  assert.equal(auth.allowAttempt('a'), false);
  assert.equal(auth.allowAttempt('b'), true);
});

test('path guard allows configured roots only, even through symlinks', () => {
  const base = mkdtempSync(join(tmpdir(), 'clauto-guard-'));
  const proj = join(base, 'proj');
  const vault = join(base, 'vault');
  mkdirSync(proj);
  mkdirSync(join(vault, 'Journal'), { recursive: true });
  writeFileSync(join(vault, 'Journal', 'secret.md'), 'x');
  symlinkSync(join(vault, 'Journal'), join(proj, 'sneaky'));
  const guard = new PathGuard([], [proj, join(vault, 'Board.md')]);
  assert.equal(guard.allows(join(proj, 'src/a.ts')), true);
  assert.equal(guard.allows(join(vault, 'Board.md')), true);
  assert.equal(guard.allows(join(vault, 'Journal', 'secret.md')), false);
  assert.equal(guard.allows(join(proj, 'sneaky', 'secret.md')), false);
  assert.equal(guard.allows(proj + '-other/x'), false);
});

test('finds the kanban file inside a folder by its frontmatter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-kb-'));
  writeFileSync(join(dir, 'A notes.md'), '# not a board');
  writeFileSync(join(dir, 'B board.md'), '---\n\nkanban-plugin: board\n\n---\n\n## Icebox\n');
  const guard = new PathGuard([], [dir]);
  assert.equal(resolveBoardFile(dir, guard), join(dir, 'B board.md'));
});
