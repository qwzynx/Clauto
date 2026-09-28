import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { desktopEntry, resolvePort, pngToIco, pngToIcns } from '../src/launcher.ts';
import { unitText, plistText, hiddenLauncher, portIn, repoRoot, cliPath, logFile } from '../src/service.ts';
import { which } from '../src/platform.ts';

test('launcher entry opens Clauto through the repo wrapper', () => {
  const d = desktopEntry();
  assert.match(d, /^\[Desktop Entry\]/);
  assert.ok(d.includes(`Exec=${repoRoot()}/bin/clauto open`));
  assert.ok(d.includes(`Icon=${repoRoot()}/web/public/icon-512.png`));
});

test('systemd unit restarts on crash, runs the chosen port and kills children with the service', () => {
  const u = unitText(4801);
  assert.match(u, /ExecStart=.*server\/src\/cli\.ts serve --port 4801 --restart-on-change/);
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

test('launchd agent keeps Clauto alive, starts at login and logs to the data dir', () => {
  const p = plistText(4802);
  assert.match(p, /<key>Label<\/key><string>com\.clauto\.server<\/string>/);
  assert.match(p, /<string>serve<\/string>\s*<string>--port<\/string>\s*<string>4802<\/string>/);
  assert.match(p, /<key>KeepAlive<\/key><true\/>/);
  assert.match(p, /<key>RunAtLoad<\/key><true\/>/);
  assert.ok(p.includes(`<string>${logFile()}</string>`));
});

test('Windows launcher runs node hidden with quoted paths', () => {
  const v = hiddenLauncher(['supervise', '--port', '4803']);
  assert.ok(v.includes(`sh.Run """${process.execPath}"" ""${cliPath()}"" supervise --port 4803", 0, False`));
  assert.match(v, /\r\n/);
});

test('the installed port is read back from every kind of service file', () => {
  assert.equal(portIn(unitText(4801)), 4801);
  assert.equal(portIn(plistText(4802)), 4802);
  assert.equal(portIn(hiddenLauncher(['supervise', '--port', '4803'])), 4803);
  assert.equal(portIn('nothing here'), null);
});

test('icon files wrap the PNG with valid headers', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const ico = pngToIco(png, 192);
  assert.deepEqual([ico.readUInt16LE(2), ico.readUInt16LE(4), ico[6], ico.readUInt32LE(14), ico.readUInt32LE(18)], [1, 1, 192, png.length, 22]);
  assert.ok(ico.subarray(22).equals(png));
  const icns = pngToIcns(png);
  assert.equal(icns.toString('ascii', 0, 4), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  assert.equal(icns.toString('ascii', 8, 12), 'ic09');
  assert.ok(icns.subarray(16).equals(png));
});

test('which finds commands on PATH and returns null for missing ones', () => {
  assert.equal(which('node', dirname(process.execPath)), process.execPath);
  assert.equal(which('definitely-not-a-command-xyz'), null);
});
