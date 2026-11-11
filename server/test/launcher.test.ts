import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { desktopEntry, desktopExecArg, resolvePort, pngToIco, pngToIcns, askHidden, open, type OpenDeps } from '../src/launcher.ts';
import { electronPath } from '../src/widget.ts';
import { unitText, plistText, hiddenLauncher, portIn, repoRoot, cliPath, logFile, systemdQuote, looksLikeClauto, isClautoPid } from '../src/service.ts';
import { which } from '../src/platform.ts';

test('launcher entry opens Clauto with this node, since the launcher has no nvm on PATH', () => {
  const d = desktopEntry();
  assert.match(d, /^\[Desktop Entry\]/);
  // built with join(), so the expected paths use this OS's separators
  assert.ok(d.includes(`Exec=${desktopExecArg(process.execPath)} ${desktopExecArg(cliPath())} open\n`));
  assert.ok(d.includes(`Icon=${join(repoRoot(), 'web/public/icon-512.png')}`));
  // The launcher waits for the window to appear and hands over its activation token.
  assert.match(d, /^StartupNotify=true$/m);
  assert.match(d, /^StartupWMClass=clauto$/m);
  assert.match(d, /^SingleMainWindow=true$/m);
});

test('desktop Exec arguments are quoted only when they need it', () => {
  assert.equal(desktopExecArg('/usr/bin/node'), '/usr/bin/node');
  assert.equal(desktopExecArg('/home/a b/node'), '"/home/a b/node"');
  assert.equal(desktopExecArg('/x/$y"z'), '"/x/\\\\$y\\\\"z"');
  assert.equal(desktopExecArg('/x/100%'), '/x/100%%');
});

test('systemd unit restarts on crash, runs the chosen port and kills children with the service', () => {
  const u = unitText(4801);
  assert.ok(u.includes(`ExecStart=${systemdQuote(process.execPath, true)} ${systemdQuote(cliPath(), true)} serve --port 4801 --restart-on-change\n`));
  assert.match(u, /Restart=always/);
  assert.match(u, /KillMode=control-group/);
  assert.match(u, /DBUS_SESSION_BUS_ADDRESS=unix:path=\/run\/user\/-?\d+\/bus/); // the uid is -1 on Windows
  assert.match(u, /WantedBy=default\.target/);
});

test('systemd unit quotes paths and values, so spaces, quotes, % and $ cannot split or expand them', () => {
  assert.equal(systemdQuote('/usr/bin/node'), '"/usr/bin/node"');
  assert.equal(systemdQuote('/home/my user/Clauto "x"/cli.ts'), '"/home/my user/Clauto \\"x\\"/cli.ts"');
  assert.equal(systemdQuote('C:\\tools\\node.exe'), '"C:\\\\tools\\\\node.exe"');
  assert.equal(systemdQuote('/opt/100%/bin'), '"/opt/100%%/bin"');
  assert.equal(systemdQuote('/opt/$HOME/x', true), '"/opt/$$HOME/x"');
  assert.equal(systemdQuote('/opt/$HOME/x'), '"/opt/$HOME/x"');
  const u = unitText(4801);
  assert.match(u, /^Environment="PATH=.*"$/m);
  assert.match(u, /^Environment="NODE_ENV=production"$/m);
  assert.match(u, /^Environment="DBUS_SESSION_BUS_ADDRESS=unix:path=\/run\/user\/-?\d+\/bus"$/m);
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
  const found = which('node', dirname(process.execPath));
  // Windows finds node.EXE through PATHEXT and its file names don't care about case
  if (process.platform === 'win32') assert.equal(found?.toLowerCase(), process.execPath.toLowerCase());
  else assert.equal(found, process.execPath);
  assert.equal(which('definitely-not-a-command-xyz'), null);
});

test('only a Clauto process is ever killed through the pid file', () => {
  // Windows: tasklist /FO CSV /NH
  assert.equal(looksLikeClauto('"node.exe","1234","Console","1","50,000 K"', true), true);
  assert.equal(looksLikeClauto('"NODE.EXE","1234","Console","1","50,000 K"\r\n', true), true);
  assert.equal(looksLikeClauto('"chrome.exe","1234","Console","1","50,000 K"', true), false);
  assert.equal(looksLikeClauto('INFO: No tasks are running which match the specified criteria.', true), false);
  assert.equal(looksLikeClauto('', true), false);
  // elsewhere: ps -o command=
  assert.equal(looksLikeClauto('/usr/bin/node /home/me/Clauto/server/src/cli.ts serve --port 4711', false), true);
  assert.equal(looksLikeClauto('/usr/bin/python3 server.py', false), false);
  assert.equal(looksLikeClauto('', false), false);
  const node = (pid: number) => (pid === 42 ? (process.platform === 'win32' ? '"node.exe","42"' : 'node /x/server/src/cli.ts supervise') : '');
  assert.equal(isClautoPid(42, node), true);
  assert.equal(isClautoPid(43, node), false, 'no such process');
  for (const bad of [0, -1, NaN, 1.5]) assert.equal(isClautoPid(bad, node), false);
});

test('a secret typed at a terminal is never echoed', async () => {
  const input = new PassThrough();
  let shown = '';
  const output = new Writable({
    write(chunk, _enc, done) {
      shown += chunk.toString();
      done();
    },
  });
  const pending = askHidden(['New PIN: ', 'Repeat: '], { input, output, terminal: true });
  input.write('482915\r');
  input.write('482915\r');
  assert.deepEqual(await pending, ['482915', '482915']);
  assert.match(shown, /New PIN: /);
  assert.match(shown, /Repeat: /);
  assert.ok(!shown.includes('482915'), 'the digits must not reach the screen');
});

test('piped input is read line by line without a terminal', async () => {
  const input = new PassThrough();
  input.end('111222\n111222\nextra\n');
  assert.deepEqual(await askHidden(['a', 'b'], { input, output: new PassThrough() }), ['111222', '111222']);
  const short = new PassThrough();
  short.end('only\n');
  assert.deepEqual(await askHidden(['a', 'b'], { input: short, output: new PassThrough() }), ['only', '']);
});

function openWorld(info: object | Error, post: { ok: boolean } | Error = { ok: true }) {
  const log: string[] = [];
  const deps: OpenDeps = {
    start: async () => void log.push('start'),
    fetch: async (url, init) => {
      const u = String(url);
      log.push(`${init?.method ?? 'GET'} ${u.replace('http://127.0.0.1:4711', '')}${init?.body ? ` ${init.body}` : ''}`);
      const r = u.endsWith('/api/window') ? info : post;
      if (r instanceof Error) throw r;
      return { ok: (r as { ok?: boolean }).ok ?? true, json: async () => r } as Response;
    },
    spawnOwn: (url) => void log.push(`own ${url}`),
    browser: async (url) => void log.push(`browser ${url}`),
  };
  return { log, deps };
}

test('`clauto open` asks the server to open the window when it is not the one that can start it', async () => {
  const w = openWorld({ kind: 'service', runtime: false, installing: false, open: false, mode: 'own' });
  await open(4711, w.deps);
  assert.deepEqual(w.log, ['start', 'GET /api/window', 'POST /api/open-window {}']);
  const app = openWorld({ kind: 'app', runtime: true, installing: false, open: false, mode: 'own' });
  await open(4711, app.deps);
  assert.deepEqual(app.log, ['start', 'GET /api/window', 'POST /api/open-window {}']);
});

test('`clauto open` starts its own window from the CLI when the service has the runtime', async () => {
  const w = openWorld({ kind: 'service', runtime: true, installing: false, open: false, mode: 'own' });
  await open(4711, w.deps);
  assert.deepEqual(w.log, electronPath() ? ['start', 'GET /api/window', 'own http://localhost:4711'] : ['start', 'GET /api/window', 'POST /api/open-window {}']);
});

test('`clauto open` falls back to the browser only when the server cannot be asked', async () => {
  const down = openWorld(new Error('refused'));
  await open(4711, down.deps);
  assert.deepEqual(down.log.at(-1), 'browser http://localhost:4711');
  const refused = openWorld({ kind: 'service', runtime: false, installing: false, open: false, mode: 'browser' }, new Error('reset'));
  await open(4711, refused.deps);
  assert.deepEqual(refused.log.at(-1), 'browser http://localhost:4711');
});
