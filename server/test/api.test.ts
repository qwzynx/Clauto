// The HTTP API end to end through `app.request`: the request guard, who is trusted, settings
// validation and the data controls. Peers are simulated the way @hono/node-server reports them.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppState, ModelOptions, Settings } from '../../shared/types.ts';

const root = mkdtempSync(join(tmpdir(), 'clauto-api-'));
process.env.CLAUTO_DATA_DIR = join(root, 'data');
process.env.CLAUTO_NO_DESKTOP = '1';
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
// No Codex CLI here: adding Codex checks it, and that must answer at once.
process.env.CLAUTO_CODEX_BIN = join(root, 'no-codex');
mkdirSync(process.env.CLAUTO_DATA_DIR, { recursive: true });

const { createApp } = await import('../src/app.ts');
const { Db } = await import('../src/db.ts');
const { rememberReviewWork, recordPushedReview } = await import('../src/autopilot/report.ts');

type Inst = ReturnType<typeof createApp>;
let n = 0;
const live: Inst[] = [];
afterEach(() => {
  for (const i of live.splice(0)) i.close();
});

function fixture(options: { openTerminal?: (dir: string) => Promise<void> } = {}) {
  const inst = createApp({ db: new Db(join(root, `c${++n}.db`)), ...options });
  live.push(inst);
  return inst;
}

interface Opts {
  method?: string;
  headers?: Record<string, string>;
  /** Sent as JSON, with the content type a browser would use. */
  json?: unknown;
  body?: string;
  addr?: string;
  local?: string;
}
const call = async (inst: Inst, path: string, o: Opts = {}) =>
  inst.app.request(
    path,
    {
      method: o.method ?? (o.json !== undefined || o.body !== undefined ? 'POST' : 'GET'),
      headers: { ...(o.json !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers },
      body: o.json !== undefined ? JSON.stringify(o.json) : o.body,
    },
    { incoming: { socket: { remoteAddress: o.addr ?? '127.0.0.1', localAddress: o.local } } },
  );
const put = (inst: Inst, json: unknown, o: Opts = {}) => call(inst, '/api/settings', { method: 'PUT', json, ...o });

let ids = 0;
function run(inst: Inst, f: { projectId?: number | null; status?: string; ageDays?: number; prompt?: string; log?: string; cost?: number } = {}) {
  const startedAt = Date.now() - (f.ageDays ?? 0) * 86_400_000;
  const r = inst.db.sql
    .prepare(
      `INSERT INTO runs (kind, project_id, provider, model, effort, preset, prompt, appended, features, status, started_at, ended_at, result_text, structured, tokens, cost_units, estimate, error, log)
       VALUES ('prompt', ?, 'claude', 'sonnet', 'low', 'low', ?, 'appended', '{"len":3}', ?, ?, ?, 'the answer', '{"a":1}', '{"in":5}', ?, '{"units":{"lo":1,"mid":2,"hi":3}}', 'oops', ?)`,
    )
    .run(f.projectId ?? null, f.prompt ?? `prompt ${++ids}`, f.status ?? 'done', startedAt, startedAt + 1000, f.cost ?? 7, f.log ?? 'LOG-TEXT');
  return Number(r.lastInsertRowid);
}
const task = (inst: Inst, projectId: number, state: string) =>
  inst.db.sql
    .prepare('INSERT INTO tasks (project_id, card_id, title, round, state, created_at, updated_at) VALUES (?, ?, ?, 1, ?, 1, 1)')
    .run(projectId, `c${++ids}`, 'a card', state);
const event = (inst: Inst, projectId: number, ageDays: number) =>
  inst.db.sql
    .prepare("INSERT INTO board_events (ts, project_id, card_id, title, to_lane, actor) VALUES (?, ?, 'c', 'a card', 'Done', 'ai')")
    .run(Date.now() - ageDays * 86_400_000, projectId);
const snapshot = (inst: Inst, ageDays: number) =>
  inst.db.sql.prepare("INSERT INTO usage_snapshots (ts, window_pct, week_pct, source) VALUES (?, 5, 5, 'server')").run(Date.now() - ageDays * 86_400_000);
const count = (inst: Inst, table: string, where = '1') => (inst.db.sql.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;

async function addProject(inst: Inst, name = 'Proj') {
  const dir = mkdtempSync(join(root, 'proj-'));
  const res = await call(inst, '/api/projects', { json: { name, dir, kanbanPath: join(dir, 'Board.md') } });
  assert.equal(res.status, 200);
  return (await res.json()) as { id: number; kanbanPath: string; dir: string };
}

test('project run mode defaults to auto and validates desktop/web overrides', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  assert.equal(inst.db.getProject(p.id)!.runMode, 'auto');
  for (const runMode of ['desktop', 'web', 'auto']) {
    const res = await call(inst, `/api/projects/${p.id}`, { method: 'PUT', json: { ...inst.db.getProject(p.id), runMode } });
    assert.equal(res.status, 200);
    assert.equal(inst.db.getProject(p.id)!.runMode, runMode);
  }
  const invalid = await call(inst, `/api/projects/${p.id}`, { method: 'PUT', json: { ...inst.db.getProject(p.id), runMode: 'unknown' } });
  assert.equal(invalid.status, 400);
  assert.equal(inst.db.getProject(p.id)!.runMode, 'auto');
});

test('project terminal opens the saved directory and rejects missing projects and folders', async () => {
  const opened: string[] = [];
  const inst = fixture({ openTerminal: async (dir) => { opened.push(dir); } });
  const p = await addProject(inst);
  const res = await call(inst, `/api/projects/${p.id}/terminal`, { json: { dir: root } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.deepEqual(opened, [p.dir]);
  assert.equal((await call(inst, '/api/projects/999999/terminal', { json: {} })).status, 404);
  inst.db.updateProject(p.id, { ...inst.db.getProject(p.id)!, dir: join(root, 'missing-directory') });
  assert.equal((await call(inst, `/api/projects/${p.id}/terminal`, { json: {} })).status, 400);
  assert.deepEqual(opened, [p.dir]);
});

test('project terminal reports launch errors', async () => {
  const inst = fixture({ openTerminal: async () => { throw new Error('Terminal unavailable'); } });
  const p = await addProject(inst);
  const res = await call(inst, `/api/projects/${p.id}/terminal`, { json: {} });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'Terminal unavailable' });
});

// --- the request guard ---

test('a Host that is not this machine is refused: DNS rebinding', async () => {
  const inst = fixture();
  const res = await call(inst, '/api/state', { headers: { host: 'evil.example.com:4711' } });
  assert.equal(res.status, 403);
  const { error } = (await res.json()) as { error: string };
  assert.match(error, /^Host not allowed/);
  assert.match(error, /CLAUTO_ALLOWED_HOSTS/);
  // even where the page would otherwise be trusted (localhost peer) or the PIN is known
  assert.equal((await call(inst, '/api/auth/status', { headers: { host: 'evil.example.com' } })).status, 403);
});

test('this machine\'s own names and addresses are accepted', async () => {
  const inst = fixture();
  const hosts = ['localhost:4711', 'localhost:5173', '127.0.0.1:4711', '[::1]:4711', 'app.localhost', 'mybox.tail1a2b.ts.net', hostname(), `${hostname()}.local:4711`];
  const lan = Object.values(networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4');
  if (lan) hosts.push(`${lan.address}:4711`);
  for (const host of hosts) assert.equal((await call(inst, '/api/state', { headers: { host } })).status, 200, host);
});

test('CLAUTO_ALLOWED_HOSTS adds names', async () => {
  process.env.CLAUTO_ALLOWED_HOSTS = 'clauto.home.example, *.lan.test';
  try {
    const inst = fixture();
    assert.equal((await call(inst, '/api/state', { headers: { host: 'clauto.home.example:8080' } })).status, 200);
    assert.equal((await call(inst, '/api/state', { headers: { host: 'pc.lan.test' } })).status, 200);
    assert.equal((await call(inst, '/api/state', { headers: { host: 'other.example' } })).status, 403);
  } finally {
    delete process.env.CLAUTO_ALLOWED_HOSTS;
  }
});

test('changes must be JSON from the same origin', async () => {
  const inst = fixture();
  const body = JSON.stringify({ prompt: 'hi', dial: 0.5 });
  // a cross-site <form> can send text/plain without a preflight
  const plain = await call(inst, '/api/estimate', { method: 'POST', body, headers: { 'content-type': 'text/plain;charset=UTF-8' } });
  assert.equal(plain.status, 415);
  assert.equal((await call(inst, '/api/estimate', { method: 'POST', body })).status, 415, 'a string body defaults to text/plain');
  const json = { 'content-type': 'application/json' };
  assert.equal((await call(inst, '/api/estimate', { method: 'POST', body, headers: { ...json, origin: 'https://evil.example.com' } })).status, 403);
  assert.equal((await call(inst, '/api/estimate', { method: 'POST', body, headers: { ...json, origin: 'null' } })).status, 403);
  assert.equal((await call(inst, '/api/estimate', { method: 'POST', body, headers: { ...json, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call(inst, '/api/estimate', { method: 'POST', body, headers: { ...json, 'sec-fetch-site': 'same-site' } })).status, 403);
  // the web UI, and the Vite dev server in front of it (Host and Origin are both localhost:5173)
  const ok = await call(inst, '/api/estimate', {
    method: 'POST', body, headers: { ...json, host: 'localhost:5173', origin: 'http://localhost:5173', 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '::1' },
  });
  assert.equal(ok.status, 200);
  assert.equal((await call(inst, '/api/estimate', { method: 'POST', body, headers: json })).status, 200, 'a script with no Origin is fine');
});

test('a DELETE with no body must prove it is same-origin', async () => {
  const inst = fixture();
  const path = '/api/projects/999/try';
  assert.equal((await call(inst, path, { method: 'DELETE' })).status, 415);
  assert.equal((await call(inst, path, { method: 'DELETE', headers: { 'sec-fetch-site': 'same-origin' } })).status, 415);
  const same = { host: 'localhost:5173', origin: 'http://localhost:5173', 'sec-fetch-site': 'same-origin' };
  assert.equal((await call(inst, path, { method: 'DELETE', headers: same })).status, 200);
  assert.equal((await call(inst, path, { method: 'DELETE', headers: { ...same, origin: 'http://evil.example.com' } })).status, 403);
});

test('bad bodies and unknown paths answer in JSON', async () => {
  const inst = fixture();
  const json = { 'content-type': 'application/json' };
  const bad = await call(inst, '/api/estimate', { method: 'POST', body: '{nope', headers: json });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'Invalid JSON' });
  const list = await call(inst, '/api/estimate', { method: 'POST', body: '[1]', headers: json });
  assert.equal(list.status, 400);
  const missing = await call(inst, '/api/definitely/not/here');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'not found' });
  assert.equal((await call(inst, '/api/definitely/not/here', { json: {} })).status, 404);
});

test('a bug in a route is a 500 that does not leak details; a route\'s own message stays a 400', async () => {
  const inst = fixture();
  const log = console.error;
  console.error = () => {};
  try {
    inst.db.getSettings = () => {
      throw new TypeError('x.y is not a function');
    };
    const res = await call(inst, '/api/settings');
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'Internal error — see the server log' });
    inst.db.getSettings = () => {
      throw new Error('Something a person can act on');
    };
    const msg = await call(inst, '/api/settings');
    assert.equal(msg.status, 400);
    assert.deepEqual(await msg.json(), { error: 'Something a person can act on' });
  } finally {
    console.error = log;
  }
});

// --- who is trusted ---

test('a loopback proxy is judged by the client it forwards for', async () => {
  const inst = fixture();
  const state = (headers: Record<string, string>, addr = '127.0.0.1', local?: string) => call(inst, '/api/state', { headers, addr, local }).then((r) => r.status);
  assert.equal(await state({}), 200);
  assert.equal(await state({ 'x-forwarded-for': '203.0.113.9' }), 401, 'funnel, ngrok, a LAN device through the dev server');
  assert.equal(await state({ 'x-forwarded-for': '192.168.1.40' }), 401);
  assert.equal(await state({ 'x-forwarded-for': '100.100.1.2' }), 200, 'tailscale serve');
  assert.equal(await state({ 'x-forwarded-for': 'fd7a:115c:a1e0::5' }), 200);
  assert.equal(await state({ 'x-forwarded-for': '::1' }), 200, 'this computer through the dev server');
  assert.equal(await state({ 'x-forwarded-for': '100.100.1.2, 203.0.113.9' }), 401, 'the nearest hop is the right-most');
  assert.equal(await state({ 'x-forwarded-for': '203.0.113.9, 100.100.1.2' }), 200);
  assert.equal(await state({ forwarded: 'for=203.0.113.9' }), 401);
  assert.equal(await state({ forwarded: 'for="[2001:db8::1]:4711"' }), 401);
  assert.equal(await state({ forwarded: 'for=100.100.1.2' }), 200);
  assert.equal(await state({ 'x-forwarded-for': 'garbage' }), 401, 'junk never raises trust');
  // only a loopback peer may vouch for someone else
  assert.equal(await state({ 'x-forwarded-for': '127.0.0.1' }, '192.168.1.50'), 401);
  assert.equal(await state({ 'x-forwarded-for': '100.100.1.2' }, '192.168.1.50'), 401);
  // the forwarded client is judged on its own: the proxy's local address doesn't matter
  assert.equal(await state({ 'x-forwarded-for': '100.100.1.2' }, '127.0.0.1', '127.0.0.1'), 200);
});

test('a tailnet-range peer is trusted only when it reached a Tailscale address', async () => {
  const inst = fixture();
  const state = (addr: string, local?: string) => call(inst, '/api/state', { addr, local }).then((r) => r.status);
  assert.equal(await state('100.100.1.2', '100.90.0.5'), 200);
  assert.equal(await state('100.100.1.2', '::ffff:100.90.0.5'), 200);
  assert.equal(await state('100.100.1.2'), 200, 'local address unknown');
  assert.equal(await state('100.100.1.2', '192.168.1.10'), 401, 'ISP CGNAT on the LAN');
  assert.equal(await state('::ffff:100.100.1.2', '::ffff:192.168.1.10'), 401);
  assert.equal(await state('192.168.1.50', '100.90.0.5'), 401);
  const status = await call(inst, '/api/auth/status', { addr: '100.100.1.2', local: '192.168.1.10' });
  assert.deepEqual(await status.json(), { authed: false, trusted: false, pinSet: false });
});

test('PIN login is limited per client, by the forwarded address behind a proxy, and locked globally', async () => {
  const inst = fixture();
  assert.equal((await call(inst, '/api/pin', { json: { pin: '123456' } })).status, 200);
  const toasts: string[] = [];
  inst.hub.subscribe((e) => e.type === 'toast' && toasts.push(e.title));
  const login = (ip: string, pin = '000000') => call(inst, '/api/auth/pin', { json: { pin }, headers: { 'x-forwarded-for': ip } }).then((r) => r.status);
  for (let i = 0; i < 5; i++) assert.equal(await login('203.0.113.1'), 401);
  assert.equal(await login('203.0.113.1'), 429);
  assert.equal(await login('203.0.113.1', '123456'), 429);
  assert.equal(await login('203.0.113.2', '123456'), 200, 'another client is not held back');
  // 30 wrong PINs from anywhere lock everyone, once, and tell the owner once
  for (let i = 0; i < 24; i++) assert.equal(await login(`198.51.100.${i}`), 401);
  assert.equal(toasts.length, 0);
  assert.equal(await login('198.51.100.200'), 401);
  assert.deepEqual(toasts, ['PIN sign-in locked']);
  const locked = await call(inst, '/api/auth/pin', { json: { pin: '123456' }, headers: { 'x-forwarded-for': '198.51.100.201' } });
  assert.equal(locked.status, 429);
  assert.match(((await locked.json()) as { error: string }).error, /locked/);
  assert.deepEqual(toasts, ['PIN sign-in locked']);
  // this computer is unaffected
  assert.equal((await call(inst, '/api/state')).status, 200);
});

test('the native file dialog only opens for this computer, even behind a proxy', async () => {
  const inst = fixture();
  const res = await call(inst, '/api/pick-path', { json: {}, headers: { 'x-forwarded-for': '100.100.1.2' } });
  assert.deepEqual(await res.json(), { unsupported: true });
});

test('the port of the plain addresses comes from the Host header or the proxy, not the internal URL', async () => {
  const inst = fixture();
  const port = async (headers: Record<string, string>) => ((await (await call(inst, '/api/system', { headers })).json()) as { port: number }).port;
  assert.equal(await port({ host: 'localhost:4711' }), 4711);
  assert.equal(await port({ host: 'localhost:5173', 'x-forwarded-port': '5173' }), 5173);
  assert.equal(await port({ host: 'box.tail1a2b.ts.net', 'x-forwarded-proto': 'http' }), 80);
  // Through tailscale serve the browser is on HTTPS; the plain addresses are still this server's own port.
  assert.equal(await port({ host: 'box.tail1a2b.ts.net', 'x-forwarded-proto': 'https' }), 4711);
  assert.equal(await port({ host: 'box.tail1a2b.ts.net', 'x-forwarded-port': '8443', 'x-forwarded-proto': 'https' }), 4711);
  assert.equal(await port({ host: 'localhost' }), 80);
});

// --- settings ---

test('settings: a bad field rejects the whole request and saves nothing', async () => {
  const inst = fixture();
  const before = JSON.stringify(inst.db.getSettings());
  const bad: [unknown, RegExp][] = [
    [{ activeHours: { enabled: true, start: '25:00', end: '07:00' } }, /activeHours\.start/],
    [{ activeHours: { start: '9:00' } }, /activeHours\.start/],
    [{ activeHours: { end: '07:60' } }, /activeHours\.end/],
    [{ activeHours: 'always' }, /activeHours/],
    [{ windowBudgetPct: 'lots' }, /windowBudgetPct/],
    [{ weeklyCapPct: null }, /weeklyCapPct/],
    [{ apiWindowUsd: Infinity }, /apiWindowUsd/],
    [{ weeklyDays: [1, 2, 3] }, /weeklyDays/],
    [{ weeklyDays: [10, 10, 10, 10, 10, 10, -5] }, /weeklyDays/],
    [{ weeklyDays: [10, 10, 10, 10, 10, 10, 'x'] }, /weeklyDays/],
    [{ retentionDays: 15 }, /retentionDays/],
    [{ retentionDays: -1 }, /retentionDays/],
    [{ ladder: [] }, /ladder/],
    [{ ladder: [{ model: '', effort: 'low' }, { model: 'sonnet', effort: 'huge' }] }, /ladder/],
    [{ ladder: 'sonnet' }, /ladder/],
    [{ ideas: { model: '', effort: 'huge' } }, /ideas/],
    [{ billing: 'free' }, /billing/],
    [{ defaultProvider: 'gemini' }, /defaultProvider/],
    [{ codexLadder: [] }, /codexLadder/],
    [{ codexLadder: [{ model: 'gpt-5-codex', effort: 'huge' }] }, /codexLadder/],
    [{ codexIdeas: { model: '' } }, /codexIdeas/],
    [{ range: 'all' }, /range/],
    [{ range: { max: { model: 'opus', effort: 'huge' } } }, /range\.max/],
    [{ codexRange: { min: { model: '' } } }, /codexRange\.min/],
    [{ codexLimits: 'lots' }, /codexLimits/],
    [{ codexLimits: { weeklyCapPct: 'x' } }, /codexLimits\.weeklyCapPct/],
    [{ codexLimits: { weeklyDays: [1, 2] } }, /codexLimits\.weeklyDays/],
    [{ economyNote: {} }, /economyNote/],
    [{ notifications: [] }, /notifications/],
    [{ windowBudgetPct: 50, activeHours: { start: 'nope' } }, /activeHours/], // the good field alongside is not applied either
    [{ windowStart: { mode: 'sometimes' } }, /windowStart\.mode/],
    [{ windowStart: { goals: [{ at: '8:00', leftMin: 180, days: [0] }] } }, /windowStart\.goals\[0\]\.at/],
    [{ windowStart: { goals: [{ at: '08:00', leftMin: 400, days: [0] }] } }, /leftMin/],
    [{ windowStart: { goals: [{ at: '08:00', leftMin: 180, days: [] }] } }, /at least one day/],
    [{ windowStart: { goals: [{ at: '08:00', leftMin: 180, days: [7] }] } }, /days/],
    [{ windowStart: { goals: Array.from({ length: 13 }, () => ({ at: '08:00', leftMin: 180, days: [0] })) } }, /up to 12 goals/],
    [{ codexWindowStart: { days: [{ date: 'tomorrow', goals: null }] } }, /codexWindowStart\.days\[0\]\.date/],
  ];
  for (const [body, why] of bad) {
    const res = await put(inst, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(((await res.json()) as { error: string }).error, why, JSON.stringify(body));
    assert.equal(JSON.stringify(inst.db.getSettings()), before, `nothing saved for ${JSON.stringify(body)}`);
  }
  for (const body of [null, [], 'text', 5]) {
    assert.equal((await put(inst, body)).status, 400, JSON.stringify(body));
  }
  assert.equal(JSON.stringify(inst.db.getSettings()), before);
});

test('settings: a partial update merges with what is stored, numbers are clamped, unknown keys ignored', async () => {
  const inst = fixture();
  const prev = inst.db.getSettings();
  const res = await put(inst, {
    windowBudgetPct: 150,
    weeklyCapPct: 0,
    probeIntervalMin: 500,
    apiWeekUsd: 0,
    retentionDays: 30,
    weeklyRamp: 'true',
    activeHours: { enabled: true, end: '06:30' },
    notifications: { done: true, bogus: true },
    ladder: [{ model: ' haiku ', effort: 'low' }, { model: '', effort: 'low' }, { model: 'opus', effort: 'max' }],
    ideas: { effort: 'high' },
    codexLadder: [{ model: ' gpt-5-codex ', effort: 'max' }, { model: '', effort: 'low' }, { model: 'gpt-5-codex-mini', effort: 'low' }],
    codexIdeas: { model: 'gpt-5-codex-mini' },
    range: { min: { model: ' sonnet ', effort: 'low' }, max: { model: 'opus', effort: 'high' } },
    codexRange: { max: { model: 'gpt-5-codex', effort: 'max' } },
    perProviderLimits: 'true',
    codexLimits: { windowBudgetPct: 300, weeklyRamp: true },
    economyNote: '  be brief  ',
    evil: 'dropped',
    version: 'ignored',
  });
  assert.equal(res.status, 200);
  const { settings } = (await res.json()) as { settings: Record<string, any> };
  assert.equal(settings.windowBudgetPct, 100);
  assert.equal(settings.weeklyCapPct, 1);
  assert.equal(settings.probeIntervalMin, 120);
  assert.equal(settings.apiWeekUsd, 0.1);
  assert.equal(settings.retentionDays, 30);
  assert.equal(settings.weeklyRamp, true);
  assert.deepEqual(settings.activeHours, { enabled: true, start: prev.activeHours.start, end: '06:30' });
  assert.deepEqual(settings.notifications, { ...prev.notifications, done: true });
  assert.deepEqual(settings.ladder, [{ model: 'haiku', effort: 'low' }, { model: 'opus', effort: 'max' }]);
  assert.deepEqual(settings.ideas, { model: prev.ideas.model, effort: 'high' });
  // Codex has no "max": it runs as its strongest effort.
  assert.deepEqual(settings.codexLadder, [{ model: 'gpt-5-codex', effort: 'xhigh' }, { model: 'gpt-5-codex-mini', effort: 'low' }]);
  assert.deepEqual(settings.codexIdeas, { model: 'gpt-5-codex-mini', effort: prev.codexIdeas.effort });
  assert.deepEqual(settings.range, { min: { model: 'sonnet', effort: 'low' }, max: { model: 'opus', effort: 'high' } });
  // An end left out stays open; Codex's "max" is its strongest effort.
  assert.deepEqual(settings.codexRange, { min: null, max: { model: 'gpt-5-codex', effort: 'xhigh' } });
  assert.equal(settings.perProviderLimits, true);
  assert.deepEqual(settings.codexLimits, { ...prev.codexLimits, windowBudgetPct: 100, weeklyRamp: true });
  assert.equal(settings.economyNote, 'be brief');
  assert.equal(settings.evil, undefined);
  assert.equal(settings.version, undefined);
  assert.deepEqual(inst.db.getSettings(), settings);
  // untouched fields stay
  assert.equal(settings.billing, prev.billing);
  // the days of the plan follow the clamped cap
  assert.deepEqual(settings.weeklyDays, [0, 0, 0, 0, 0, 0, 1]);
  // the whole object the UI sends back round-trips
  assert.equal((await put(inst, settings)).status, 200);
});

test("settings: Codex's one model from before it had a ladder becomes its ladder and Icebox model", () => {
  const inst = fixture();
  inst.db.setMeta('settings', { codexModel: 'gpt-5-codex', windowBudgetPct: 40 });
  const s = inst.db.getSettings();
  assert.deepEqual(s.codexLadder, ['low', 'medium', 'high', 'xhigh'].map((effort) => ({ model: 'gpt-5-codex', effort })));
  assert.equal(s.codexIdeas.model, 'gpt-5-codex');
  assert.equal('codexModel' in s, false);
  // Until Codex is limited on its own, its limits start as the shared ones.
  assert.equal(s.perProviderLimits, false);
  assert.equal(s.codexLimits.windowBudgetPct, 40);
});

test("settings: the days of the plan add up to the weekly cap, in the proportions given, and follow the cap", async () => {
  const inst = fixture();
  const body = async (json: unknown) => ((await (await put(inst, json)).json()) as { settings: Settings }).settings;
  const s = await body({ weeklyCapPct: 70, weeklyDays: [20, 20, 20, 20, 20, 20, 20], codexLimits: { weeklyDays: [0, 0, 0, 0, 0, 30, 10] } });
  assert.deepEqual(s.weeklyDays, [10, 10, 10, 10, 10, 10, 10]);
  assert.deepEqual(s.codexLimits.weeklyDays, [0, 0, 0, 0, 0, 60, 20]);
  // A new cap takes the days with it; nothing at all is spread evenly.
  assert.deepEqual((await body({ weeklyCapPct: 35 })).weeklyDays, [5, 5, 5, 5, 5, 5, 5]);
  assert.deepEqual((await body({ weeklyDays: [0, 0, 0, 0, 0, 0, 0] })).weeklyDays, [5, 5, 5, 5, 5, 5, 5]);
  // Days saved as shares of the cap (adding up to 100) keep their proportions of it.
  inst.db.setMeta('settings', { weeklyCapPct: 80, weeklyDays: [10, 10, 15, 15, 15, 20, 15], codexLimits: { weeklyCapPct: 50, weeklyDays: [60, 60, 0, 0, 0, 0, 0] } });
  assert.deepEqual(inst.db.getSettings().weeklyDays, [8, 8, 12, 12, 12, 16, 12]);
  assert.deepEqual(inst.db.getSettings().codexLimits.weeklyDays, [25, 25, 0, 0, 0, 0, 0]);
  inst.db.setMeta('settings', { weeklyDays: [10, 10, 10] });
  assert.deepEqual(inst.db.getSettings().weeklyDays, [11, 11, 11, 11, 12, 12, 12]);
});

test("models to choose from: Claude's aliases, each with a name to read", async () => {
  const inst = fixture();
  const r = (await (await call(inst, '/api/models/options?provider=claude')).json()) as ModelOptions;
  assert.equal(r.error, null);
  assert.deepEqual(r.models.map((m) => m.id), ['haiku', 'sonnet', 'opus', 'fable']);
  assert.equal(r.models[1].label, 'Sonnet');
});

test('providers are added in settings: one you did not add is never checked, shown as missing or run', async () => {
  const inst = fixture();
  const state = async () => (await (await call(inst, '/api/state')).json()) as AppState;
  assert.deepEqual(inst.db.getSettings().providers, ['claude']);
  inst.runner.providerErrors.codex = 'Codex CLI is unavailable.';
  assert.equal((await state()).providerErrors.codex, null, 'not added, so nothing is missing');
  inst.runner.providerErrors.codex = null;
  const prompt = { prompt: 'hi', dial: 0.5, provider: 'codex' };
  for (const path of ['/api/estimate', '/api/prompt']) {
    const res = await call(inst, path, { json: prompt });
    assert.equal(res.status, 400, path);
    assert.match(((await res.json()) as { error: string }).error, /Codex isn't added/);
  }
  assert.equal((await call(inst, '/api/usage/refresh', { json: { provider: 'codex' } })).status, 400);
  assert.equal((await call(inst, '/api/autopilot/provider', { json: { provider: 'codex' } })).status, 400);

  // Never empty, never a provider Clauto doesn't know.
  for (const providers of [[], ['kimi'], 'codex', [null]]) assert.equal((await put(inst, { providers })).status, 400, JSON.stringify(providers));
  assert.equal((await put(inst, { providers: ['codex'], defaultProvider: 'claude' })).status, 400);

  // Added: checked at once, and its problem shows.
  assert.equal((await put(inst, { providers: ['claude', 'codex', 'codex'], defaultProvider: 'codex' })).status, 200);
  assert.deepEqual(inst.db.getSettings().providers, ['claude', 'codex']);
  for (let i = 0; i < 100 && !inst.runner.providerErrors.codex; i++) await new Promise((r) => setTimeout(r, 20));
  assert.match((await state()).providerErrors.codex ?? '', /Codex/);
  assert.equal((await call(inst, '/api/autopilot/provider', { json: { provider: 'codex' } })).status, 200);

  // Taken away: the default and autopilot's provider move off it, and what it left behind is cleared.
  inst.db.setMeta('providerDown:codex', { since: 1, error: 'x', checks: 0, nextCheckAt: 1 });
  assert.equal((await put(inst, { providers: ['claude'] })).status, 200);
  const s = inst.db.getSettings();
  assert.deepEqual([s.providers, s.defaultProvider], [['claude'], 'claude']);
  assert.equal(inst.autopilot.status.provider, 'project');
  assert.equal(inst.db.getMeta('providerDown:codex', 'unset'), null);
  assert.equal((await state()).providerErrors.codex, null);
});

test('settings: a window schedule is saved checked, with past dates dropped and ids made unique', async () => {
  const inst = fixture();
  const goal = { id: 'g', at: '08:00', leftMin: 180, days: [4, 0, 0], label: '  Work  ' };
  const res = await put(inst, {
    windowStart: { mode: 'schedule', goals: [goal, { ...goal, at: '15:00', leftMin: 300 }], days: [{ date: '2001-01-01', goals: null }, { date: '2999-12-24', goals: [] }] },
    windowStartHold: false,
    usageAlerts: { windowStarted: true, scheduleSlipped: false },
  });
  assert.equal(res.status, 200);
  const s = inst.db.getSettings();
  assert.equal(s.windowStart.mode, 'schedule');
  assert.deepEqual(s.windowStart.goals[0], { id: 'g', at: '08:00', leftMin: 180, days: [0, 4], label: 'Work' });
  assert.notEqual(s.windowStart.goals[1].id, 'g');
  assert.deepEqual(s.windowStart.days, [{ date: '2999-12-24', goals: [] }]);
  assert.equal(s.windowStartHold, false);
  assert.deepEqual([s.usageAlerts.windowStarted, s.usageAlerts.scheduleSlipped], [true, false]);
  // An older page's one switch still turns starting windows off and on.
  await put(inst, { startNextWindow: false });
  assert.equal(inst.db.getSettings().windowStart.mode, 'off');
});

test('settings saved with the old switch for the next window keep what it did', () => {
  const on = new Db(join(root, `c${++n}.db`));
  on.setMeta('settings', { startNextWindow: true });
  assert.equal(on.getSettings().windowStart.mode, 'reset');
  const off = new Db(join(root, `c${++n}.db`));
  off.setMeta('settings', { startNextWindow: false });
  const s = off.getSettings();
  assert.deepEqual([s.windowStart.mode, s.codexWindowStart.mode, s.antigravityWindowStart.mode], ['off', 'off', 'off']);
  assert.equal('startNextWindow' in s, false);
  // New, starting the next window right after a reset is on, as the switch was.
  assert.equal(new Db(join(root, `c${++n}.db`)).getSettings().windowStart.mode, 'reset');
});

test('settings saved before providers were added one by one keep the ones in use', () => {
  const db = new Db(join(root, `c${++n}.db`));
  db.setMeta('settings', { windowBudgetPct: 40 });
  db.settleProviders(() => true);
  assert.deepEqual(db.getSettings().providers, ['claude'], 'Codex never used');
  assert.equal(db.getSettings().windowBudgetPct, 40);

  const used = new Db(join(root, `c${++n}.db`));
  used.setMeta('settings', { defaultProvider: 'claude' });
  used.setMeta('usage:codex', { window: 5 });
  used.settleProviders(() => false);
  assert.deepEqual(used.getSettings().providers, ['claude', 'codex']);
  // Settled once: the list is yours from then on.
  used.saveSettings({ ...used.getSettings(), providers: ['codex'], defaultProvider: 'codex' });
  used.settleProviders(() => true);
  assert.deepEqual(used.getSettings().providers, ['codex']);

  // A first start adds the first CLI found, Claude before Codex, and Claude when there is none.
  const fresh = (found: string[]) => {
    const d = new Db(join(root, `c${++n}.db`));
    d.settleProviders((p) => found.includes(p));
    return d.getSettings().providers;
  };
  assert.deepEqual(fresh(['claude', 'codex']), ['claude']);
  assert.deepEqual(fresh(['codex']), ['codex']);
  assert.deepEqual(fresh([]), ['claude']);
  // The default follows: a Codex-only start defaults to Codex.
  const d = new Db(join(root, `c${++n}.db`));
  d.settleProviders((p) => p === 'codex');
  assert.equal(d.getSettings().defaultProvider, 'codex');
});

test('settings: lifting a reached weekly cap and switching billing still have their side effects', async () => {
  const inst = fixture();
  inst.usage.applyRate({ status: 'allowed', windowPct: 10, windowResetsAt: Date.now() + 3600_000, weekPct: 90, weekResetsAt: Date.now() + 86400_000 });
  inst.usage.setWeeklyCapHit(true);
  assert.equal((await put(inst, { weeklyCapPct: 95 })).status, 200);
  assert.equal(inst.usage.state().weeklyCapHit, false);
  inst.db.setMeta('limitHitUnknown', 123);
  assert.equal((await put(inst, { billing: 'api' })).status, 200);
  assert.equal(inst.db.getMeta('limitHitUnknown', 'unset'), null);
  assert.equal(inst.db.getSettings().billing, 'api');
  // Codex's billing is its own, and so is its key.
  assert.equal((await put(inst, { providers: ['claude', 'codex'] })).status, 200);
  inst.db.setMeta('limitHitUnknown:codex', 456);
  assert.equal((await put(inst, { codexBilling: 'api', codexApiWindowUsd: 3, codexApiWeekUsd: 20 })).status, 200);
  assert.equal(inst.db.getMeta('limitHitUnknown:codex', 'unset'), null);
  assert.equal(inst.db.getMeta('limitHitUnknown', 'unset'), null);
  const s = inst.db.getSettings();
  assert.deepEqual([s.billing, s.codexBilling, s.codexApiWindowUsd, s.codexApiWeekUsd], ['api', 'api', 3, 20]);
  assert.equal((await put(inst, { codexBilling: 'free' })).status, 400);
});

test('api keys: each provider keeps its own, in the shape its provider issues', async () => {
  const inst = fixture();
  const key = (json: object) => call(inst, '/api/api-key', { method: 'PUT', json });
  assert.equal((await key({ key: 'sk-proj-not-an-anthropic-key-000', provider: 'claude' })).status, 400);
  assert.equal((await key({ key: 'sk-ant-api03-SECRETKEYVALUE', provider: 'codex' })).status, 400);
  assert.equal((await key({ key: 'sk-short', provider: 'codex' })).status, 400);
  assert.equal((await key({ key: 'sk-proj-x', provider: 'gemini' })).status, 400);
  const res = await key({ key: 'sk-proj-OPENAIKEYVALUE-1234', provider: 'codex' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { apiKeyHint: '…1234' });
  const state = (await (await call(inst, '/api/state')).json()) as AppState;
  assert.equal(state.codexApiKeyHint, '…1234');
  assert.notEqual(state.apiKeyHint, '…1234');
  assert.ok(!JSON.stringify(state).includes('OPENAIKEYVALUE'));
  assert.equal((await key({ key: null, provider: 'codex' })).status, 200);
  assert.equal(inst.db.getMeta('codexApiKey', 'unset'), null);
});

test('projects: every field is coerced to its type', async () => {
  const inst = fixture();
  const dir = mkdtempSync(join(root, 'proj-'));
  const res = await call(inst, '/api/projects', {
    json: {
      name: '  Spaced  ', dir, kanbanPath: '', testCommand: ' npm test ', dial: 7, allowedTools: [' Bash(ls) ', '', 5, null], autoPermissions: 'false',
      allowPush: 1, autoDone: 'true', enabled: 0, model: ' opus ', effort: 'max', baseBranch: ' main ', extraInstructions: 5, provider: 'both', leadProvider: 'codex', bogus: 1,
    },
  });
  assert.equal(res.status, 200);
  const p = (await res.json()) as Record<string, unknown>;
  assert.equal(p.name, 'Spaced');
  assert.equal(p.testCommand, 'npm test');
  assert.equal(p.dial, 1);
  assert.deepEqual(p.allowedTools, ['Bash(ls)']);
  assert.equal(p.autoPermissions, false);
  assert.equal(p.allowPush, true);
  assert.equal(p.autoDone, true);
  assert.equal(p.enabled, false);
  assert.equal(p.model, 'opus');
  assert.equal(p.effort, 'max');
  assert.equal(p.baseBranch, 'main');
  assert.equal(p.extraInstructions, '5');
  assert.equal(p.bogus, undefined);
  for (const bad of [{ effort: 'huge' }, { allowedTools: 'Bash' }, { provider: 'gemini' }, { name: { a: 1 } }, { dir: 'relative/path' }]) {
    assert.equal((await call(inst, '/api/projects', { json: { name: 'x', ...bad } })).status, 400, JSON.stringify(bad));
  }
  const nodial = (await (await call(inst, '/api/projects', { json: { name: 'x', dial: 'abc' } })).json()) as { dial: number };
  assert.equal(nodial.dial, 0.5);
  const cleared = (await (await call(inst, `/api/projects/${p.id}`, { method: 'PUT', json: { model: '', effort: '' } })).json()) as Record<string, unknown>;
  assert.equal(cleared.model, undefined);
  assert.equal(cleared.effort, undefined);
  const auto = (await (await call(inst, `/api/projects/${p.id}`, { method: 'PUT', json: { provider: 'auto' } })).json()) as Record<string, unknown>;
  assert.equal(auto.provider, 'auto');
});

test("autopilot's provider is set apart from the projects', and kept", async () => {
  const inst = fixture();
  assert.equal(inst.autopilot.status.provider, 'project');
  const res = await call(inst, '/api/autopilot/provider', { json: { provider: 'auto' } });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { provider: string }).provider, 'auto');
  assert.equal(inst.db.getMeta('autopilotProvider', null), 'auto');
  assert.equal((await call(inst, '/api/autopilot/provider', { json: { provider: 'gemini' } })).status, 400);
  assert.equal(inst.autopilot.status.provider, 'auto');
});

test('the desktop widget is off until turned on, installs once, survives a settings save and reports when it stops', async () => {
  const log: string[] = [];
  let installed = false;
  const exits: ((code: number | null, output: string) => void)[] = [];
  const inst = createApp({
    db: new Db(join(root, `c${++n}.db`)),
    port: 4799,
    widget: {
      problem: () => null,
      installed: () => installed,
      install: async () => {
        log.push('install');
        installed = true;
      },
      start: (url, on) => {
        log.push(`start ${url}`);
        setTimeout(on.ready, 0);
        exits.push(on.exit);
        return { stop: () => log.push('stop') };
      },
    },
  });
  live.push(inst);
  const state = async () => (await (await call(inst, '/api/state')).json()) as AppState;
  const reaches = async (want: string) => {
    for (let i = 0; i < 200 && (await state()).widget.state !== want; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal((await state()).widget.state, want);
  };
  assert.equal((await state()).settings.desktopWidget, false);
  assert.equal((await state()).widget.state, 'off');
  assert.equal((await call(inst, '/api/widget', { json: { on: 'yes' } })).status, 400);

  const on = await call(inst, '/api/widget', { json: { on: true } });
  assert.equal(on.status, 200);
  assert.equal(((await on.json()) as AppState['widget']).state, 'installing');
  await reaches('running');
  assert.deepEqual(log, ['install', 'start http://localhost:4799/#/widget']);
  assert.equal((await put(inst, { pacing: false })).status, 200);
  assert.equal((await state()).settings.desktopWidget, true);

  // One exit is a hiccup: it is started again after a wait, not reported as broken (see server/test/widget.test.ts).
  exits[0](1, 'it broke');
  assert.equal((await state()).widget.state, 'starting');

  // Turning it on again starts it at once, without installing again; off stops it and saves that.
  await call(inst, '/api/widget', { json: { on: true } });
  await reaches('running');
  await call(inst, '/api/widget', { json: { on: false } });
  assert.deepEqual(log.slice(2), ['start http://localhost:4799/#/widget', 'stop']);
  assert.equal((await state()).widget.state, 'off');
  assert.equal((await state()).settings.desktopWidget, false);
});

test("Open Clauto opens the app window on this computer, at the address the page is on, and only for this computer", async () => {
  const opened: string[] = [];
  const inst = createApp({ db: new Db(join(root, `c${++n}.db`)), openWindow: (url) => opened.push(url) });
  live.push(inst);
  const res = await call(inst, '/api/open-window', { json: {}, headers: { host: 'localhost:5174' } });
  assert.equal(res.status, 200);
  assert.deepEqual(opened, ['http://localhost:5174']);
  // Trusted from the tailnet, but the window would open here, not on that device.
  const far = await call(inst, '/api/open-window', { json: {}, addr: '100.101.102.103', local: '100.64.0.1' });
  assert.equal(far.status, 403);
  assert.equal(opened.length, 1);
});

test('GET /api/window says how Clauto opens here, and installing the runtime is only for this computer', async () => {
  const inst = fixture();
  const res = await call(inst, '/api/window');
  assert.equal(res.status, 200);
  const info = (await res.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(info).sort(), ['installing', 'kind', 'mode', 'open', 'runtime']);
  assert.equal(info.kind, 'service');
  assert.equal(info.open, false);
  assert.equal(info.mode, 'own');
  assert.equal(typeof info.runtime, 'boolean');
  const far = await call(inst, '/api/window/runtime', { method: 'POST', json: {}, addr: '100.101.102.103', local: '100.64.0.1' });
  assert.equal(far.status, 403);
});

test('a new board is named after the project, without anything a file name cannot hold', async () => {
  const inst = fixture();
  for (const [name, file] of [['a/b:c*?"<>|d', 'abcd.md'], ['..', 'Project Board.md'], ['  . My Board. ', 'My Board.md'], ['CON', 'CON Board.md'], ['Ctrl\u0001Chars', 'CtrlChars.md']]) {
    const dir = mkdtempSync(join(root, 'vault-'));
    const created = await call(inst, '/api/projects', { json: { name, dir, kanbanPath: dir } });
    const p = (await created.json()) as { id: number };
    const res = await call(inst, `/api/projects/${p.id}/board/init`, { method: 'POST', json: {} });
    assert.equal(res.status, 200, name);
    assert.ok(existsSync(join(dir, file)), `${name} -> ${file}`);
  }
});

test('a new board can start as a plain task list, without the Kanban front matter or settings', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  const res = await call(inst, `/api/projects/${p.id}/board/init`, { method: 'POST', json: { format: 'list' } });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { format: string }).format, 'list');
  const text = readFileSync(p.kanbanPath, 'utf8');
  assert.doesNotMatch(text, /kanban-plugin|kanban:settings/);
  assert.match(text, /^## To do$/m);
  assert.equal(text, readFileSync(join(import.meta.dirname, '../../templates/Project Tasks.md'), 'utf8').replace(/\r\n/g, '\n'));
});

test('the board file is edited as text, and a save never overwrites a change made since it was read', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  await call(inst, `/api/projects/${p.id}/board/init`, { method: 'POST', json: { format: 'list' } });
  const file = (await (await call(inst, `/api/projects/${p.id}/board/file`)).json()) as { path: string; text: string; version: string };
  assert.equal(file.path, p.kanbanPath);

  const edited = `${file.text}- Rate limit the API\n`;
  const saved = await call(inst, `/api/projects/${p.id}/board/file`, { method: 'PUT', json: { text: edited, version: file.version } });
  assert.equal(saved.status, 200);
  assert.equal(readFileSync(p.kanbanPath, 'utf8'), edited);
  const board = (await (await call(inst, `/api/projects/${p.id}/board`)).json()) as { lanes: { name: string; cards: { title: string }[] }[] };
  assert.deepEqual(board.lanes.find((l) => l.name === 'This week')!.cards.map((c) => c.title), ['Rate limit the API']);

  // Read before that save: refused, and the file keeps the newer text.
  const stale = await call(inst, `/api/projects/${p.id}/board/file`, { method: 'PUT', json: { text: 'old', version: file.version } });
  assert.equal(stale.status, 409);
  assert.equal(readFileSync(p.kanbanPath, 'utf8'), edited);
  assert.equal((await call(inst, `/api/projects/${p.id}/board/file`, { method: 'PUT', json: { text: 5, version: file.version } })).status, 400);
});

test('a dropped Markdown file is saved in the project folder and becomes the board', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  writeFileSync(p.kanbanPath, '## Old\n\n- keep me\n');
  const text = '## Auth\n\n- Rate limit the API\n';

  assert.equal((await call(inst, `/api/projects/${p.id}/board/import`, { json: { name: 'notes.txt', text } })).status, 400);
  const res = await call(inst, `/api/projects/${p.id}/board/import`, { json: { name: '../../evil/TODO.md', text } });
  assert.equal(res.status, 200);
  const moved = (await res.json()) as { kanbanPath: string };
  assert.equal(moved.kanbanPath, join(p.dir, 'TODO.md'));
  assert.equal(readFileSync(join(p.dir, 'TODO.md'), 'utf8'), text);
  assert.equal(readFileSync(p.kanbanPath, 'utf8'), '## Old\n\n- keep me\n', 'the previous board is left alone');

  // Another file by that name is only replaced when asked.
  const clash = await call(inst, `/api/projects/${p.id}/board/import`, { json: { name: 'TODO.md', text: '## Other\n' } });
  assert.equal(clash.status, 409);
  assert.equal(readFileSync(join(p.dir, 'TODO.md'), 'utf8'), text);
  assert.equal((await call(inst, `/api/projects/${p.id}/board/import`, { json: { name: 'TODO.md', text: '## Other\n', replace: true } })).status, 200);
  assert.equal(readFileSync(join(p.dir, 'TODO.md'), 'utf8'), '## Other\n');
});

test("a board can be created in Clauto's own folder, and a name already there gets a number", async () => {
  const inst = fixture();
  const a = await addProject(inst, 'Shop');
  writeFileSync(a.kanbanPath, '## Old\n\n- keep me\n');
  const res = await call(inst, `/api/projects/${a.id}/board/create`, { json: { format: 'list' } });
  assert.equal(res.status, 200);
  const made = (await res.json()) as { kanbanPath: string };
  assert.equal(made.kanbanPath, join(process.env.CLAUTO_DATA_DIR!, 'boards', 'Shop.md'));
  assert.match(readFileSync(made.kanbanPath, 'utf8'), /^## To do$/m);
  assert.equal(readFileSync(a.kanbanPath, 'utf8'), '## Old\n\n- keep me\n', 'the previous board is left alone');
  assert.equal(((await (await call(inst, `/api/projects/${a.id}/board`)).json()) as { format: string }).format, 'list');

  const b = await addProject(inst, 'Shop');
  const again = (await (await call(inst, `/api/projects/${b.id}/board/create`, { json: {} })).json()) as { kanbanPath: string };
  assert.equal(again.kanbanPath, join(process.env.CLAUTO_DATA_DIR!, 'boards', 'Shop 2.md'));
  assert.match(readFileSync(again.kanbanPath, 'utf8'), /kanban-plugin/);
  assert.match(readFileSync(made.kanbanPath, 'utf8'), /^## To do$/m, "the other project's board is untouched");
});

type Shown = { lanes: { name: string; cards: { id: string | null; title: string; checked: boolean; section?: string }[] }[] };
const titles = (b: Shown, lane: string) => b.lanes.find((l) => l.name === lane)!.cards.map((c) => c.title);

test('cards are added, moved and deleted on a Kanban board, named by their lane, place and title', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  writeFileSync(p.kanbanPath, readFileSync(join(import.meta.dirname, 'fixtures/board.md'), 'utf8'));
  const url = `/api/projects/${p.id}/board/cards`;

  const added = await call(inst, url, { json: { lane: 'This week', title: '  Add   a search box\n' } });
  assert.equal(added.status, 200);
  let board = (await added.json()) as Shown;
  assert.deepEqual(titles(board, 'This week'), ['Fix login redirect', 'Write README section [[Setup]] #docs @{2026-10-01}', 'Add a search box']);
  assert.match(readFileSync(p.kanbanPath, 'utf8'), /^- \[ \] Add a search box %%clauto:[a-z0-9]+%%$/m);
  assert.equal((await call(inst, url, { json: { lane: 'This week', title: '  ' } })).status, 400);
  assert.equal((await call(inst, url, { json: { lane: 'Nowhere', title: 'x' } })).status, 400);

  // Reorder within a lane: to the top.
  let res = await call(inst, `${url}/move`, { json: { card: { lane: 'This week', index: 2, title: 'Add a search box' }, to: 'This week', index: 0 } });
  assert.equal(res.status, 200);
  board = (await res.json()) as Shown;
  assert.deepEqual(titles(board, 'This week')[0], 'Add a search box');

  // Into Done between its cards: ticked off, after the **Complete** marker.
  res = await call(inst, `${url}/move`, { json: { card: { lane: 'This week', index: 1, title: 'Fix login redirect' }, to: 'Done', index: 1 } });
  board = (await res.json()) as Shown;
  assert.deepEqual(titles(board, 'Done'), ['Initial scaffold', 'Fix login redirect']);
  assert.equal(board.lanes.find((l) => l.name === 'Done')!.cards[1].checked, true);
  assert.match(readFileSync(p.kanbanPath, 'utf8'), /\*\*Complete\*\*\n- \[x\] Initial scaffold\n- \[x\] Fix login redirect\n/);

  // Back out of Done, to an empty lane, without a place: its top.
  res = await call(inst, `${url}/move`, { json: { card: { lane: 'Done', index: 1, title: 'Fix login redirect' }, to: 'Blocked' } });
  board = (await res.json()) as Shown;
  assert.deepEqual(titles(board, 'Blocked'), ['Fix login redirect']);
  assert.equal(board.lanes.find((l) => l.name === 'Blocked')!.cards[0].checked, false);

  // A card that is no longer where the board showed it is not touched.
  const stale = await call(inst, `${url}/delete`, { json: { card: { lane: 'Blocked', index: 0, title: 'Something else' } } });
  assert.equal(stale.status, 409);
  assert.equal((await call(inst, `${url}/delete`, { json: { card: { lane: 'Blocked', index: -1, title: 'x' } } })).status, 400);

  res = await call(inst, `${url}/delete`, { json: { card: { lane: 'Blocked', index: 0, title: 'Fix login redirect' } } });
  assert.equal(res.status, 200);
  board = (await res.json()) as Shown;
  assert.deepEqual(titles(board, 'Blocked'), []);
  assert.doesNotMatch(readFileSync(p.kanbanPath, 'utf8'), /Fix login redirect/);
  assert.match(readFileSync(p.kanbanPath, 'utf8'), /\n## Archive\n\n- \[x\] Old thing\n\n%% kanban:settings/, 'the archive and settings stay as they were');
});

test('cards are added, moved and deleted on a plain Markdown list, in its sections', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  writeFileSync(p.kanbanPath, '# Tasks\n\n## Bugs\n\n- crash on save\n- typo\n\n## Ideas\n\n- dark mode\n');
  const url = `/api/projects/${p.id}/board/cards`;

  // This week's bottom is the last section's bottom.
  let board = (await (await call(inst, url, { json: { lane: 'This week', title: 'export' } })).json()) as Shown;
  assert.deepEqual(titles(board, 'This week'), ['crash on save', 'typo', 'dark mode', 'export']);
  assert.equal(board.lanes.find((l) => l.name === 'This week')!.cards[3].section, 'Ideas');

  // Moving within This week across sections puts it in the other section.
  board = (await (await call(inst, `${url}/move`, { json: { card: { lane: 'This week', index: 3, title: 'export' }, to: 'This week', index: 1 } })).json()) as Shown;
  assert.deepEqual(titles(board, 'This week'), ['crash on save', 'export', 'typo', 'dark mode']);
  assert.equal(board.lanes.find((l) => l.name === 'This week')!.cards[1].section, 'Bugs');

  // To Doing: Clauto's section is added at the end, and a move back returns it to its section.
  board = (await (await call(inst, `${url}/move`, { json: { card: { lane: 'This week', index: 3, title: 'dark mode' }, to: 'Doing' } })).json()) as Shown;
  assert.deepEqual(titles(board, 'Doing'), ['dark mode']);
  assert.match(readFileSync(p.kanbanPath, 'utf8'), /## Doing\n\n- dark mode <!-- clauto:[a-z0-9]+ § Ideas -->\n/);
  board = (await (await call(inst, `${url}/move`, { json: { card: { lane: 'Doing', index: 0, title: 'dark mode' }, to: 'This week' } })).json()) as Shown;
  assert.deepEqual(titles(board, 'This week'), ['crash on save', 'export', 'typo', 'dark mode']);
  assert.equal(board.lanes.find((l) => l.name === 'This week')!.cards[3].section, 'Ideas');

  board = (await (await call(inst, url, { json: { lane: 'Done', title: 'set up CI' } })).json()) as Shown;
  assert.deepEqual(titles(board, 'Done'), ['set up CI']);
  assert.equal(board.lanes.find((l) => l.name === 'Done')!.cards[0].checked, true);

  board = (await (await call(inst, `${url}/delete`, { json: { card: { lane: 'This week', index: 0, title: 'crash on save' } } })).json()) as Shown;
  assert.deepEqual(titles(board, 'This week'), ['export', 'typo', 'dark mode']);
  assert.doesNotMatch(readFileSync(p.kanbanPath, 'utf8'), /crash on save/);
});

test('a card autopilot is working on is not moved or deleted from the board', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  writeFileSync(p.kanbanPath, readFileSync(join(import.meta.dirname, 'fixtures/board.md'), 'utf8').replace('- [ ] Fix login redirect', '- [ ] Fix login redirect %%clauto:abc123%%'));
  task(inst, p.id, 'running');
  inst.db.sql.prepare("UPDATE tasks SET card_id = 'abc123'").run();
  const card = { lane: 'This week', index: 0, title: 'Fix login redirect' };
  assert.equal((await call(inst, `/api/projects/${p.id}/board/cards/delete`, { json: { card } })).status, 409);
  assert.equal((await call(inst, `/api/projects/${p.id}/board/cards/move`, { json: { card, to: 'Done' } })).status, 409);
  assert.match(readFileSync(p.kanbanPath, 'utf8'), /## This week\n\n- \[ \] Fix login redirect %%clauto:abc123%%/);
  // Its other cards still move.
  const other = { lane: 'This week', index: 1, title: 'Write README section [[Setup]] #docs @{2026-10-01}' };
  assert.equal((await call(inst, `/api/projects/${p.id}/board/cards/move`, { json: { card: other, to: 'Backlog' } })).status, 200);
});

test('deleting the board file leaves the project without a board, which autopilot skips', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  await call(inst, `/api/projects/${p.id}/board/init`, { method: 'POST', json: { format: 'list' } });
  const res = await call(inst, `/api/projects/${p.id}/board`, { method: 'DELETE', json: {} });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { deleted: string }).deleted, p.kanbanPath);
  assert.equal(existsSync(p.kanbanPath), false);
  assert.equal(inst.db.getProject(p.id)!.kanbanPath, '', 'a folder path would otherwise pick up another note');
  assert.equal(inst.db.getProject(p.id)!.dir, p.dir);

  const check = (await (await call(inst, `/api/projects/${p.id}/check`)).json()) as { ok: boolean; problems: string[] };
  assert.equal(check.ok, false);
  assert.match(check.problems.join(' '), /No board: autopilot skips this project/);
  assert.equal((await call(inst, `/api/projects/${p.id}/board`)).status, 404);
  assert.equal((await call(inst, `/api/projects/${p.id}/board`, { method: 'DELETE', json: {} })).status, 404);

  // Setting the board up again starts one in Clauto's folder.
  const init = await call(inst, `/api/projects/${p.id}/board/init`, { method: 'POST', json: {} });
  assert.equal(init.status, 200);
  assert.equal(inst.db.getProject(p.id)!.kanbanPath, join(process.env.CLAUTO_DATA_DIR!, 'boards', 'Proj.md'));
});

// --- reading data ---

test('live state awaits review counts and keeps run events received while loading', { timeout: 5000 }, async () => {
  const inst = fixture();
  await addProject(inst);
  const ready = Promise.withResolvers<number>();
  const started = Promise.withResolvers<void>();
  inst.shipper.readyCount = () => {
    started.resolve();
    return ready.promise;
  };
  const response = await call(inst, '/api/events');
  const reader = response.body!.getReader();
  try {
    await started.promise;
    const log = { type: 'run-log' as const, runId: 1, line: 'still working', kind: 'text' as const };
    inst.hub.send(log);
    ready.resolve(2);
    const first = await reader.read();
    assert.equal(first.done, false);
    const state = JSON.parse(new TextDecoder().decode(first.value).replace(/^data: /, '').trim());
    assert.equal(state.type, 'state');
    assert.equal(state.data.boards[0].ready, 2);
    const second = await reader.read();
    assert.deepEqual(JSON.parse(new TextDecoder().decode(second.value).replace(/^data: /, '').trim()), log);
  } finally {
    ready.resolve(0);
    await reader.cancel();
  }
});

test('a slow review count cannot overwrite a newer live state', { timeout: 5000 }, async () => {
  const inst = fixture();
  await addProject(inst);
  const first = Promise.withResolvers<number>();
  const second = Promise.withResolvers<number>();
  const firstStarted = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  let reads = 0;
  inst.shipper.readyCount = () => {
    if (++reads === 1) {
      firstStarted.resolve();
      return first.promise;
    }
    secondStarted.resolve();
    return second.promise;
  };
  const received: number[] = [];
  const pushed = Promise.withResolvers<void>();
  const off = inst.hub.subscribe((e) => {
    // A push carries only the parts of the state that changed.
    if (e.type === 'state' && e.data.boards) {
      received.push(e.data.boards[0].ready);
      pushed.resolve();
    }
  });
  try {
    await firstStarted.promise;
    await put(inst, { pacing: false });
    await secondStarted.promise;
    second.resolve(0);
    await pushed.promise;
    first.resolve(1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(received, [0]);
  } finally {
    first.resolve(0);
    second.resolve(0);
    off();
  }
});

test('the runs list leaves out each run\'s log; one run still has it', async () => {
  const inst = fixture();
  const id = run(inst, { log: 'SECRET-LOG-LINE', prompt: 'hello there' });
  const res = await call(inst, '/api/runs');
  const text = await res.text();
  assert.ok(!text.includes('SECRET-LOG-LINE'));
  const [r] = JSON.parse(text) as Record<string, any>[];
  assert.equal(r.id, id);
  assert.equal(r.prompt, 'hello there');
  assert.equal(r.resultText, 'the answer');
  assert.equal(r.costUnits, 7);
  assert.deepEqual(r.estimate, { units: { lo: 1, mid: 2, hi: 3 } });
  assert.equal(r.provider, 'claude');
  assert.equal(r.log, undefined);
  const one = (await (await call(inst, `/api/runs/${id}`)).json()) as { log: string };
  assert.equal(one.log, 'SECRET-LOG-LINE');
});

test('export: everything but the secrets, as a dated download', async () => {
  const inst = fixture();
  assert.equal((await call(inst, '/api/pin', { json: { pin: '246810' } })).status, 200);
  assert.equal((await call(inst, '/api/api-key', { method: 'PUT', json: { key: 'sk-ant-api03-SECRETKEYVALUE' } })).status, 200);
  const p = await addProject(inst);
  const id = run(inst, { projectId: p.id, log: 'EXPORT-LOG-LINE' });
  task(inst, p.id, 'done');
  event(inst, p.id, 1);
  snapshot(inst, 1);

  const res = await call(inst, '/api/export');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition')!, /^attachment; filename="clauto-export-\d{4}-\d{2}-\d{2}\.json"$/);
  assert.match(res.headers.get('content-type')!, /application\/json/);
  const raw = await res.text();
  for (const secret of ['pinHash', 'cookieSecret', 'apiKey', 'SECRETKEYVALUE', 'EXPORT-LOG-LINE']) assert.ok(!raw.includes(secret), secret);
  const out = JSON.parse(raw) as Record<string, any>;
  assert.deepEqual(Object.keys(out), ['version', 'exportedAt', 'settings', 'projects', 'runs', 'tasks', 'board_events', 'usage_snapshots', 'project_reviews', 'review_work']);
  assert.match(out.version, /^\d+\.\d+/);
  assert.ok(!Number.isNaN(Date.parse(out.exportedAt)));
  assert.equal(out.settings.billing, 'subscription');
  assert.equal(out.projects.length, 1);
  assert.equal(out.runs.length, 1);
  assert.equal(out.runs[0].id, id);
  assert.equal(out.runs[0].prompt.startsWith('prompt'), true);
  assert.ok(!('log' in out.runs[0]));
  assert.equal(out.tasks.length, 1);
  assert.equal(out.board_events.length, 1);
  assert.equal(out.usage_snapshots.length, 1);
  const withLogs = JSON.parse(await (await call(inst, '/api/export?logs=1')).text());
  assert.equal(withLogs.runs[0].log, 'EXPORT-LOG-LINE');
  assert.ok(!JSON.stringify(withLogs).includes('pinHash'));
});

test('export pages through a big history', async () => {
  const inst = fixture();
  for (let i = 0; i < 450; i++) run(inst, { prompt: `p${i}`, log: '' });
  const out = JSON.parse(await (await call(inst, '/api/export')).text());
  assert.equal(out.runs.length, 450);
  assert.deepEqual(out.runs.map((r: any) => r.prompt), Array.from({ length: 450 }, (_, i) => `p${i}`));
  assert.deepEqual(out.tasks, []);
});

// --- deleting a project, clearing data, retention ---

test('project reports are isolated, exported, and removed by history clearing or project purge', async () => {
  const inst = fixture();
  const a = await addProject(inst, 'Report A');
  const b = await addProject(inst, 'Report B');
  assert.deepEqual(await (await call(inst, `/api/projects/${a.id}/report`)).json(), []);
  assert.equal((await call(inst, '/api/projects/999999/report')).status, 404);
  const seed = (id: number) => {
    rememberReviewWork(inst.db, id, [{ head: 'abc1234', items: [{ title: `Work for ${id}`, summary: 'Implemented the feature.' }], commits: [{ sha: 'abc1234', subject: 'Implement feature' }] }]);
    recordPushedReview(inst.db, id, { pushedAt: 123, base: 'main', remote: 'origin', head: 'abc1234', commits: [{ sha: 'abc1234', subject: 'Implement feature' }] });
  };
  seed(a.id);
  seed(b.id);
  const report = await (await call(inst, `/api/projects/${a.id}/report`)).json() as any[];
  assert.equal(report.length, 1);
  assert.equal(report[0].items[0].title, `Work for ${a.id}`);
  assert.equal((await (await call(inst, '/api/export')).json() as any).project_reviews.length, 2);
  const same = { host: 'localhost:5173', origin: 'http://localhost:5173', 'sec-fetch-site': 'same-origin' };
  await call(inst, `/api/projects/${a.id}?purge=1`, { method: 'DELETE', headers: same });
  assert.equal(count(inst, 'project_reviews'), 1);
  assert.equal((await (await call(inst, `/api/projects/${b.id}/report`)).json() as any[]).length, 1);
  await call(inst, `/api/projects/${b.id}`, { method: 'DELETE', headers: same });
  const next = await addProject(inst, 'New project');
  assert.notEqual(next.id, b.id, 'a new project must not inherit the removed project report');
  assert.deepEqual(await (await call(inst, `/api/projects/${next.id}/report`)).json(), []);
  await call(inst, '/api/data/clear', { json: { scope: 'history' } });
  assert.equal(count(inst, 'project_reviews'), 0);
});

test('removing a project keeps its history; purging erases it, and only it', async () => {
  const inst = fixture();
  const a = await addProject(inst, 'A');
  const b = await addProject(inst, 'B');
  const seed = (id: number) => {
    run(inst, { projectId: id });
    run(inst, { projectId: id, status: 'error' });
    task(inst, id, 'done');
    task(inst, id, 'blocked');
    event(inst, id, 1);
    inst.db.setMeta(`snap:${id}:board.md`, { x: 1 });
    inst.db.setMeta(`ideas:${id}`, ['c1']);
  };
  seed(a.id);
  seed(b.id);
  const same = { host: 'localhost:5173', origin: 'http://localhost:5173', 'sec-fetch-site': 'same-origin' };

  // plain removal
  const plain = await call(inst, `/api/projects/${b.id}`, { method: 'DELETE', headers: same });
  assert.equal(plain.status, 200);
  assert.equal(inst.db.getProject(b.id), undefined);
  assert.equal(count(inst, 'runs', `project_id = ${b.id}`), 2);
  assert.equal(count(inst, 'tasks', `project_id = ${b.id}`), 2);

  // purge is refused while autopilot works in the project
  const autopilot = inst.autopilot as unknown as { busyIn: (id: number) => boolean };
  const busyIn = autopilot.busyIn;
  autopilot.busyIn = (id) => id === a.id;
  const busy = await call(inst, `/api/projects/${a.id}?purge=1`, { method: 'DELETE', headers: same });
  assert.equal(busy.status, 409);
  assert.ok(inst.db.getProject(a.id));
  assert.equal(count(inst, 'runs', `project_id = ${a.id}`), 2);
  autopilot.busyIn = busyIn;

  // a prompt running in it blocks too
  const live = run(inst, { projectId: a.id, status: 'running' });
  assert.equal((await call(inst, `/api/projects/${a.id}?purge=1`, { method: 'DELETE', headers: same })).status, 409);
  inst.db.sql.prepare("UPDATE runs SET status = 'done' WHERE id = ?").run(live);

  const purge = await call(inst, `/api/projects/${a.id}?purge=1`, { method: 'DELETE', headers: same });
  assert.equal(purge.status, 200);
  const { purged } = (await purge.json()) as { purged: Record<string, number> };
  assert.deepEqual(purged, { runs: 3, tasks: 2, boardEvents: 1, reviews: 0, reviewWork: 0, meta: 2 });
  assert.equal(inst.db.getProject(a.id), undefined);
  for (const [table, col] of [['runs', 'project_id'], ['tasks', 'project_id'], ['board_events', 'project_id']]) assert.equal(count(inst, table, `${col} = ${a.id}`), 0, table);
  assert.equal(inst.db.getMeta(`snap:${a.id}:board.md`, null), null);
  assert.equal(inst.db.getMeta(`ideas:${a.id}`, null), null);
  // B (removed without purge earlier) was left alone, including its meta
  assert.equal(count(inst, 'runs', `project_id = ${b.id}`), 2);
  assert.deepEqual(inst.db.getMeta(`ideas:${b.id}`, null), ['c1']);
});

test('phone access: anyone signed in can look, only this computer or the tailnet can set it up', async () => {
  const { Tailscale } = await import('../src/tailscale.ts');
  const ran: string[] = [];
  let serve = {};
  const tailscale = new Tailscale(4711, async (_bin, args) => {
    ran.push(args.join(' '));
    if (args[0] === 'status') return { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'pc.t.ts.net.' }, CertDomains: ['pc.t.ts.net'] }), stderr: '' };
    if (args[1] !== 'status') serve = { TCP: { 443: { HTTPS: true } }, Web: { 'pc.t.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4711' } } } } };
    return { code: 0, stdout: JSON.stringify(serve), stderr: '' };
  }, () => 'tailscale');
  const inst = createApp({ db: new Db(join(root, `c${++n}.db`)), tailscale });
  live.push(inst);
  assert.equal((await call(inst, '/api/pin', { json: { pin: '864201' } })).status, 200);
  const login = await call(inst, '/api/auth/pin', { json: { pin: '864201' }, addr: '192.168.1.60' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const lan = { addr: '192.168.1.60', headers: { cookie } };

  assert.equal((await call(inst, '/api/phone-access', { addr: '192.168.1.60' })).status, 401);
  assert.deepEqual(await (await call(inst, '/api/phone-access', lan)).json(), { state: 'off' });
  const refused = await call(inst, '/api/phone-access', { ...lan, json: {} });
  assert.equal(refused.status, 403);
  assert.match(((await refused.json()) as { error: string }).error, /this computer or your tailnet/);
  assert.ok(!ran.some((a) => a.startsWith('serve --bg')));

  const done = await call(inst, '/api/phone-access', { json: {} });
  assert.deepEqual(await done.json(), { state: 'ready', url: 'https://pc.t.ts.net', funnel: false });
  assert.ok(ran.includes('serve --bg --https=443 http://127.0.0.1:4711'));
});

test('clearing data is for this computer and your tailnet, and never while work is running', async () => {
  const inst = fixture();
  assert.equal((await call(inst, '/api/pin', { json: { pin: '135790' } })).status, 200);
  const login = await call(inst, '/api/auth/pin', { json: { pin: '135790' }, addr: '192.168.1.50' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  run(inst, { prompt: 'keep me' });
  const lan = { addr: '192.168.1.50', json: { scope: 'all' } };
  assert.equal((await call(inst, '/api/data/clear', lan)).status, 401);
  const refused = await call(inst, '/api/data/clear', { ...lan, headers: { cookie } });
  assert.equal(refused.status, 403);
  assert.match(((await refused.json()) as { error: string }).error, /this computer or your tailnet/);
  assert.equal((await call(inst, '/api/data/clear', { ...lan, headers: { 'x-forwarded-for': '203.0.113.5' }, addr: '127.0.0.1' })).status, 401, 'a proxy vouching for a stranger');
  assert.equal(count(inst, 'runs'), 1);
  assert.equal((await call(inst, '/api/data/clear', { json: { scope: 'everything' } })).status, 400);
  assert.equal((await call(inst, '/api/data/clear', { json: {} })).status, 400);

  // refused while autopilot or a prompt works
  Object.defineProperty(inst.autopilot, 'working', { get: () => true, configurable: true });
  assert.equal((await call(inst, '/api/data/clear', { json: { scope: 'all' } })).status, 409);
  Object.defineProperty(inst.autopilot, 'working', { get: () => false, configurable: true });
  Object.defineProperty(inst.runner, 'activeCount', { get: () => 1, configurable: true });
  assert.equal((await call(inst, '/api/data/clear', { json: { scope: 'all' } })).status, 409);
  Object.defineProperty(inst.runner, 'activeCount', { get: () => 0, configurable: true });
  assert.equal(count(inst, 'runs'), 1);
});

test('clearing data: runs blanks text, history deletes, usage deletes readings, all does all three', async () => {
  const inst = fixture();
  const p = await addProject(inst);
  let invalidated = 0;
  inst.estimator.invalidate = () => void invalidated++;
  const seed = () => {
    run(inst, { projectId: p.id, prompt: 'finished prompt', cost: 9 });
    run(inst, { projectId: p.id, status: 'running', prompt: 'live prompt' });
    task(inst, p.id, 'done');
    task(inst, p.id, 'running'); // active: never touched
    event(inst, p.id, 1);
    snapshot(inst, 1);
  };
  const clear = async (scope: string) => ((await (await call(inst, '/api/data/clear', { json: { scope } })).json()) as { counts: Record<string, number> }).counts;

  seed();
  assert.deepEqual(await clear('runs'), { runsBlanked: 1, runsDeleted: 0, tasksDeleted: 0, boardEventsDeleted: 0, usageSnapshotsDeleted: 0 });
  const blanked = inst.db.sql.prepare("SELECT * FROM runs WHERE status = 'done'").get() as Record<string, any>;
  assert.deepEqual([blanked.prompt, blanked.appended, blanked.log, blanked.result_text, blanked.structured, blanked.error], ['', '', '', null, null, null]);
  assert.equal(blanked.cost_units, 9, 'the numbers the estimator learns from stay');
  assert.equal(blanked.model, 'sonnet');
  assert.ok(blanked.estimate && blanked.features && blanked.tokens);
  assert.equal((inst.db.sql.prepare("SELECT prompt FROM runs WHERE status = 'running'").get() as { prompt: string }).prompt, 'live prompt');
  assert.equal(count(inst, 'tasks'), 2);
  assert.equal(invalidated, 1);

  assert.deepEqual(await clear('usage'), { runsBlanked: 0, runsDeleted: 0, tasksDeleted: 0, boardEventsDeleted: 0, usageSnapshotsDeleted: 1 });
  assert.equal(count(inst, 'usage_snapshots'), 0);
  assert.equal(count(inst, 'runs'), 2);

  seed();
  assert.deepEqual(await clear('history'), { runsBlanked: 0, runsDeleted: 2, tasksDeleted: 2, boardEventsDeleted: 2, usageSnapshotsDeleted: 0 }, 'the first seed\'s finished run and task and event go too');
  assert.equal(count(inst, 'runs'), 2, 'only the two running runs remain');
  assert.equal(count(inst, 'runs', "status = 'running'"), 2);
  assert.equal(count(inst, 'tasks'), 2);
  assert.equal(count(inst, 'tasks', "state = 'running'"), 2, 'active tasks stay');
  assert.equal(count(inst, 'board_events'), 0);
  assert.equal(count(inst, 'usage_snapshots'), 1);

  assert.deepEqual(await clear('all'), { runsBlanked: 0, runsDeleted: 0, tasksDeleted: 0, boardEventsDeleted: 0, usageSnapshotsDeleted: 1 });
  assert.equal(count(inst, 'usage_snapshots'), 0);
  assert.equal(invalidated, 4);
  // settings and projects are not "data" in this sense
  assert.ok(inst.db.getProject(p.id));
});

test('retention: with a period set, old finished runs lose their text and old history goes; without, nothing but old readings', () => {
  const inst = fixture();
  const p = 1;
  const old = run(inst, { projectId: p, ageDays: 40, cost: 11 });
  const recent = run(inst, { projectId: p, ageDays: 10 });
  const oldRunning = run(inst, { projectId: p, ageDays: 40, status: 'running', prompt: 'still going' });
  task(inst, p, 'done');
  task(inst, p, 'running');
  event(inst, p, 40);
  event(inst, p, 10);
  snapshot(inst, 100);
  snapshot(inst, 10);
  let invalidated = 0;
  inst.estimator.invalidate = () => void invalidated++;

  // the default keeps everything for good: only readings past 90 days are dropped
  assert.equal(inst.db.getSettings().retentionDays, 0);
  assert.deepEqual(inst.prune(), { runsBlanked: 0, boardEventsDeleted: 0, usageSnapshotsDeleted: 1 });
  assert.equal(count(inst, 'runs', "prompt != ''"), 3);
  assert.equal(count(inst, 'board_events'), 2);
  assert.equal(count(inst, 'usage_snapshots'), 1);

  inst.db.saveSettings({ ...inst.db.getSettings(), retentionDays: 30 });
  assert.deepEqual(inst.prune(), { runsBlanked: 1, boardEventsDeleted: 1, usageSnapshotsDeleted: 0 });
  const row = (id: number) => inst.db.sql.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Record<string, any>;
  const o = row(old);
  assert.deepEqual([o.prompt, o.appended, o.log, o.result_text, o.structured, o.error], ['', '', '', null, null, null]);
  assert.deepEqual([o.cost_units, o.model, o.effort, o.kind, o.status], [11, 'sonnet', 'low', 'prompt', 'done']);
  assert.ok(o.estimate && o.features && o.tokens);
  assert.equal(row(recent).prompt.startsWith('prompt'), true);
  assert.equal(row(recent).log, 'LOG-TEXT');
  assert.equal(row(oldRunning).prompt, 'still going', 'a running run is never touched');
  assert.equal(count(inst, 'board_events'), 1);
  assert.equal(count(inst, 'tasks'), 2, 'tasks are left alone');
  assert.equal(invalidated, 1);
  // running it again changes nothing
  assert.deepEqual(inst.prune(), { runsBlanked: 0, boardEventsDeleted: 0, usageSnapshotsDeleted: 0 });
});

test('connecting a plain task list moves its ticked tasks into Done, once', async () => {
  const inst = fixture();
  const dir = mkdtempSync(join(root, 'list-'));
  const list = join(dir, 'TODO.md');
  writeFileSync(list, '## Auth\n\n- [x] Hash passwords\n- Add login\n');
  const res = await call(inst, '/api/projects', { json: { name: 'List', dir, kanbanPath: list } });
  assert.equal(res.status, 200);
  const { id } = (await res.json()) as { id: number };
  assert.equal(readFileSync(list, 'utf8'), '## Auth\n\n- Add login\n\n## Done\n\n- [x] Hash passwords\n');

  // Ticked later, a task stays where it is: only connecting a list (a new path) tidies it.
  writeFileSync(list, '## Auth\n\n- [x] Add login\n');
  await call(inst, `/api/projects/${id}`, { method: 'PUT', json: { name: 'List again' } });
  assert.equal(readFileSync(list, 'utf8'), '## Auth\n\n- [x] Add login\n');
  const other = join(dir, 'TASKS.md');
  writeFileSync(other, '- [x] a\n- b\n');
  await call(inst, `/api/projects/${id}`, { method: 'PUT', json: { kanbanPath: other } });
  assert.equal(readFileSync(other, 'utf8'), '- b\n\n## Done\n\n- [x] a\n');
});

test('a project icon is served as an image: found or made, revalidated by ETag, and never as a page', async () => {
  const inst = fixture();
  const p = await addProject(inst, 'Icon Test');
  const made = await call(inst, `/api/projects/${p.id}/icon`);
  assert.equal(made.status, 200);
  assert.equal(made.headers.get('content-type'), 'image/svg+xml');
  assert.equal(made.headers.get('x-clauto-icon'), 'made');
  assert.match(made.headers.get('content-security-policy') ?? '', /sandbox/);
  assert.match(await made.text(), />IT<\/text>/);
  const again = await call(inst, `/api/projects/${p.id}/icon`, { headers: { 'if-none-match': made.headers.get('etag')! } });
  assert.equal(again.status, 304);
  assert.equal((await call(inst, '/api/projects/9999/icon')).status, 404);
  writeFileSync(join(p.dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>');
  const other = fixture(); // a fresh server, so the 30 s lookup cache doesn't hide the new file
  const q = await call(other, '/api/projects', { json: { name: 'Icon Test', dir: p.dir, kanbanPath: join(p.dir, 'Board.md') } });
  const found = await call(other, `/api/projects/${((await q.json()) as { id: number }).id}/icon`);
  assert.equal(found.headers.get('x-clauto-icon'), 'app');
  assert.match(await found.text(), /viewBox="0 0 8 8"/);
});
