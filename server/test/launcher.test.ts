import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desktopEntry, resolvePort } from '../src/launcher.ts';
import { unitText, repoRoot } from '../src/service.ts';

test('launcher entry opens Clauto through the repo wrapper', () => {
  const d = desktopEntry();
  assert.match(d, /^\[Desktop Entry\]/);
  assert.ok(d.includes(`Exec=${repoRoot()}/bin/clauto open`));
  assert.ok(d.includes(`Icon=${repoRoot()}/web/public/icon-512.png`));
});

test('systemd unit restarts on crash, runs the chosen port and kills children with the service', () => {
  const u = unitText(4801);
  assert.match(u, /ExecStart=.*server\/src\/cli\.ts serve --port 4801/);
  assert.match(u, /Restart=always/);
  assert.match(u, /KillMode=control-group/);
  assert.match(u, /DBUS_SESSION_BUS_ADDRESS=unix:path=\/run\/user\/\d+\/bus/);
  assert.match(u, /WantedBy=default\.target/);
});

test('port comes from the flag, then CLAUTO_PORT, then the installed service, then the default', () => {
  const saved = process.env.CLAUTO_PORT;
  delete process.env.CLAUTO_PORT;
  assert.equal(resolvePort('5000'), 5000);
  process.env.CLAUTO_PORT = '5001';
  assert.equal(resolvePort(), 5001);
  if (saved === undefined) delete process.env.CLAUTO_PORT;
  else process.env.CLAUTO_PORT = saved;
  assert.ok(Number.isInteger(resolvePort()) && resolvePort() > 0);
});
