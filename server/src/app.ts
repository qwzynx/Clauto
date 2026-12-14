import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { VERSION } from './version.ts';
import { homedir, networkInterfaces } from 'node:os';
import { join, resolve, dirname, isAbsolute, parse } from 'node:path';
import { Db, DEFAULT_PROJECT, dataDir } from './db.ts';
import { LayoutError, parseLayout, type CockpitLayout } from '../../shared/cockpit.ts';
import { Auth, COOKIE, HostAllowlist, csrfProblem, forwardedClient, isLoopback, isTrustedAddress } from './auth.ts';
import { pickPath } from './pick.ts';
import { openTerminal } from './terminal.ts';
import { terminalRoutes, type TerminalDeps } from './webterm/routes.ts';
import { PathGuard, resolveBoardFile, isDir } from './paths.ts';
import { BoardStore, BoardChangedError, hash, type CardRef } from './kanban/board.ts';
import { BoardWatcher } from './kanban/watcher.ts';
import { UsageTracker } from './usage/limits.ts';
import { LocalSpend } from './usage/spend.ts';
import { Estimator, features } from './usage/estimator.ts';
import { Calibrator } from './usage/calibrate.ts';
import { forecast } from './usage/forecast.ts';

import { ADAPTERS, added, installed, isProvider, metaKey, notAdded, providerChoice } from './providers.ts';
import { Runner, toSummary } from './runner.ts';
import { Hub } from './hub.ts';
import { Notifier } from './notify.ts';
import { UrlNotifier } from './urlNotify.ts';
import { WebPush, parseSubscription } from './webpush.ts';
import { LiveNotifier, type LiveBase } from './live.ts';
import { UsageAlerts } from './usageAlerts.ts';
import { Autopilot } from './autopilot/loop.ts';
import { Shipper } from './autopilot/ship.ts';
import { projectReport } from './autopilot/report.ts';
import { Previewer } from './autopilot/preview.ts';
import { DesktopWidget, electronLauncher, type WidgetLauncher } from './widget.ts';
import { registerWindowRoutes } from './routes/window.ts';
import { registerControlRoutes } from './routes/controls.ts';
import { registerChatRoutes } from './routes/chat.ts';
import type { AppWindows, RouteDeps } from './routes/deps.ts';
import { ACTIVE_STATES, allowedToolsFor, DEFAULT_CLAUDE_TOOLS } from './autopilot/task.ts';
import { branchNameProblem, branchNames, isRepo } from './autopilot/git.ts';
import { MODELS, MODEL_OPTIONS } from './claude/claude.ts';
import { fetchCodexModels } from './codex/models.ts';
import { fetchAntigravityModels } from './antigravity/models.ts';
import { WindowKicker } from './usage/kickoff.ts';
import { computeStats } from './stats.ts';
import { apiKeyHint, billsApi, setApiKey } from './billing.ts';
import { repoRoot, setStartOnBoot, serviceInstalled, serviceInfo } from './service.ts';
import { appUpdates, followBetas, inShell, shellService, shellUpdates, shellWidget } from './shell.ts';
import { checkForUpdates, UpdateConflict, Updates, type UpdateDriver } from './updates.ts';
import { update } from './launcher.ts';
import { Tailscale } from './tailscale.ts';
import { ProjectIcons } from './projectIcon.ts';
import type {
  AppState,
  AutopilotEffort,
  AutopilotProvider,
  BoardEvent,
  CardFate,
  Effort,
  Forecast,
  Limits,
  LiveStatus,
  CardView,
  ManualOverride,
  ModelOptions,
  ModelShare,
  Project,
  ProjectConfig,
  Provider,
  ProviderMode,
  Rung,
  Settings,
  UrlNotifyPatch,
  WindowGoal,
  WindowSchedule,
} from '../../shared/types.ts';
import { AUTOPILOT_EFFORTS, AUTOPILOT_PROVIDERS, CHAT_MODES, CODEX_EFFORTS, EFFORTS, PROVIDERS, PROVIDER_SHORT, WINDOW_START_MODES } from '../../shared/types.ts';
import { planDays } from '../../shared/limits.ts';
import { MAX_DAYS, MAX_GOALS, WINDOW_MIN, dateKey, goalText, nextStart, scheduleFor } from '../../shared/windowPlan.ts';

const ROOT = repoRoot();
/** How often usage is read: every minute. */
const USAGE_POLL_MS = 60_000;
const USAGE_WATCHED_MS = 60_000;
/** How often to look whether a read is due. */
const USAGE_TICK_MS = 15_000;
const FORECAST_TTL_MS = 20_000;


/**
 * `installed`: which provider CLIs are on this computer, to settle which providers a first start adds (see Db.settleProviders).
 * `port`: where `serve` listens, for the desktop widget to load the UI from. `widget`: stands in for Electron in the tests.
 * `openWindow`: opens Clauto's app window at a URL on this computer (the tests stand in for it).
 * `updates`: stands in for fetching and installing updates in tests. `restart`: replaces this server after an update.
 * `pushFetch`: stands in for the push services in tests.
 * `notifyFetch`: stands in for the URL notifications' server (ntfy or a webhook) in tests.
 */
export function createApp(
  opts: { db?: Db; installed?: (p: Provider) => boolean; port?: number; widget?: WidgetLauncher; openWindow?: (url: string) => void; openTerminal?: (dir: string) => Promise<void>; updates?: UpdateDriver; restart?: () => void | Promise<void>; pushFetch?: typeof fetch; notifyFetch?: typeof fetch; tailscale?: Tailscale; terminal?: Pick<TerminalDeps, 'gate' | 'sessions' | 'unsupported'> } = {},
) {
  const db = opts.db ?? new Db();
  if (opts.installed) db.settleProviders(opts.installed);
  const hub = new Hub();
  const auth = new Auth(db);
  const guard = new PathGuard(db.listProjects(), [dataDir()]);
  const store = new BoardStore(guard);
  const icons = new ProjectIcons();
  const settings = () => db.getSettings();
  const usage = new UsageTracker(
    db,
    Date.now,
    () => {
      const s = settings();
      return billsApi(s, 'claude') ? { windowUsd: s.apiWindowUsd, weekUsd: s.apiWeekUsd } : null;
    },
    new LocalSpend(),
  );
  const estimator = new Estimator(db, usage);
  const runner = new Runner(db, hub, usage, estimator);
  // Codex and Antigravity runs are estimated in token units and converted with their own tracker's ratio.
  estimator.attach('codex', runner.usageFor('codex'));
  estimator.attach('antigravity', runner.usageFor('antigravity'));
  const calibrator = new Calibrator(db, settings);
  const notifier = new Notifier(hub, settings);
  const webPush = new WebPush(db, opts.pushFetch);
  const live = new LiveNotifier(webPush, () => liveStatus());
  /** The same status as one ntfy notification, when that is switched on (set up below, with the URL channel). */
  let ntfyLive: LiveNotifier | null = null;
  notifier.onAlert = (kind, title, body) => live.alert(kind, title, body);
  // A limit resetting, a reset coming up, usage passing a level (Settings → Notifications → Usage alerts).
  const usageAlerts = new UsageAlerts({
    db,
    settings,
    read: () => settings().providers.map((p) => {
      const u = p === 'claude' ? usage.state() : runner.usageFor(p).state();
      return { provider: p, window: u.window, week: u.week, limitedUntil: u.rateLimitedUntil };
    }),
    send: (title, body, more) => notifier.send('usage', title, body, more),
  });

  const watcher = new BoardWatcher(db, store, guard, (m) => {
    autopilot.tasks.logEvent({
      projectId: m.projectId,
      cardId: m.cardId,
      title: m.title,
      fromLane: m.from,
      toLane: m.to,
      actor: 'user',
      note: null,
      usagePct: null,
      model: null,
      effort: null,
      split: null,
    });
    if (m.to.toLowerCase() === 'this week') autopilot.wake(500);
    pushState();
  });

  // Whether a window is running is the kicker's to say: it also knows what ran on a provider just now.
  const ctx = { db, store, watcher, usage, estimator, calibrator, runner, hub, notifier, guard, settings, windowEndsAt: (p: Provider) => kicker.endsAt(p) };
  const autopilot = new Autopilot(ctx);
  const shipper = new Shipper(ctx, autopilot);
  const previews = new Previewer(db, hub, join(dataDir(), 'previews'));
  // In development the API doesn't serve the UI, so scripts/dev.mjs points the widget at the Vite server.
  const widgetUrl = () => process.env.CLAUTO_WIDGET_URL || `http://localhost:${opts.port ?? 4711}/#/widget`;
  const widget = new DesktopWidget(hub, widgetUrl, () => pushState(), opts.widget ?? (inShell ? shellWidget() : electronLauncher(undefined, join(dataDir(), 'widget'))));
  const idle = () => autopilot.idle && !shipper.running && runner.activeCount === 0;
  // The installed desktop app updates from Clauto's releases; a checkout (the installer's, or a clone) pulls.
  const fromApp = appUpdates ? shellUpdates(() => settings().betaUpdates) : null;
  if (fromApp) followBetas(db, VERSION);
  const updates = new Updates(opts.updates ?? {
    check: () => fromApp?.check() ?? checkForUpdates(ROOT),
    install: async (progress) => {
      autopilot.drain();
      try {
        if (fromApp) await fromApp.install(progress);
        else await update(opts.port ?? 4711, { progress, stopWidget: () => widget.stop() });
      } catch (e) {
        autopilot.drain(false);
        if (settings().desktopWidget) void widget.sync(true);
        throw e;
      }
    },
    restart: async () => {
      try {
        if (!fromApp && !opts.restart) throw new Error('This server cannot restart itself. Restart Clauto to load the update.');
        // Let connected pages receive the restarting state before closing their streams.
        await new Promise((r) => setTimeout(r, 750));
        if (fromApp) await fromApp.restart();
        else await opts.restart!();
      } catch (e) {
        autopilot.drain(false);
        throw e;
      }
    },
  }, () => {
    if (db.getMeta('appUpdatePending', false) !== updates.pendingInstall) db.setMeta('appUpdatePending', updates.pendingInstall);
    pushState();
  }, idle, db.getMeta('appUpdatePending', false));
  // Settings offers the Beta channel only where updates come from releases.
  if (fromApp) updates.status.channels = true;

  // --- live state push (debounced) ---
  let pushTimer: NodeJS.Timeout | null = null;
  let pushVersion = 0;
  let closed = false;
  function pushState() {
    if (closed) return;
    live.poke();
    ntfyLive?.poke();
    pushVersion++;
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const version = pushVersion;
      void appState().then((full) => {
        if (closed || version !== pushVersion) return;
        const data = changedState(full);
        if (Object.keys(data).length) hub.send({ type: 'state', data });
      }).catch((e) => {
        if (!closed) console.error('[state]', e);
      });
    }, 250);
  }
  /**
   * What the pages were last sent, part by part. A push follows every step autopilot takes, and most of the state
   * (settings, projects, the charts) is the same as a moment ago: only the parts that changed go out, and a page
   * keeps the rest as it has it. A page that connects gets all of it first (see /api/events).
   */
  const sentState = new Map<string, string>();
  function changedState(full: AppState): Partial<AppState> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(full)) {
      const json = JSON.stringify(value);
      if (sentState.get(key) === json) continue;
      sentState.set(key, json);
      out[key] = value;
    }
    return out as Partial<AppState>;
  }
  autopilot.onChange = () => pushState();
  hub.subscribe((e) => {
    if (e.type === 'run-done' || e.type === 'board' || (e.type === 'ship' && e.job.state !== 'running')) pushState();
  });

  /** The pages and widgets connected right now: while there are any, or a phone shows the live status, usage is read every minute. */
  let viewers = 0;
  const windows: AppWindows = { count: 0, bootAt: Date.now() };
  /**
   * When each provider's usage was last read, and whether that worked. A read is due a minute after the last
   * while someone is looking, else after 5; a read that failed (logged out, offline, turned away for asking
   * too often) waits the 5 minutes either way.
   */
  const lastRead = new Map<Provider, { at: number; ok: boolean }>();
  async function pollUsage(force = false) {
    const now = Date.now();
    const watched = viewers > 0 || webPush.count > 0;
    const due = settings().providers.filter((p) => {
      const last = lastRead.get(p);
      return force || !last || now - last.at >= (last.ok && watched ? USAGE_WATCHED_MS : USAGE_POLL_MS);
    });
    if (!due.length) return;
    // Taken now, so a read still running isn't started again by the next tick.
    for (const p of due) lastRead.set(p, { at: now, ok: lastRead.get(p)?.ok ?? true });
    const results = await Promise.allSettled(due.map((p) => autopilot.syncUsage(p)));
    due.forEach((p, i) => {
      const r = results[i];
      lastRead.set(p, { at: now, ok: r.status === 'fulfilled' && r.value });
    });
    pushState();
    // Each provider's reading is taken once a minute: right after it, see whether its window has started (see WindowKicker).
    kicker.checkAll(due);
  }
  // Starts windows (right after a reset, or on your schedule) and tells when the schedule starts one or slips.
  const kicker = new WindowKicker(db, runner, settings, undefined, undefined, (title, body, more) => notifier.send('usage', title, body, more));

  /** A board just connected to a project: a plain list's tasks that are already ticked off go into its Done section. */
  function connectBoard(p: Project) {
    try {
      const file = resolveBoardFile(p.kanbanPath, guard);
      if (file && existsSync(file)) store.collectDone(file);
    } catch {
      // a board that can't be read yet shows up in the project check instead
    }
  }

  /** A new board in Clauto's own folder, made the project's board. A name already taken there gets a number. */
  function newAppBoard(p: Project, format?: string): Project {
    const folder = boardsDir();
    mkdirSync(folder, { recursive: true });
    const base = safeFileName(p.name);
    let file = join(folder, `${base}.md`);
    for (let n = 2; existsSync(file); n++) file = join(folder, `${base} ${n}.md`);
    store.create(file, format === 'list' ? 'list' : 'kanban');
    db.updateProject(p.id, normalizeProject({ ...p, kanbanPath: file }));
    guard.update(db.listProjects(), [dataDir()]);
    watcher.acknowledge(p.id, file);
    refreshProjects();
    return db.getProject(p.id)!;
  }

  function refreshProjects() {
    const projects = db.listProjects();
    guard.update(projects, [dataDir()]);
    watcher.sync(projects);
    pushState();
  }

  function lastEvent(): BoardEvent | null {
    const r = db.sql
      .prepare('SELECT e.*, p.config AS pconfig FROM board_events e LEFT JOIN projects p ON p.id = e.project_id ORDER BY e.id DESC LIMIT 1')
      .get() as Record<string, any> | undefined;
    return r ? toEvent(r) : null;
  }

  async function boards(): Promise<AppState['boards']> {
    return Promise.all(db.listProjects().map(async (p) => {
      const ready = await shipper.readyCount(p.id);
      if (!p.kanbanPath) return { projectId: p.id, counts: {}, next: null, error: NO_BOARD, ready };
      try {
        const file = resolveBoardFile(p.kanbanPath, guard);
        if (!file || !existsSync(file)) return { projectId: p.id, counts: {}, next: null, error: 'board not found', ready };
        const view = store.view(file);
        const counts = Object.fromEntries(view.lanes.map((l) => [l.name, l.cards.length]));
        const week = view.lanes.find((l) => l.name.toLowerCase() === 'this week');
        return { projectId: p.id, counts, next: week?.cards[0]?.title ?? null, error: null, ready };
      } catch (e) {
        return { projectId: p.id, counts: {}, next: null, error: (e as Error).message, ready };
      }
    }));
  }

  /** Where each provider's usage is heading; a state push every few seconds shouldn't redo it each time. */
  let forecastCache: { at: number; data: Record<Provider, Forecast> } | null = null;
  function forecasts(): Record<Provider, Forecast> {
    const now = Date.now();
    if (!forecastCache || now - forecastCache.at > FORECAST_TTL_MS) {
      const s = settings();
      forecastCache = {
        at: now,
        data: {
          claude: forecast(db, 'claude', usage.state(), s, now),
          codex: forecast(db, 'codex', runner.usageFor('codex').state(), s, now),
          antigravity: forecast(db, 'antigravity', runner.usageFor('antigravity').state(), s, now),
        },
      };
    }
    return forecastCache.data;
  }

  /** What the phone's live status notification shows (see live.ts). Read from memory and the board files, no Git. */
  /** On a window schedule with no window running: when the next one starts, and the goal it is for ("New window at 18:00 · Home"). */
  function nextWindowOf(p: Provider): { at: number; goal: string | null } | null {
    const sched = scheduleFor(settings(), p);
    if (sched.mode !== 'schedule' || kicker.endsAt(p) !== null) return null;
    const w = nextStart(sched, Date.now(), null);
    if (!w) return null;
    const g = w.anchor?.goal;
    return { at: w.start, goal: g ? `${goalText(g)}${g.label ? ` · ${g.label}` : ''}` : null };
  }

  function liveStatus(): LiveBase {
    const s = settings();
    const projects = db.listProjects();
    const providers = s.providers.map((p) => {
      const u = p === 'claude' ? usage.state() : runner.usageFor(p).state();
      return { provider: p, name: PROVIDER_SHORT[p], window: u.window, week: u.week, limitedUntil: u.rateLimitedUntil, error: runner.providerErrors[p], nextWindow: nextWindowOf(p) };
    });
    const known = providers.map((p) => p.window.usedPct).filter((v): v is number => v !== null);
    const ap = autopilot.status;
    // This week over the enabled projects, in their order: how many cards wait, and the one autopilot takes next.
    const weeks = projects.filter((p) => p.enabled).map((p) => {
      try {
        const file = resolveBoardFile(p.kanbanPath, guard);
        return (file && existsSync(file) ? store.view(file).lanes.find((l) => l.name.toLowerCase() === 'this week')?.cards : undefined) ?? [];
      } catch {
        return [];
      }
    });
    const queued = weeks.reduce((n, w) => n + w.length, 0);
    const next = weeks.find((w) => w.length)?.[0]?.title ?? null;
    const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
    return {
      at: Date.now(),
      avg: known.length ? known.reduce((a, b) => a + b, 0) / known.length : null,
      providers: providers.map((p) => ({ ...p, error: p.error && cut(p.error, 120) })),
      autopilot: {
        mode: ap.mode,
        reason: cut(ap.reason, 200),
        nextWakeAt: ap.nextWakeAt,
        task: ap.current && ap.current.taskId
          ? { title: cut(ap.current.title, 120), project: projects.find((p) => p.id === ap.current!.projectId)?.name ?? null, step: cut(ap.current.step, 120), startedAt: ap.current.startedAt, pick: ap.current.pick ?? null }
          : null,
        queued,
        next: next && cut(next, 120),
        ...(s.simpleMode && { simple: true }),
      },
    };
  }

  async function appState(): Promise<AppState> {
    const projectBoards = await boards();
    return {
      settings: settings(),
      boards: projectBoards,
      usage: usage.state(),
      providerUsage: {
        claude: usage.state(),
        codex: runner.usageFor('codex').state(),
        antigravity: runner.usageFor('antigravity').state(),
      },
      forecast: forecasts(),
      // Only the providers you added can be missing something.
      providerErrors: Object.fromEntries(PROVIDERS.map((p) => [p, added(settings(), p) ? runner.providerErrors[p] : null])) as AppState['providerErrors'],
      autopilot: autopilot.status,
      projects: db.listProjects(),
      lastEvent: lastEvent(),
      stats: computeStats(db, usage.ratio('window').value, usage.state().week.resetsAt),
      pinSet: auth.pinSet(),
      apiKeyHint: apiKeyHint(db),
      codexApiKeyHint: apiKeyHint(db, 'codex'),
      antigravityApiKeyHint: apiKeyHint(db, 'antigravity'),
      version: VERSION,
      update: updates.status,
      previews: previews.list(),
      widget: widget.status,
      urlNotify: urlNotify.view(),
      cockpit: db.getMeta<CockpitLayout | null>('cockpitLayout', null),
    };
  }

  // --- HTTP ---
  const app = new Hono();

  const socketOf = (c: Context) => (c.env as any)?.incoming?.socket as { remoteAddress?: string; localAddress?: string } | undefined;
  /**
   * Who is really asking. Behind a proxy on this computer (tailscale serve, the Vite dev server, a tunnel agent)
   * the socket peer is always loopback, so go by the client the proxy says it forwarded for.
   */
  const clientAddr = (c: Context): string | undefined => {
    const peer = socketOf(c)?.remoteAddress;
    return (isLoopback(peer) && forwardedClient((n) => c.req.header(n))) || peer;
  };
  const trusted = (c: Context) => {
    const peer = socketOf(c)?.remoteAddress;
    const forwarded = isLoopback(peer) && forwardedClient((n) => c.req.header(n));
    // A forwarded client can't be checked against the connection's own local address, the proxy owns that.
    return forwarded ? isTrustedAddress(forwarded) : isTrustedAddress(peer, socketOf(c)?.localAddress);
  };
  const isAuthed = (c: Context) => trusted(c) || auth.verifyCookie(getCookie(c, COOKIE));
  auth.onLockout = () =>
    notifier.send('errors', 'PIN sign-in locked', 'Too many wrong PINs from the network in 15 minutes. PIN sign-in is paused for 15 minutes; this computer and your tailnet are not affected.');

  const hosts = new HostAllowlist();

  // Before auth: refuse names that aren't ours (DNS rebinding) and requests a page on another site could have sent (CSRF).
  app.use('/api/*', async (c, next) => {
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!hosts.allows(host)) {
      return c.json({ error: `Host not allowed (${host}). To reach Clauto by this name or address, add it to the CLAUTO_ALLOWED_HOSTS environment variable (comma-separated) and restart.` }, 403);
    }
    const len = c.req.header('content-length');
    const problem = csrfProblem({
      method: c.req.method,
      host,
      contentType: c.req.header('content-type'),
      hasBody: (len !== undefined && len !== '0') || c.req.header('transfer-encoding') !== undefined,
      origin: c.req.header('origin'),
      fetchSite: c.req.header('sec-fetch-site'),
    });
    if (problem) return c.json({ error: problem.error }, problem.status);
    // Every route reads its body as an object; refuse anything else here instead of failing inside the route.
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      if (Number(len) > MAX_BODY_BYTES) return c.json({ error: 'Request too large' }, 413);
      const text = await c.req.text();
      if (text.trim()) {
        const body: unknown = JSON.parse(text); // a SyntaxError becomes "Invalid JSON" below
        if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'Expected a JSON object' }, 400);
      }
    }
    return next();
  });

  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/auth/')) return next();
    if (!isAuthed(c)) return c.json({ error: 'auth required', pinSet: auth.pinSet() }, 401);
    if (updates.busy && !['GET', 'HEAD'].includes(c.req.method) && !c.req.path.startsWith('/api/updates')) {
      return c.json({ error: 'Clauto is updating. Wait for it to restart before starting new work.' }, 409);
    }
    return next();
  });

  app.onError((err, c) => {
    if (err instanceof UpdateConflict) return c.json({ error: err.message }, 409);
    if (err instanceof BadRequest || err instanceof LayoutError) return c.json({ error: err.message }, 400);
    if (err instanceof SyntaxError) return c.json({ error: 'Invalid JSON' }, 400);
    console.error('[api]', err);
    // A bug is ours to fix, not something to explain to the client. Routes that throw a plain Error mean the message.
    if (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError) return c.json({ error: 'Internal error — see the server log' }, 500);
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  });

  // auth
  app.get('/api/auth/status', (c) =>
    c.json({ authed: isAuthed(c), trusted: trusted(c), pinSet: auth.pinSet() }),
  );
  app.post('/api/auth/pin', async (c) => {
    const addr = clientAddr(c) ?? 'unknown';
    if (!auth.allowAttempt(addr)) {
      const locked = auth.lockedFor();
      return c.json({ error: locked ? `PIN sign-in is locked for ${Math.ceil(locked / 60_000)} more minutes after too many wrong PINs.` : 'Too many attempts. Wait a minute.' }, 429);
    }
    const { pin } = await c.req.json<{ pin: string }>();
    if (!auth.checkPin(addr, String(pin ?? ''))) return c.json({ error: 'Wrong PIN' }, 401);
    const cookie = auth.issueCookie();
    setCookie(c, COOKIE, cookie.value, { httpOnly: true, sameSite: 'Lax', maxAge: cookie.maxAge, path: '/' });
    return c.json({ ok: true });
  });
  app.post('/api/pin', async (c) => {
    // Only from a trusted address, so a LAN device can't change the PIN it just used.
    if (!trusted(c)) return c.json({ error: 'Set the PIN from this computer or your tailnet.' }, 403);
    const { pin } = await c.req.json<{ pin: string }>();
    auth.setPin(String(pin));
    pushState();
    return c.json({ ok: true });
  });
  app.put('/api/api-key', async (c) => {
    // Same rule as the PIN: a LAN device can't swap which account gets billed.
    if (!trusted(c)) return c.json({ error: 'Set the API key from this computer or your tailnet.' }, 403);
    const { key, provider = 'claude' } = await c.req.json<{ key: string | null; provider?: Provider }>();
    if (!isProvider(provider)) return c.json({ error: `provider must be one of ${PROVIDERS.join(', ')}` }, 400);
    const k = key?.trim();
    const { keyVendor, keyLooksRight } = ADAPTERS[provider];
    const prefix = provider === 'claude' ? 'sk-ant-' : provider === 'codex' ? 'sk-' : 'AIza';
    if (k && !keyLooksRight(k)) return c.json({ error: `That doesn't look like ${provider === 'antigravity' ? 'a' : 'an'} ${keyVendor} API key (${prefix}…).` }, 400);
    setApiKey(db, key, provider);
    pushState();
    return c.json({ apiKeyHint: apiKeyHint(db, provider) });
  });

  // state + events
  app.get('/api/state', async (c) => c.json(await appState()));

  // The Cockpit's boxes, as arranged on any device: kept here so every browser and the app show the same Cockpit.
  app.put('/api/cockpit', async (c) => {
    const layout = parseLayout(await c.req.json());
    db.setMeta('cockpitLayout', layout);
    pushState();
    return c.json(layout);
  });
  // Back to the Cockpit Clauto comes with.
  app.delete('/api/cockpit', (c) => {
    db.setMeta('cockpitLayout', null);
    pushState();
    return c.json({ ok: true });
  });
  app.get('/api/events', (c) =>
    streamSSE(c, async (stream) => {
      const send = (data: unknown) => void stream.writeSSE({ data: JSON.stringify(data) });
      // Git reads are asynchronous; keep events that arrive while the initial state is loading.
      const queued: unknown[] = [];
      let loaded = false;
      const off = hub.subscribe((e) => loaded ? send(e) : queued.push(e));
      viewers++;
      // Clauto's own window on this computer says so, so opening Clauto again finds it instead of adding another.
      const appWindow = c.req.query('win') === 'app' && isLoopback(clientAddr(c));
      if (appWindow) windows.count++;
      const ping = setInterval(() => void stream.writeSSE({ event: 'ping', data: '' }), 25_000);
      const aborted = new Promise<void>((res) => stream.onAbort(() => res()));
      try {
        send({ type: 'state', data: await appState() });
        loaded = true;
        queued.splice(0).forEach(send);
        await aborted;
      } finally {
        clearInterval(ping);
        viewers--;
        if (appWindow) windows.count--;
        off();
      }
    }),
  );

  app.get('/api/system', (c) => {
    const addresses = Object.entries(networkInterfaces()).flatMap(([name, list]) =>
      (list ?? [])
        .filter((a) => a.family === 'IPv4' && !a.internal)
        .map((a) => ({ address: a.address, tailnet: name.startsWith('tailscale') || isTrustedAddress(a.address) })),
    );
    return c.json({
      serviceInstalled: inShell || serviceInstalled(),
      service: inShell ? shellService : serviceInfo(),
      dataDir: dataDir(),
      addresses,
      // The addresses are plain HTTP. Opened through tailscale serve the browser is on HTTPS (443), so give this server's own port.
      port: c.req.header('x-forwarded-proto')?.split(',')[0].trim() === 'https' ? (opts.port ?? 4711) : publicPort(c),
      trusted: trusted(c),
      defaultTools: DEFAULT_CLAUDE_TOOLS,
      // The CLIs on this computer, so Settings can say which providers are ready to add.
      installed: PROVIDERS.filter(installed),
    });
  });

  // The in-app terminal: a shell on this computer, for this computer and your own Tailscale devices only.
  const terminal = terminalRoutes(app, { db, hub, notifier, asker: (c) => ({ client: clientAddr(c), trusted: trusted(c) }), ...opts.terminal });

  // Phone access: Clauto over HTTPS inside the tailnet (tailscale serve), which a phone can install as an app.
  const tailscale = opts.tailscale ?? new Tailscale(opts.port ?? 4711);
  // Taps on a URL notification open Clauto where a phone reaches it: the secure tailnet address when Phone app is set
  // up, otherwise this computer's tailnet IP (no PIN needed from the tailnet).
  const urlNotify = new UrlNotifier(db, {
    fetch: opts.notifyFetch,
    secureUrl: async () => {
      const a = await tailscale.status().catch(() => null);
      if (a?.state === 'ready') return a.url;
      if (opts.tailscale) return null;
      const ip = Object.entries(networkInterfaces())
        .flatMap(([name, list]) => (list ?? []).filter((x) => x.family === 'IPv4' && !x.internal && (name.startsWith('tailscale') || isTrustedAddress(x.address))))
        .map((x) => x.address)[0];
      return ip ? `http://${ip}:${opts.port ?? 4711}` : null;
    },
    onChange: () => pushState(),
  });
  notifier.url = urlNotify;
  // Updated when what it shows changes, at most every 20 seconds (so a button pressed on it shows soon; every 5 minutes
  // on ntfy.sh, which limits free messages per day), and every 15 minutes regardless. No countdowns, so no minute ticks.
  ntfyLive = new LiveNotifier(
    { get count() { return urlNotify.statusOn() ? 1 : 0; }, send: (s) => urlNotify.sendStatus(s) },
    () => liveStatus(),
    Date.now,
    { refreshMs: 15 * 60_000, settleMs: 3_000, minGapMs: () => (urlNotify.onNtfySh() ? 5 * 60_000 : 20_000) },
  );
  app.get('/api/phone-access', async (c) => c.json(await tailscale.status()));
  app.post('/api/phone-access', async (c) => {
    // It changes this computer's Tailscale setup: same rule as the PIN.
    if (!trusted(c)) return c.json({ error: 'Set up phone access from this computer or your tailnet.' }, 403);
    return c.json(await tailscale.enable());
  });

  // Notifications sent to a URL (ntfy or a webhook). They make this computer send requests to an address you give,
  // and the address and token stay on the server: set and tested from this computer or the tailnet only.
  app.put('/api/notify/url', async (c) => {
    if (!trusted(c)) return c.json({ error: 'Set up URL notifications from this computer or your tailnet.' }, 403);
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return c.json({ error: 'Send an object' }, 400);
    const str = (k: string, max: number) => {
      const v = b[k];
      if (v === undefined) return undefined;
      if (v !== null && typeof v !== 'string') throw new BadRequest(`${k} must be a string`);
      if (typeof v === 'string' && v.length > max) throw new BadRequest(`${k} is too long`);
      return v as string | null;
    };
    try {
      const wasOn = urlNotify.statusOn();
      const view = urlNotify.set({
        on: b.on === undefined ? undefined : b.on === true,
        url: str('url', 2000),
        token: str('token', 500),
        format: b.format === undefined ? undefined : (b.format as UrlNotifyPatch['format']),
        linkBase: str('linkBase', 500) ?? undefined,
        status: b.status === undefined ? undefined : b.status === true,
      });
      // Just switched on, or moved: show it there now.
      if (urlNotify.statusOn() && (!wasOn || b.url !== undefined || b.token !== undefined)) ntfyLive?.check(true);
      pushState();
      return c.json(view);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  });
  app.post('/api/notify/url/test', async (c) => {
    if (!trusted(c)) return c.json({ error: 'Send a test from this computer or your tailnet.' }, 403);
    return c.json(await urlNotify.test());
  });

  // settings
  app.get('/api/settings', (c) => c.json(settings()));
  app.put('/api/settings', async (c) => {
    const prev = settings();
    const next = parseSettings(await c.req.json(), prev);
    let bootMsg: string | null = null;
    if (next.startOnBoot !== prev.startOnBoot) {
      try {
        bootMsg = setStartOnBoot(next.startOnBoot);
      } catch (e) {
        next.startOnBoot = prev.startOnBoot;
        bootMsg = `could not change start on boot: ${(e as Error).message}`;
      }
    }
    db.saveSettings(next);
    forecastCache = null;
    // Another channel has another newest version: look again, so Settings shows it.
    if (next.betaUpdates !== prev.betaUpdates && fromApp) void updates.check();
    // Simple mode keeps autopilot off: a card it is on finishes, and nothing new starts.
    if (next.simpleMode && !prev.simpleMode && autopilot.status.enabled) autopilot.pauseAfterTask();
    // Changing the limits is what lifts a reached weekly cap.
    const limitsChanged = (['simpleMode', 'weeklyCapPct', 'weeklyRamp', 'weeklyDays', 'windowBudgetPct', 'perProviderLimits', 'codexLimits', 'antigravityLimits', 'billing', 'apiWindowUsd', 'apiWeekUsd', 'codexBilling', 'codexApiWindowUsd', 'codexApiWeekUsd', 'antigravityBilling', 'antigravityApiWindowUsd', 'antigravityApiWeekUsd'] as const).some(
      (k) => JSON.stringify(next[k]) !== JSON.stringify(prev[k]),
    );
    if (limitsChanged) {
      usage.setWeeklyCapHit(false);
      runner.usageFor('codex').setWeeklyCapHit(false);
      runner.usageFor('antigravity').setWeeklyCapHit(false);
    }
    // A limit hit on one kind of billing says nothing about the other.
    if (next.billing !== prev.billing) {
      usage.clearRateLimited();
      db.setMeta('limitHitUnknown', null);
    }
    // A provider you take away stops being checked and leaves nothing behind that waits on it; one you add is checked now.
    for (const p of PROVIDERS.filter((p) => added(prev, p) && !added(next, p))) {
      runner.providerErrors[p] = null;
      db.setMeta(metaKey('providerDown', p), null);
      if (autopilot.status.provider === p) autopilot.setProvider('project');
    }
    const fresh = PROVIDERS.filter((p) => !added(prev, p) && added(next, p));
    if (fresh.length) {
      void Promise.allSettled(
        fresh.map(async (p) => {
          const ok = await autopilot.syncUsage(p);
          lastRead.set(p, { at: Date.now(), ok });
        }),
      ).then(pushState);
    }
    if (next.codexBilling !== prev.codexBilling && added(next, 'codex')) {
      runner.usageFor('codex').clearRateLimited();
      db.setMeta('limitHitUnknown:codex', null);
      db.setMeta('providerDown:codex', null);
      // Whether Codex can run now rests on the login or on the key, so check again.
      void runner.syncCodexUsage().then((ok) => {
        lastRead.set('codex', { at: Date.now(), ok });
        pushState();
      });
    }
    if (next.antigravityBilling !== prev.antigravityBilling && added(next, 'antigravity')) {
      runner.usageFor('antigravity').clearRateLimited();
      db.setMeta('limitHitUnknown:antigravity', null);
      db.setMeta('providerDown:antigravity', null);
      void runner.syncAntigravityUsage().then((ok) => {
        lastRead.set('antigravity', { at: Date.now(), ok });
        pushState();
      });
    }
    autopilot.wake(200);
    pushState();
    return c.json({ settings: next, message: bootMsg, serviceInstalled: serviceInstalled() });
  });

  // usage
  app.post('/api/usage/calibrate', async (c) => {
    const b = await c.req.json<{ windowPct: number | null; weekPct: number | null }>();
    usage.calibrate(num(b.windowPct), num(b.weekPct));
    estimator.invalidate();
    pushState();
    return c.json(usage.state());
  });
  app.post('/api/usage/refresh', async (c) => {
    const b = await c.req.json<{ provider?: Provider }>().catch(() => ({} as { provider?: Provider }));
    if (b.provider !== undefined && !isProvider(b.provider)) return c.json({ error: `unknown provider: ${b.provider}` }, 400);
    if (!added(settings(), b.provider ?? 'claude')) return c.json({ error: notAdded(b.provider ?? 'claude') }, 400);
    if (b.provider === 'codex') {
      const ok = await runner.syncCodexUsage();
      lastRead.set('codex', { at: Date.now(), ok });
      pushState();
      return c.json({ ok, usage: runner.usageFor('codex').state(), error: runner.providerErrors.codex });
    }
    if (b.provider === 'antigravity') {
      const ok = await runner.syncAntigravityUsage();
      lastRead.set('antigravity', { at: Date.now(), ok });
      pushState();
      return c.json({ ok, usage: runner.usageFor('antigravity').state(), error: runner.providerErrors.antigravity });
    }
    // API spend is counted locally and always current; a check would only cost money.
    if (settings().billing === 'api') return c.json({ ok: true, usage: usage.state(), error: null });
    if (await autopilot.syncUsage()) {
      lastRead.set('claude', { at: Date.now(), ok: true });
      pushState();
      return c.json({ ok: true, usage: usage.state(), error: null });
    }
    // Without a readable Claude login, the cheapest prompt still reports the limits.
    const rung = settings().ladder[0];
    const r = await runner.run({
      kind: 'probe',
      projectId: null,
      taskId: null,
      choice: { model: rung.model, effort: 'low', appendNote: '', complexity: 0, preset: 'low' },
      prompt: 'Reply with just: ok',
      append: '',
      cwd: dataDir(),
      estimate: null,
      features: null,
    });
    pushState();
    return c.json({ ok: r.result.ok, usage: usage.state(), error: r.result.error });
  });
  app.get('/api/models', async (c) => {
    const p = c.req.query('provider');
    if (p === 'codex') return c.json([...new Set(['default', ...settings().codexLadder.map((r) => r.model)])]);
    if (p === 'antigravity') return c.json([...new Set(['default', ...settings().antigravityLadder.map((r) => r.model)])]);
    return c.json(MODELS);
  });
  // Every model a provider offers, to choose from in Settings. Codex and Antigravity are asked for their lists (a few seconds), at most
  // every 10 minutes unless ?refresh=1; a failed read is tried again on the next request.
  let codexModels: { at: number; list: Promise<ModelOptions> } | null = null;
  let antigravityModels: { at: number; list: Promise<ModelOptions> } | null = null;
  app.get('/api/models/options', async (c) => {
    const p = c.req.query('provider');
    if (p === 'codex') {
      if (!codexModels || c.req.query('refresh') === '1' || Date.now() - codexModels.at > 10 * 60_000) {
        const entry = { at: Date.now(), list: fetchCodexModels() };
        codexModels = entry;
        void entry.list.then((r) => { if (r.error) entry.at = 0; });
      }
      return c.json(await codexModels.list);
    }
    if (p === 'antigravity') {
      if (!antigravityModels || c.req.query('refresh') === '1' || Date.now() - antigravityModels.at > 10 * 60_000) {
        const entry = { at: Date.now(), list: fetchAntigravityModels() };
        antigravityModels = entry;
        void entry.list.then((r) => { if (r.error) entry.at = 0; });
      }
      return c.json(await antigravityModels.list);
    }
    return c.json({ models: MODEL_OPTIONS, error: null } satisfies ModelOptions);
  });

  // prompt mode
  app.post('/api/estimate', async (c) => {
    const b = await c.req.json<{ prompt: string; projectId?: number | null; dial: number; manual?: ManualOverride; provider?: Provider }>();
    const unknown = providerProblem(b.provider, settings());
    if (unknown) return c.json({ error: unknown }, 400);
    const project = b.projectId ? db.getProject(b.projectId) : undefined;
    const choice = providerChoice(settings(), b.provider ?? settings().defaultProvider, clamp(b.dial, 0, 1), b.prompt ?? '', b.manual);
    const estimate = estimator.estimate(features(b.prompt ?? '', choice, 'prompt', project?.id ?? null), choice.model, choice.provider);
    return c.json({ choice, estimate });
  });

  app.post('/api/prompt', async (c) => {
    const b = await c.req.json<{ prompt: string; projectId?: number | null; dial: number; manual?: ManualOverride; resumeRunId?: number; provider?: Provider }>();
    const unknown = providerProblem(b.provider, settings());
    if (unknown) return c.json({ error: unknown }, 400);
    if (!b.prompt?.trim()) return c.json({ error: 'empty prompt' }, 400);
    const project = b.projectId ? db.getProject(b.projectId) : undefined;
    if (project && autopilot.status.current?.projectId === project.id && autopilot.status.mode === 'working') {
      return c.json({ error: `Autopilot is working in ${project.name} right now. Pick another project or pause autopilot.` }, 409);
    }
    if (project && shipper.job(project.id)?.state === 'running') {
      return c.json({ error: `${project.name} is being merged and pushed right now. Try again in a moment.` }, 409);
    }
    if (project && ['queued', 'running'].includes(shipper.refineJob(project.id)?.state ?? '')) {
      return c.json({ error: `A follow-up prompt is running on a card in ${project.name}. Wait for it, or follow up there.` }, 409);
    }
    const resume = b.resumeRunId
      ? db.sql.prepare('SELECT session_id, provider, project_id, status FROM runs WHERE id = ?').get(b.resumeRunId) as { session_id: string | null; provider: Provider; project_id: number | null; status: string } | undefined
      : undefined;
    if (b.resumeRunId && (!resume?.session_id || resume.status === 'running')) return c.json({ error: 'This run has no resumable session yet' }, 400);
    if (resume && (resume.project_id !== (project?.id ?? null) || (b.provider && b.provider !== resume.provider))) return c.json({ error: 'Continue with the original provider and project, or start a new prompt' }, 400);
    const choice = providerChoice(settings(), resume?.provider ?? b.provider ?? settings().defaultProvider, clamp(b.dial, 0, 1), b.prompt, b.manual);
    const f = features(b.prompt, choice, 'prompt', project?.id ?? null);
    const estimate = estimator.estimate(f, choice.model, choice.provider);
    let cwd = project?.dir;
    if (!cwd) {
      cwd = join(dataDir(), 'scratch');
      mkdirSync(cwd, { recursive: true });
    }
    const { runId, done } = runner.start({
      kind: 'prompt',
      projectId: project?.id ?? null,
      taskId: null,
      choice,
      prompt: b.prompt,
      append: choice.appendNote,
      cwd,
      allowedTools: project ? allowedToolsFor(project) : ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'],
      autoPermissions: project?.autoPermissions,
      resumeId: resume?.session_id ?? null,
      estimate,
      features: resume ? null : f,
    });
    done.then(({ result }) => {
      if (!result.ok && result.error && !result.killed) notifier.send('errors', 'Prompt failed', result.error.slice(0, 200));
    });
    return c.json({ runId, choice, estimate });
  });

  // Running a card yourself (simple mode's way to work through a board, and "run this now" in full mode): your own
  // prompt for the card, on the model you chose, through autopilot's card pipeline (see Autopilot.runCard).
  type CardRunBody = { card?: unknown; prompt?: unknown; dial?: unknown; manual?: ManualOverride; provider?: Provider };
  const cardChoice = (b: CardRunBody, prompt: string) =>
    providerChoice(settings(), b.provider ?? settings().defaultProvider, clamp(Number(b.dial ?? 0.5), 0, 1), prompt, b.manual);
  app.post('/api/projects/:id/board/cards/estimate', async (c) => {
    const b = await c.req.json<CardRunBody>().catch(() => ({}) as CardRunBody);
    const unknown = providerProblem(b.provider, settings());
    if (unknown) return c.json({ error: unknown }, 400);
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const prompt = typeof b.prompt === 'string' ? b.prompt : '';
    const choice = cardChoice(b, prompt);
    const estimate = estimator.estimate(features(prompt, choice, 'task', p.id), choice.model, choice.provider);
    return c.json({ choice, estimate });
  });
  app.post('/api/projects/:id/board/cards/run', async (c) => {
    const b = await c.req.json<CardRunBody>().catch(() => ({}) as CardRunBody);
    const unknown = providerProblem(b.provider, settings());
    if (unknown) return c.json({ error: unknown }, 400);
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
    if (!prompt) return c.json({ error: 'Write a prompt for the card first' }, 400);
    if (prompt.length > MAX_RUN_PROMPT) return c.json({ error: `A prompt can be ${MAX_RUN_PROMPT} characters at most` }, 400);
    let file: string | null = null;
    let ref: CardRef;
    try {
      file = p.kanbanPath ? resolveBoardFile(p.kanbanPath, guard) : null;
      ref = cardRef(b.card);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
    if (!file || !existsSync(file)) return c.json({ error: 'board file not found' }, 404);
    const blocked = await autopilot.cardRunBlocker(p, file);
    if (blocked) return c.json({ error: blocked }, 409);
    let card: (CardView & { id: string }) | null;
    try {
      assertFree(file, p, ref);
      // It runs from the top of This week, the lane a card starts from, so it moves through Doing as autopilot's do.
      store.moveCardTo(file, ref, 'This week', 0);
      card = store.topCard(file, 'This week');
      watcher.acknowledge(p.id, file);
    } catch (e) {
      if (e instanceof BoardChangedError || e instanceof CardBusyError) return c.json({ error: e.message }, 409);
      return c.json({ error: (e as Error).message }, 400);
    }
    if (!card) return c.json({ error: 'The card is not in This week' }, 400);
    const refused = autopilot.runCard(p, file, card, prompt, cardChoice(b, prompt));
    pushState();
    if (refused) return c.json({ error: refused }, 409);
    return c.json(store.view(file));
  });
  app.post('/api/autopilot/continue', async (c) => {
    const { taskId } = await c.req.json<{ taskId?: unknown }>().catch(() => ({}) as { taskId?: unknown });
    if (!Number.isInteger(taskId) || (taskId as number) <= 0) return c.json({ error: 'taskId must name a card' }, 400);
    const refused = await autopilot.continueCard(taskId as number);
    if (refused) return c.json({ error: refused }, 409);
    return c.json(autopilot.status);
  });

  app.post('/api/runs/:id/stop', (c) => c.json({ ok: runner.stop(Number(c.req.param('id'))) }));
  app.get('/api/runs', (c) => {
    const limit = clamp(Number(c.req.query('limit') ?? 50), 1, 500);
    const kind = c.req.query('kind');
    const provider = c.req.query('provider');
    // One project's runs, runs older than one already shown (`before` is its id), and `slim` for the charts,
    // which need the numbers of many runs and none of their text.
    const projectId = Number(c.req.query('projectId'));
    const before = Number(c.req.query('before'));
    const slim = c.req.query('slim') === '1';
    const where = [kind ? 'kind = ?' : "kind != 'probe'"];
    const args: (string | number)[] = kind ? [kind] : [];
    if (provider) (where.push('provider = ?'), args.push(provider));
    if (Number.isInteger(projectId) && projectId > 0) (where.push('project_id = ?'), args.push(projectId));
    if (Number.isInteger(before) && before > 0) (where.push('id < ?'), args.push(before));
    // Not SELECT *: a run's log can be megabytes and the list doesn't show it.
    const columns = slim ? SUMMARY_COLUMNS.replace('prompt,', "'' AS prompt,").replace('result_text,', 'NULL AS result_text,') : SUMMARY_COLUMNS;
    const rows = db.sql.prepare(`SELECT ${columns} FROM runs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, limit) as Record<string, any>[];
    return c.json(rows.map(toSummary));
  });
  app.get('/api/runs/:id', (c) => {
    const r = db.sql.prepare('SELECT * FROM runs WHERE id = ?').get(Number(c.req.param('id'))) as Record<string, any> | undefined;
    if (!r) return c.json({ error: 'not found' }, 404);
    return c.json({ ...toSummary(r), log: r.log, tokens: r.tokens ? JSON.parse(r.tokens) : null, appended: r.appended });
  });

  // history
  app.get('/api/history', (c) => {
    const limit = clamp(Number(c.req.query('limit') ?? 200), 1, 2000);
    const pid = Number(c.req.query('projectId'));
    // `before`: the id of the oldest move already shown, to read the ones before it instead of everything again.
    const before = Number(c.req.query('before'));
    const where: string[] = [];
    const args: number[] = [];
    if (Number.isInteger(pid) && pid > 0) (where.push('e.project_id = ?'), args.push(pid));
    if (Number.isInteger(before) && before > 0) (where.push('e.id < ?'), args.push(before));
    const rows = db.sql
      .prepare(`SELECT e.*, p.config AS pconfig FROM board_events e LEFT JOIN projects p ON p.id = e.project_id${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY e.id DESC LIMIT ?`)
      .all(...args, limit) as Record<string, any>[];
    return c.json(rows.map(toEvent));
  });

  // the OS's own file/folder dialog, shown on the machine running Clauto (so only for requests from it)
  app.post('/api/pick-path', async (c) => {
    if (!isLoopback(clientAddr(c))) return c.json({ unsupported: true });
    const body = (await c.req.json().catch(() => ({}))) as { kind?: string; start?: string; title?: string };
    const start = (body.start ?? '').trim().replace(/^~(?=[\\/]|$)/, homedir());
    return c.json(await pickPath(body.kind === 'file' ? 'file' : 'dir', body.title || 'Choose a folder', isAbsolute(start) ? start : '', homedir()));
  });

  // folder browser for the path pickers in project settings
  app.get('/api/fs', (c) => {
    const raw = (c.req.query('path') ?? '').trim().replace(/^~(?=[\\/]|$)/, homedir());
    let dir = raw && isAbsolute(raw) ? resolve(raw) : homedir();
    while (!isDir(dir) && dirname(dir) !== dir) dir = dirname(dir);
    const files = c.req.query('files') === '1';
    const hidden = c.req.query('hidden') === '1';
    let entries: { name: string; path: string; dir: boolean }[] = [];
    let error: string | null = null;
    try {
      entries = readdirSync(dir, { withFileTypes: true })
        .filter((e) => hidden || !e.name.startsWith('.'))
        .map((e) => {
          const full = join(dir, e.name);
          return { name: e.name, path: full, dir: e.isDirectory() || (e.isSymbolicLink() && isDir(full)) };
        })
        .filter((e) => e.dir || (files && e.name.toLowerCase().endsWith('.md')))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .map(({ name, path, dir }) => ({ name, path, dir }));
    } catch (e) {
      error = (e as Error).message;
    }
    const parent = dirname(dir);
    return c.json({
      path: dir,
      parent: parent === dir ? null : parent,
      home: homedir(),
      root: parse(dir).root,
      isRepo: existsSync(join(dir, '.git')),
      entries,
      error,
    });
  });

  // projects
  app.get('/api/projects', (c) => c.json(db.listProjects()));
  app.post('/api/projects', async (c) => {
    const cfg = normalizeProject(legacyRun(await c.req.json<Partial<ProjectConfig>>()));
    const p = db.createProject(cfg);
    guard.update(db.listProjects(), [dataDir()]);
    connectBoard(p);
    refreshProjects();
    return c.json(p);
  });
  app.put('/api/projects/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const existing = db.getProject(id);
    if (!existing) return c.json({ error: 'not found' }, 404);
    const cfg = normalizeProject({ ...existing, ...legacyRun(await c.req.json<Partial<ProjectConfig>>()) });
    db.updateProject(id, cfg);
    if (cfg.kanbanPath !== existing.kanbanPath) {
      guard.update(db.listProjects(), [dataDir()]);
      connectBoard(db.getProject(id)!);
    }
    refreshProjects();
    return c.json(db.getProject(id));
  });
  // ?purge=1 also erases everything Clauto recorded for the project; without it only the project goes and its history stays.
  app.delete('/api/projects/:id', (c) => {
    const id = Number(c.req.param('id'));
    const purge = c.req.query('purge') === '1';
    const running = db.sql.prepare("SELECT 1 FROM runs WHERE project_id = ? AND status = 'running'").get(id);
    if (purge && (autopilot.busyIn(id) || shipper.job(id)?.state === 'running' || running)) {
      return c.json({ error: 'Something is running in this project right now. Pause autopilot or wait for it to finish, then try again.' }, 409);
    }
    previews.stop(id);
    const counts = purge ? db.tx(() => purgeProject(id)) : null;
    db.deleteProject(id);
    if (purge) estimator.invalidate();
    refreshProjects();
    return c.json({ ok: true, purged: counts });
  });
  app.post('/api/projects/reorder', async (c) => {
    const { ids } = await c.req.json<{ ids: number[] }>();
    db.reorderProjects(ids);
    refreshProjects();
    return c.json(db.listProjects());
  });
  app.get('/api/projects/:id/check', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    return c.json(await checkProject(p));
  });
  app.post('/api/projects/:id/terminal', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'Project not found' }, 404);
    if (!p.dir || !isDir(p.dir)) return c.json({ error: 'Project directory does not exist or is not a folder' }, 400);
    await (opts.openTerminal ?? openTerminal)(p.dir);
    return c.json({ ok: true });
  });
  // The app's own icon from its folder, or one made from the project's name. A found SVG is the project's file:
  // the headers keep it an image (no scripts, no sniffing) even when opened on its own.
  app.get('/api/projects/:id/icon', (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const icon = icons.get(p);
    const headers = {
      'Cache-Control': 'no-cache',
      ETag: icon.etag,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      'X-Clauto-Icon': icon.made ? 'made' : 'app',
    };
    if (c.req.header('if-none-match') === icon.etag) return c.body(null, 304, headers);
    return c.body(new Uint8Array(icon.body), 200, { ...headers, 'Content-Type': icon.type });
  });
  app.get('/api/projects/:id/branches', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    return c.json(isDir(p.dir) && (await isRepo(p.dir)) ? await branchNames(p.dir) : []);
  });
  app.get('/api/projects/:id/board', (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const file = p.kanbanPath ? resolveBoardFile(p.kanbanPath, guard) : null;
    if (!file || !existsSync(file)) return c.json({ error: 'board file not found' }, 404);
    return c.json(store.view(file));
  });
  // Cards added, moved and deleted on the board in the app. A card is named by its lane and place on the board as
  // it was shown, with its title, so cards without a Clauto id work too; a board that changed since gets a 409.
  function boardEdit(c: Context, edit: (file: string, p: Project) => unknown) {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    let file: string | null = null;
    try {
      file = p.kanbanPath ? resolveBoardFile(p.kanbanPath, guard) : null;
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
    if (!file || !existsSync(file)) return c.json({ error: 'board file not found' }, 404);
    try {
      edit(file, p);
    } catch (e) {
      if (e instanceof BoardChangedError || e instanceof CardBusyError) return c.json({ error: e.message }, 409);
      return c.json({ error: (e as Error).message }, 400);
    }
    pushState();
    return c.json(store.view(file));
  }
  class CardBusyError extends Error {}
  function cardRef(v: unknown): CardRef {
    const r = (v ?? {}) as Partial<CardRef>;
    if (typeof r.lane !== 'string' || typeof r.title !== 'string' || !Number.isInteger(r.index) || r.index! < 0) throw new Error('card must name its lane, index and title');
    return { lane: r.lane, index: r.index!, title: r.title };
  }
  /** Autopilot works on the card `ref` points at (or is about to resume it): it moves that card itself. */
  function assertFree(file: string, p: Project, ref: CardRef) {
    const id = store.view(file).lanes.find((l) => l.name.toLowerCase() === ref.lane.toLowerCase())?.cards[ref.index]?.id;
    if (id && autopilot.tasks.waiting().some((t) => t.project_id === p.id && t.card_id === id))
      throw new CardBusyError('Autopilot is working on this card. Wait for it to finish, or stop it, then try again.');
  }
  app.post('/api/projects/:id/board/cards', async (c) => {
    const { lane, title } = await c.req.json<{ lane?: unknown; title?: unknown }>().catch(() => ({ lane: undefined, title: undefined }));
    const text = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
    if (typeof lane !== 'string' || !text) return c.json({ error: 'A card needs a lane and a title' }, 400);
    if (text.length > MAX_CARD_TITLE) return c.json({ error: `A card title can be ${MAX_CARD_TITLE} characters at most` }, 400);
    return boardEdit(c, (file) => store.addCard(file, lane, text));
  });
  app.post('/api/projects/:id/board/cards/move', async (c) => {
    const body = await c.req.json<{ card?: unknown; to?: unknown; index?: unknown }>().catch(() => ({}) as { card?: unknown; to?: unknown; index?: unknown });
    return boardEdit(c, (file, p) => {
      const ref = cardRef(body.card);
      if (typeof body.to !== 'string') throw new Error('to must name a lane');
      assertFree(file, p, ref);
      store.moveCardTo(file, ref, body.to, typeof body.index === 'number' && Number.isFinite(body.index) ? body.index : undefined);
    });
  });
  app.post('/api/projects/:id/board/cards/delete', async (c) => {
    const body = await c.req.json<{ card?: unknown }>().catch(() => ({}) as { card?: unknown });
    return boardEdit(c, (file, p) => {
      const ref = cardRef(body.card);
      assertFree(file, p, ref);
      store.deleteCard(file, ref);
    });
  });
  // `format: 'list'` starts a missing board as a plain Markdown list instead of an Obsidian Kanban board.
  app.post('/api/projects/:id/board/init', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { format } = await c.req.json<{ format?: string }>().catch(() => ({ format: undefined }));
    // No board at all (its file was deleted): start one in Clauto's folder.
    if (!p.kanbanPath) return c.json(store.view(newAppBoard(p, format).kanbanPath));
    let file = resolveBoardFile(p.kanbanPath, guard);
    if (!file && isDir(p.kanbanPath)) file = join(p.kanbanPath, `${safeFileName(p.name)}.md`);
    if (!file) return c.json({ error: 'kanban path must be a .md file or a folder' }, 400);
    if (existsSync(file)) store.addMissingLanes(file);
    else store.create(file, format === 'list' ? 'list' : 'kanban');
    watcher.acknowledge(p.id, file);
    refreshProjects();
    return c.json(store.view(file));
  });
  // The board file as text, to edit in the app. `version` is what a save must name, so it can't overwrite a change made since.
  app.get('/api/projects/:id/board/file', (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const file = p.kanbanPath ? resolveBoardFile(p.kanbanPath, guard) : null;
    if (!file || !existsSync(file)) return c.json({ error: 'board file not found' }, 404);
    const text = readFileSync(file, 'utf8');
    return c.json({ path: file, text, version: hash(text) });
  });
  app.put('/api/projects/:id/board/file', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { text, version } = await c.req.json<{ text: unknown; version?: unknown }>();
    if (typeof text !== 'string') return c.json({ error: 'text must be a string' }, 400);
    if (text.length > MAX_BOARD_CHARS) return c.json({ error: 'The file is too big for a board (2 MB at most).' }, 413);
    const file = p.kanbanPath ? resolveBoardFile(p.kanbanPath, guard) : null;
    if (!file || !existsSync(file)) return c.json({ error: 'board file not found' }, 404);
    if (hash(readFileSync(file, 'utf8')) !== version) {
      return c.json({ error: 'The board changed since you opened it (autopilot or another editor). Reload it to see the change, then edit again.' }, 409);
    }
    store.replace(file, text);
    pushState();
    return c.json({ path: file, text, version: hash(text) });
  });
  // A Markdown file dropped on the project: saved in the board's folder (or the project folder) and made the project's board.
  // An existing file of that name is only replaced with `replace: true`; the previous board file is left as it is.
  app.post('/api/projects/:id/board/import', async (c) => {
    const id = Number(c.req.param('id'));
    const p = db.getProject(id);
    if (!p) return c.json({ error: 'not found' }, 404);
    const { name, text, replace } = await c.req.json<{ name: unknown; text: unknown; replace?: boolean }>();
    if (typeof name !== 'string' || typeof text !== 'string') return c.json({ error: 'name and text are required' }, 400);
    if (!/\.(md|markdown)$/i.test(name)) return c.json({ error: 'Only Markdown (.md) files can be a board.' }, 400);
    if (text.length > MAX_BOARD_CHARS) return c.json({ error: 'The file is too big for a board (2 MB at most).' }, 413);
    const folder = isDir(p.kanbanPath) ? p.kanbanPath : p.dir;
    if (!folder || !isDir(folder)) return c.json({ error: 'The project folder does not exist, so the file has nowhere to go.' }, 400);
    const file = join(folder, `${safeFileName(parse(name.split(/[\\/]/).pop() ?? name).name)}.md`);
    guard.assert(file);
    if (existsSync(file) && !replace && readFileSync(file, 'utf8') !== text) return c.json({ error: `${file} already exists.`, path: file }, 409);
    store.replace(file, text);
    db.updateProject(id, normalizeProject({ ...p, kanbanPath: file }));
    guard.update(db.listProjects(), [dataDir()]);
    connectBoard(db.getProject(id)!);
    refreshProjects();
    return c.json(db.getProject(id));
  });
  // A new board kept in Clauto's own data folder, for a project with no vault or board of its own. The previous board
  // file is left as it is.
  app.post('/api/projects/:id/board/create', async (c) => {
    const id = Number(c.req.param('id'));
    const p = db.getProject(id);
    if (!p) return c.json({ error: 'not found' }, 404);
    const { format } = await c.req.json<{ format?: string }>().catch(() => ({ format: undefined }));
    return c.json(newAppBoard(p, format));
  });
  // Delete the board file from disk. The project is left without a board, so autopilot skips it until it gets a new
  // one; the kanban path is cleared too, or a folder path would quietly pick up another note in that folder.
  app.delete('/api/projects/:id/board', (c) => {
    const id = Number(c.req.param('id'));
    const p = db.getProject(id);
    if (!p) return c.json({ error: 'not found' }, 404);
    if (autopilot.busyIn(id) || shipper.job(id)?.state === 'running') {
      return c.json({ error: 'Autopilot or Review & push is working on a card from this board. Wait for it to finish, or stop it, then try again.' }, 409);
    }
    let file: string | null = null;
    try {
      file = p.kanbanPath ? resolveBoardFile(p.kanbanPath, guard) : null;
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
    if (!file || !existsSync(file)) return c.json({ error: 'board file not found' }, 404);
    unlinkSync(file);
    store.ownWrites.delete(file);
    db.updateProject(id, normalizeProject({ ...p, kanbanPath: '' }));
    refreshProjects();
    return c.json({ deleted: file, project: db.getProject(id) });
  });
  // review and push: works like a pull request for the project's finished task branches
  app.get('/api/projects/:id/report', (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    return c.json(projectReport(db, p.id));
  });
  app.get('/api/projects/:id/changes', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const view = await shipper.changes(p);
    // Opening review also updates badges after Git was changed outside Clauto.
    pushState();
    return c.json(view);
  });
  app.post('/api/projects/:id/ship', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    // `push: false` merges only, so the merged result can be tried before it is pushed.
    const { branches, push } = await c.req.json<{ branches: string[]; push?: boolean }>();
    try {
      return c.json(await shipper.start(p, Array.isArray(branches) ? branches.map(String) : [], push !== false));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  app.post('/api/projects/:id/discard', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { branch, card = 'backlog' } = await c.req.json<{ branch: string; card?: CardFate }>();
    if (!['requeue', 'backlog', 'delete'].includes(card)) return c.json({ error: 'card must be requeue, backlog or delete' }, 400);
    try {
      const view = await shipper.discard(p, String(branch), card);
      pushState();
      return c.json(view);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  app.post('/api/projects/:id/discard-selected', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { branches, card = 'backlog' } = await c.req.json<{ branches: string[]; card?: CardFate }>();
    if (!Array.isArray(branches) || !branches.length || branches.some((b) => typeof b !== 'string' || !b.startsWith('clauto/'))) {
      return c.json({ error: 'Select at least one card branch to discard' }, 400);
    }
    if (!['requeue', 'backlog', 'delete'].includes(card)) return c.json({ error: 'card must be requeue, backlog or delete' }, 400);
    try {
      const view = await shipper.discardMany(p, branches, card);
      pushState();
      return c.json(view);
    } catch (e) {
      pushState();
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  app.post('/api/projects/:id/refine', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { branch, prompt, model, effort } = await c.req.json<{ branch: string; prompt: string; model?: string; effort?: Effort }>();
    if (typeof branch !== 'string' || !branch.startsWith('clauto/')) return c.json({ error: 'branch must be a card branch' }, 400);
    if (typeof prompt !== 'string' || !prompt.trim()) return c.json({ error: 'empty prompt' }, 400);
    if (model !== undefined && (typeof model !== 'string' || !model.trim())) return c.json({ error: 'model must be a non-empty string' }, 400);
    if (effort !== undefined && !EFFORTS.includes(effort)) return c.json({ error: 'invalid effort' }, 400);
    try {
      return c.json(await shipper.refine(p, branch, prompt, { model: model?.trim(), effort }));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  // Stops a merge that is running: what it merged so far is taken back.
  app.post('/api/projects/:id/ship/cancel', (c) => {
    if (!shipper.cancel(Number(c.req.param('id')))) return c.json({ error: 'No merge is running that can still be cancelled.' }, 409);
    return c.json({ ok: true });
  });
  // Takes the last merge back, while nothing was pushed or committed on top of it.
  app.post('/api/projects/:id/undo-merge', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    try {
      const view = await shipper.undoMerge(p);
      pushState();
      return c.json(view);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  // One file's changes on a card branch, as a unified diff.
  app.get('/api/projects/:id/diff', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const branch = c.req.query('branch') ?? '';
    const file = c.req.query('file') ?? '';
    if (!branch.startsWith('clauto/') || !file) return c.json({ error: 'branch must be a card branch, and file a path in it' }, 400);
    try {
      return c.json(await shipper.diff(p, branch, file));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  app.get('/api/projects/:id/commit-message', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const sha = c.req.query('sha') ?? '';
    if (!/^[0-9a-f]{4,40}$/i.test(sha)) return c.json({ error: 'sha must be a commit hash' }, 400);
    try {
      return c.json({ message: await shipper.commitText(p, sha) });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  app.post('/api/projects/:id/reword-commit', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { branch, sha, message } = await c.req.json<{ branch: string; sha: string; message: string }>();
    if (typeof branch !== 'string' || !branch.startsWith('clauto/')) return c.json({ error: 'branch must be a card branch' }, 400);
    if (typeof sha !== 'string' || !/^[0-9a-f]{4,40}$/i.test(sha)) return c.json({ error: 'sha must be a commit hash' }, 400);
    if (typeof message !== 'string' || !message.trim() || message.length > 5000) return c.json({ error: 'A commit message is 1 to 5000 characters' }, 400);
    try {
      return c.json(await shipper.reword(p, branch, sha, message));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  // Calls off a queued follow-up, or stops a running one.
  app.post('/api/projects/:id/refine/stop', (c) => c.json({ ok: shipper.stopRefine(Number(c.req.param('id'))) }));
  app.post('/api/projects/:id/drop-commit', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { branch, sha } = await c.req.json<{ branch: string; sha: string }>();
    try {
      const view = await shipper.dropCommit(p, String(branch), String(sha));
      pushState();
      return c.json(view);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });

  app.post('/api/projects/:id/revert-commit', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { sha } = await c.req.json<{ sha: string }>();
    if (typeof sha !== 'string' || !/^[0-9a-f]{4,40}$/i.test(sha)) return c.json({ error: 'sha must be a commit hash' }, 400);
    try {
      const view = await shipper.revertCommit(p, sha);
      pushState();
      return c.json(view);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });

  // run a branch, or try a finished card: its branch, started on its own with the project's run commands
  app.get('/api/projects/:id/run-branches', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    return c.json(await previews.branches(p));
  });
  app.post('/api/projects/:id/try', async (c) => {
    const p = db.getProject(Number(c.req.param('id')));
    if (!p) return c.json({ error: 'not found' }, 404);
    const { branch, cardId } = await c.req.json<{ branch?: string; cardId?: string }>();
    try {
      return c.json(await previews.start(p, { branch: branch ? String(branch) : undefined, cardId: cardId ? String(cardId) : undefined }));
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
  app.delete('/api/projects/:id/try', (c) => c.json({ ok: previews.stop(Number(c.req.param('id'))) }));

  // App updates share startup results and stream progress to every connected sidebar.
  app.get('/api/updates', (c) => c.json(updates.status));
  app.post('/api/updates/check', async (c) => {
    const { startup } = await c.req.json<{ startup?: boolean }>();
    return c.json(await updates.check(!startup));
  });
  app.post('/api/updates/install', async (c) => c.json(await updates.start(), 202));

  // autopilot
  app.post('/api/autopilot', async (c) => {
    const { action } = await c.req.json<{ action: 'start' | 'pause' | 'pause-after' | 'stop' }>();
    if (action === 'start' && settings().simpleMode) return c.json({ error: 'Clauto is in simple mode, where autopilot is off. Run a card yourself from its board, or turn simple mode off in Settings.' }, 409);
    if (action === 'start') autopilot.start();
    else if (action === 'pause') autopilot.pause();
    else if (action === 'pause-after') autopilot.pauseAfterTask();
    else if (action === 'stop') await autopilot.stopNow();
    return c.json(autopilot.status);
  });

  app.post('/api/autopilot/effort', async (c) => {
    const { effort } = await c.req.json<{ effort: AutopilotEffort }>();
    if (!AUTOPILOT_EFFORTS.includes(effort)) return c.json({ error: `unknown effort: ${effort}` }, 400);
    autopilot.setEffort(effort);
    return c.json(autopilot.status);
  });
  app.post('/api/autopilot/provider', async (c) => {
    const { provider } = await c.req.json<{ provider: AutopilotProvider }>();
    if (!AUTOPILOT_PROVIDERS.includes(provider)) return c.json({ error: `unknown provider: ${provider}` }, 400);
    if (isProvider(provider) && !added(settings(), provider)) return c.json({ error: notAdded(provider) }, 400);
    autopilot.setProvider(provider);
    return c.json(autopilot.status);
  });

  // The live status notification on a phone: Web Push to each device that turned it on (see live.ts).
  app.get('/api/push/key', (c) => c.json({ publicKey: webPush.publicKey() }));
  app.post('/api/push/subscribe', async (c) => {
    const { subscription } = await c.req.json<{ subscription: unknown }>();
    const sub = parseSubscription(subscription);
    if (typeof sub === 'string') return c.json({ error: sub }, 400);
    webPush.add(sub);
    // The status at once, so the notification shows up as it is turned on; reading usage every minute starts now too.
    void live.welcome([sub]);
    return c.json({ ok: true, devices: webPush.count });
  });
  app.post('/api/push/unsubscribe', async (c) => {
    const { endpoint } = await c.req.json<{ endpoint: unknown }>();
    if (typeof endpoint !== 'string') return c.json({ error: 'endpoint must be text' }, 400);
    return c.json({ ok: webPush.remove(endpoint), devices: webPush.count });
  });
  // Whether this device's subscription is known here, for the switch in Settings.
  app.post('/api/push/check', async (c) => {
    const { endpoint } = await c.req.json<{ endpoint: unknown }>();
    return c.json({ subscribed: typeof endpoint === 'string' && webPush.has(endpoint), devices: webPush.count });
  });
  // The notification's buttons: the phone redraws it from this as soon as the button's action is done.
  app.get('/api/push/status', (c) => c.json({ ...liveStatus(), alert: null } satisfies LiveStatus));
  // Its Refresh button: read every account's usage now (the free usage reports, never a prompt).
  app.post('/api/push/refresh', async (c) => {
    await pollUsage(true);
    return c.json({ ...liveStatus(), alert: null } satisfies LiveStatus);
  });

  // Clauto's window on this computer, autopilot's controls and the chat views each have a file of their own.
  const routeDeps: RouteDeps = {
    app, db, hub, store, guard, autopilot, shipper, runner, widget, settings, pushState,
    port: opts.port ?? 4711,
    clientAddr,
    trusted,
    local: (c) => isLoopback(clientAddr(c)),
    windows,
    openWindow: opts.openWindow,
    boardEdit,
    cardRef,
    assertFree,
  };
  registerWindowRoutes(routeDeps);
  registerControlRoutes(routeDeps);
  registerChatRoutes(routeDeps);

  // The desktop widget. Answers at once: installing its runtime the first time can take a minute, and the state push follows it.
  app.post('/api/widget', async (c) => {
    const { on } = await c.req.json<{ on?: unknown }>();
    if (typeof on !== 'boolean') return c.json({ error: 'on must be true or false' }, 400);
    db.saveSettings({ ...settings(), desktopWidget: on });
    void widget.sync(on);
    pushState();
    return c.json(widget.status);
  });

  // --- your data: export it, clear it, or let it expire ---

  /** The whole database as a download, streamed table by table so a big history isn't built in memory. */
  app.get('/api/export', (c) => {
    const withLogs = c.req.query('logs') === '1';
    const stamp = new Date();
    const day = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')}`;
    const runColumns = (db.sql.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((r) => r.name).filter((n) => withLogs || n !== 'log');
    const body = ReadableStream.from(exportChunks(db, { version: VERSION, exportedAt: stamp.toISOString(), settings: settings(), projects: db.listProjects() }, runColumns));
    return new Response(body, {
      headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="clauto-export-${day}.json"`, 'cache-control': 'no-store' },
    });
  });

  /** What 'runs', 'history' and 'usage' erase; 'all' is all three. Only from this computer or your tailnet. */
  app.post('/api/data/clear', async (c) => {
    if (!trusted(c)) return c.json({ error: 'Clear data from this computer or your tailnet.' }, 403);
    const { scope } = await c.req.json<{ scope: string }>();
    if (!['runs', 'history', 'usage', 'all'].includes(scope)) return c.json({ error: 'scope must be runs, history, usage or all' }, 400);
    if (autopilot.working || runner.activeCount > 0 || shipper.running) return c.json({ error: 'Autopilot, a prompt or a review is running. Stop it first, then clear.' }, 409);
    const counts = db.tx(() => {
      if (scope === 'history' || scope === 'all') db.sql.exec('DELETE FROM project_reviews; DELETE FROM review_work;');
      return {
        runsBlanked: scope === 'runs' ? blankRuns(Date.now()) : 0,
        runsDeleted: scope === 'history' || scope === 'all' ? affected("DELETE FROM runs WHERE status != 'running'") : 0,
        tasksDeleted: scope === 'history' || scope === 'all' ? affected(`DELETE FROM tasks WHERE state NOT IN (${ACTIVE_STATES.map((s) => `'${s}'`).join(',')})`) : 0,
        boardEventsDeleted: scope === 'history' || scope === 'all' ? affected('DELETE FROM board_events') : 0,
        usageSnapshotsDeleted: scope === 'usage' || scope === 'all' ? affected('DELETE FROM usage_snapshots') : 0,
      };
    });
    // What autopilot learned about card sizes came from the tasks that are gone now.
    if (scope === 'history' || scope === 'all') affected("DELETE FROM meta WHERE key LIKE 'sizing:%'");
    estimator.invalidate();
    pushState();
    return c.json({ ok: true, scope, counts });
  });

  const affected = (sql: string, ...params: (string | number)[]) => Number(db.sql.prepare(sql).run(...params).changes);

  /** Blank the text of finished runs started before `before`. The numbers the estimator learns from stay. */
  function blankRuns(before: number): number {
    return affected(
      `UPDATE runs SET prompt = '', appended = '', log = '', result_text = NULL, structured = NULL, error = NULL, denials = NULL
       WHERE started_at <= ? AND status != 'running'
         AND (prompt != '' OR appended != '' OR log != '' OR result_text IS NOT NULL OR structured IS NOT NULL OR error IS NOT NULL OR denials IS NOT NULL)`,
      before,
    );
  }

  function purgeProject(id: number) {
    return {
      runs: affected('DELETE FROM runs WHERE project_id = ?', id),
      tasks: affected('DELETE FROM tasks WHERE project_id = ?', id),
      boardEvents: affected('DELETE FROM board_events WHERE project_id = ?', id),
      reviews: affected('DELETE FROM project_reviews WHERE project_id = ?', id),
      reviewWork: affected('DELETE FROM review_work WHERE project_id = ?', id),
      // As text: a number would be bound as a real and read "snap:1.0:…".
      meta: affected("DELETE FROM meta WHERE key LIKE 'snap:' || ? || ':%' OR key = 'ideas:' || ? OR key = 'sizing:' || ?", String(id), String(id), String(id)),
    };
  }

  /** The daily clean-up. With a retention period set, old run text and board history go; old usage readings always do. */
  function prune() {
    const days = settings().retentionDays;
    const out = { runsBlanked: 0, boardEventsDeleted: 0, usageSnapshotsDeleted: 0 };
    db.tx(() => {
      if (days > 0) {
        const cutoff = Date.now() - days * 86_400_000;
        out.runsBlanked = blankRuns(cutoff);
        out.boardEventsDeleted = affected('DELETE FROM board_events WHERE ts < ?', cutoff);
      }
      out.usageSnapshotsDeleted = affected('DELETE FROM usage_snapshots WHERE ts < ?', Date.now() - USAGE_KEEP_DAYS * 86_400_000);
    });
    if (out.runsBlanked) estimator.invalidate();
    return out;
  }

  // Unknown API paths are an error, not the web page.
  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  // static web UI (built by `npm run build`)
  const dist = join(ROOT, 'web/dist');
  if (existsSync(dist)) {
    // Hashed assets never change under their name. Everything else, the page above all, is checked with the server
    // every time: with only a Last-Modified date a browser (or the desktop widget) keeps loading the old build for
    // hours after an update.
    const caching = (path: string) => (/[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
    app.use('/*', serveStatic({ root: relativeToCwd(dist), onFound: (path, c) => c.header('Cache-Control', caching(path)) }));
    app.get('*', (c) => {
      c.header('Cache-Control', 'no-cache');
      return c.html(readFileSync(join(dist, 'index.html'), 'utf8'));
    });
  } else {
    app.get('/', (c) => c.text('Clauto API is running. Build the UI with `npm run build`, or use `npm run dev` for the dev server.'));
  }

  async function checkProject(p: Project) {
    const problems: string[] = [];
    if (!isDir(p.dir)) problems.push('Project folder does not exist.');
    else if (!(await isRepo(p.dir))) problems.push('Project folder is not a git repository.');
    let board: string | null = null;
    try {
      board = p.kanbanPath ? resolveBoardFile(p.kanbanPath, guard) : null;
    } catch (e) {
      problems.push((e as Error).message);
    }
    let missing: string[] = [];
    if (board && !existsSync(board)) board = null;
    if (!p.kanbanPath) problems.push(`${NO_BOARD}: autopilot skips this project until it has one.`);
    else if (!board) problems.push('No kanban board found at the kanban path.');
    else missing = store.view(board).missingLanes;
    if (missing.length) problems.push(`Board is missing lanes: ${missing.join(', ')}`);
    return { ok: problems.length === 0, problems, board, missingLanes: missing };
  }

  let usageTimer: NodeJS.Timeout | null = null;
  let pruneTimer: NodeJS.Timeout | null = null;
  let pruneSoon: NodeJS.Timeout | null = null;
  function boot() {
    refreshProjects();
    // Tasks that ended while Clauto wasn't looking still count toward what it learns.
    try {
      calibrator.catchUp();
    } catch (e) {
      console.error('[calibrate]', e);
    }
    autopilot.boot();
    // The usage reports are free to read: keep the limits current, including use from outside Clauto.
    void pollUsage();
    usageTimer = setInterval(() => void pollUsage(), USAGE_TICK_MS);
    usageTimer.unref();
    live.start();
    ntfyLive?.start();
    usageAlerts.start();
    // Once shortly after start (a server that restarts often would never reach a daily timer), then daily.
    const safePrune = () => {
      try {
        prune();
      } catch (e) {
        console.error('[prune]', e);
      }
    };
    pruneSoon = setTimeout(safePrune, 60_000);
    pruneSoon.unref();
    pruneTimer = setInterval(safePrune, 24 * 3600_000);
    pruneTimer.unref();
    if (settings().desktopWidget) void widget.sync(true);
  }

  function close() {
    closed = true;
    if (pushTimer) clearTimeout(pushTimer);
    watcher.close();
    previews.stopAll();
    terminal.close();
    widget.stop();
    live.stop();
    ntfyLive?.stop();
    usageAlerts.stop();
    if (usageTimer) clearInterval(usageTimer);
    if (pruneTimer) clearInterval(pruneTimer);
    if (pruneSoon) clearTimeout(pruneSoon);
  }

  // For a restart on code changes: let running work finish and start nothing new.
  const drain = () => autopilot.drain();
  const restartBlocked = () => updates.busy;

  return { app, boot, close, drain, idle, restartBlocked, updates, prune, db, autopilot, shipper, hub, usage, runner, store, estimator, calibrator, auth, webPush, live, ntfyLive: ntfyLive!, usageAlerts, notifier, terminal };
}

/** A request the client got wrong: the message is shown to them as is. */
class BadRequest extends Error {}

const textField = (v: unknown, key: string, fallback = ''): string => {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  throw new BadRequest(`${key} must be text`);
};

/** A flag from JSON, or from a form that sent "true" / "false". Missing means `fallback`. */
const boolField = (v: unknown, fallback: boolean): boolean => (v === undefined || v === null ? fallback : typeof v === 'string' ? !/^(false|0|no|off|)$/i.test(v.trim()) : !!v);

/** One of a fixed set of words; missing means `fallback`. */
function oneOfField<T extends string>(v: unknown, key: string, allowed: readonly T[], fallback: T): T {
  if (v === undefined || v === null || v === '') return fallback;
  if (!allowed.includes(v as T)) throw new BadRequest(`${key} must be one of ${allowed.join(', ')}`);
  return v as T;
}

/** A whole number kept within `lo`..`hi`; missing or not a number means `fallback`. */
function intField(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? clamp(Math.round(n), lo, hi) : fallback;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_ENV = 50;
/** A project's extra environment: names a shell accepts, values as text. Clauto's own switches can't be set from here. */
function envField(v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new BadRequest('env must be an object of NAME: value');
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(v as Record<string, unknown>).slice(0, MAX_ENV)) {
    if (!ENV_NAME.test(name)) throw new BadRequest(`"${name}" is not a valid environment variable name`);
    if (/^(CLAUTO_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|LD_PRELOAD$|DYLD_)/.test(name)) throw new BadRequest(`${name} can't be set per project`);
    if (value === null || value === undefined) continue;
    if (typeof value === 'object') throw new BadRequest(`env.${name} must be text`);
    out[name] = String(value).slice(0, 4000);
  }
  return out;
}

/** An icon chosen for a project: a path inside its folder, never one that climbs out of it. */
function iconFileField(v: unknown): string {
  const text = textField(v, 'iconFile').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!text) return '';
  if (isAbsolute(text) || text.split('/').includes('..')) throw new BadRequest('The icon must be a file inside the project folder');
  if (!/\.(png|jpe?g|webp|gif|svg|ico)$/i.test(text)) throw new BadRequest('The icon must be an image (png, jpg, webp, gif, svg or ico)');
  return text.slice(0, 500);
}

/** A client written before a project could have several run commands sends the one it has. */
function legacyRun(body: Partial<ProjectConfig> & { runCommand?: unknown }): Partial<ProjectConfig> {
  const { runCommand, ...rest } = body;
  return rest.runCommands === undefined && runCommand !== undefined ? { ...rest, runCommands: [runCommand as string] } : rest;
}

function normalizeProject(input: Partial<ProjectConfig>): ProjectConfig {
  const raw = { ...DEFAULT_PROJECT, ...pick(input) } as Record<string, unknown>;
  const provider = textField(raw.provider, 'provider');
  if (![...PROVIDERS, 'auto', 'both'].includes(provider)) throw new BadRequest('Choose Claude, Codex, Antigravity, Auto or both');
  const leadProvider = textField(raw.leadProvider, 'leadProvider');
  if (!isProvider(leadProvider)) throw new BadRequest('Choose a lead provider');
  const effort = textField(raw.effort, 'effort');
  if (effort && !EFFORTS.includes(effort as Effort)) throw new BadRequest(`effort must be one of ${EFFORTS.join(', ')}`);
  if (raw.allowedTools !== undefined && raw.allowedTools !== null && !Array.isArray(raw.allowedTools)) throw new BadRequest('allowedTools must be a list');
  if (raw.runCommands !== null && !Array.isArray(raw.runCommands)) throw new BadRequest('runCommands must be a list');
  if (!['auto', 'web', 'desktop'].includes(String(raw.runMode))) throw new BadRequest('Choose Auto, Web or Desktop for the run mode');
  const cfg: ProjectConfig = {
    provider: provider as ProviderMode,
    leadProvider: leadProvider as Provider,
    name: textField(raw.name, 'name') || 'Untitled project',
    dir: '',
    kanbanPath: '',
    testCommand: textField(raw.testCommand, 'testCommand'),
    runCommands: ((raw.runCommands as unknown[] | null) ?? []).map((t) => textField(t, 'runCommands')).filter(Boolean),
    runUrl: textField(raw.runUrl, 'runUrl'),
    runMode: raw.runMode as ProjectConfig['runMode'],
    dial: Number.isFinite(Number(raw.dial)) && raw.dial !== null && raw.dial !== '' ? clamp(Number(raw.dial), 0, 1) : DEFAULT_PROJECT.dial,
    allowedTools: ((raw.allowedTools as unknown[] | null | undefined) ?? []).map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean),
    autoPermissions: boolField(raw.autoPermissions, true),
    extraInstructions: textField(raw.extraInstructions, 'extraInstructions'),
    baseBranch: textField(raw.baseBranch, 'baseBranch'),
    pushBranch: textField(raw.pushBranch, 'pushBranch'),
    allowPush: boolField(raw.allowPush, false),
    autoDone: boolField(raw.autoDone, false),
    enabled: boolField(raw.enabled, true),
    chat: oneOfField(raw.chat, 'chat', CHAT_MODES, DEFAULT_PROJECT.chat),
    chatMaxCards: intField(raw.chatMaxCards, 2, 20, DEFAULT_PROJECT.chatMaxCards),
    selfCheck: oneOfField(raw.selfCheck, 'selfCheck', ['inherit', 'on', 'off'] as const, DEFAULT_PROJECT.selfCheck),
    testTimeoutMin: intField(raw.testTimeoutMin, 1, 240, DEFAULT_PROJECT.testTimeoutMin),
    testAttempts: intField(raw.testAttempts, 1, 6, DEFAULT_PROJECT.testAttempts),
    ideas: boolField(raw.ideas, true),
    env: envField(raw.env),
    dailyCardLimit: intField(raw.dailyCardLimit, 0, 500, DEFAULT_PROJECT.dailyCardLimit),
    iconFile: iconFileField(raw.iconFile),
  };
  for (const k of ['dir', 'kanbanPath'] as const) {
    const v = textField(raw[k], k).replace(/^~(?=[\\/]|$)/, homedir());
    if (v && !isAbsolute(v)) throw new BadRequest(`${k === 'dir' ? 'Project folder' : 'Kanban path'} must be an absolute path`);
    cfg[k] = v ? resolve(v) : '';
  }
  if (cfg.runUrl && !/^https?:\/\/\S+$/i.test(cfg.runUrl)) throw new BadRequest('App address must start with http:// or https://');
  const problem = branchNameProblem(cfg.pushBranch);
  if (problem) throw new BadRequest(`Push branch "${cfg.pushBranch}": ${problem}`);
  const model = textField(raw.model, 'model');
  if (model) cfg.model = model;
  if (effort) cfg.effort = effort as Effort;
  return cfg;
}

const RETENTION_DAYS = [0, 7, 30, 90, 180, 365];
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The settings a PUT would produce: the stored ones with each given field checked and, for numbers, clamped.
 * Anything wrong rejects the whole request, so nothing is half-saved. Unknown fields are ignored.
 */
function parseSettings(body: unknown, prev: Settings): Settings {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('Settings must be a JSON object');
  const b = body as Record<string, unknown>;
  const next: Settings = structuredClone(prev);
  const has = (o: Record<string, unknown>, k: string) => o[k] !== undefined;
  const number = (v: unknown, key: string): number => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
    if (!Number.isFinite(n)) throw new BadRequest(`${key} must be a number`);
    return n;
  };
  const string = (v: unknown, key: string, max: number): string => {
    if (typeof v !== 'string') throw new BadRequest(`${key} must be text`);
    return v.trim().slice(0, max);
  };
  const oneOf = <T extends string>(v: unknown, key: string, allowed: readonly T[]): T => {
    if (!allowed.includes(v as T)) throw new BadRequest(`${key} must be ${allowed.join(' or ')}`);
    return v as T;
  };
  // Codex takes no "max": what it runs as instead is its strongest effort.
  const rung = (v: unknown, efforts: readonly Effort[]): Rung | null => {
    const r = v as Partial<Rung> | null;
    const model = typeof r?.model === 'string' ? r.model.trim().slice(0, 100) : '';
    const effort = r?.effort === 'max' && !efforts.includes('max') ? 'xhigh' : r?.effort;
    return model && efforts.includes(effort as Effort) ? { model, effort: effort as Effort } : null;
  };
  const ladder = (v: unknown, key: string, efforts: readonly Effort[]): Rung[] => {
    if (!Array.isArray(v)) throw new BadRequest(`${key} must be a list of model and effort steps`);
    const steps = v.map((r) => rung(r, efforts)).filter((r): r is Rung => !!r).slice(0, 50);
    if (!steps.length) throw new BadRequest(`${key} needs at least one step with a model and an effort (${efforts.join(', ')})`);
    return steps;
  };
  const limits = (o: Record<string, unknown>, into: Limits, at: string) => {
    if (has(o, 'windowBudgetPct')) into.windowBudgetPct = clamp(number(o.windowBudgetPct, `${at}windowBudgetPct`), 1, 100);
    if (has(o, 'weeklyCapPct')) into.weeklyCapPct = clamp(Math.round(number(o.weeklyCapPct, `${at}weeklyCapPct`)), 1, 100);
    if (has(o, 'weeklyRamp')) into.weeklyRamp = boolField(o.weeklyRamp, into.weeklyRamp);
    if (has(o, 'weeklyDays')) {
      const days = o.weeklyDays;
      if (!Array.isArray(days) || days.length !== 7) throw new BadRequest(`${at}weeklyDays must be 7 numbers, Monday to Sunday`);
      into.weeklyDays = days.map((d) => {
        const n = number(d, `${at}weeklyDays`);
        if (n < 0) throw new BadRequest(`${at}weeklyDays must not be negative`);
        return n;
      });
    }
    // The days are whole percentages of the week adding up to the cap, in the proportions given: a new cap takes them with it.
    into.weeklyDays = planDays(into.weeklyDays, into.weeklyCapPct);
  };

  limits(b, next, '');
  if (has(b, 'codexLimits')) {
    const c = b.codexLimits;
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new BadRequest('codexLimits must be an object');
    limits(c as Record<string, unknown>, next.codexLimits, 'codexLimits.');
  }
  if (has(b, 'antigravityLimits')) {
    const a = b.antigravityLimits;
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new BadRequest('antigravityLimits must be an object');
    limits(a as Record<string, unknown>, next.antigravityLimits, 'antigravityLimits.');
  }
  if (has(b, 'apiWindowUsd')) next.apiWindowUsd = clamp(number(b.apiWindowUsd, 'apiWindowUsd'), 0.1, 100_000);
  if (has(b, 'apiWeekUsd')) next.apiWeekUsd = clamp(number(b.apiWeekUsd, 'apiWeekUsd'), 0.1, 100_000);
  if (has(b, 'codexApiWindowUsd')) next.codexApiWindowUsd = clamp(number(b.codexApiWindowUsd, 'codexApiWindowUsd'), 0.1, 100_000);
  if (has(b, 'codexApiWeekUsd')) next.codexApiWeekUsd = clamp(number(b.codexApiWeekUsd, 'codexApiWeekUsd'), 0.1, 100_000);
  if (has(b, 'antigravityApiWindowUsd')) next.antigravityApiWindowUsd = clamp(number(b.antigravityApiWindowUsd, 'antigravityApiWindowUsd'), 0.1, 100_000);
  if (has(b, 'antigravityApiWeekUsd')) next.antigravityApiWeekUsd = clamp(number(b.antigravityApiWeekUsd, 'antigravityApiWeekUsd'), 0.1, 100_000);
  if (has(b, 'probeIntervalMin')) next.probeIntervalMin = clamp(Math.round(number(b.probeIntervalMin, 'probeIntervalMin')), 1, 120);
  if (has(b, 'retentionDays')) {
    const days = number(b.retentionDays, 'retentionDays');
    if (!RETENTION_DAYS.includes(days)) throw new BadRequest(`retentionDays must be one of ${RETENTION_DAYS.join(', ')}`);
    next.retentionDays = days;
  }
  if (has(b, 'lookahead')) next.lookahead = clamp(Math.round(number(b.lookahead, 'lookahead')), 0, 3);
  for (const k of ['perProviderLimits', 'resumeOnWeeklyReset', 'perProviderWindowStart', 'windowStartHold', 'startOnBoot', 'pacing', 'calibrate', 'escalate', 'selfCheck', 'simpleMode', 'betaUpdates', 'widgetOled'] as const) if (has(b, k)) next[k] = boolField(b[k], prev[k]);

  // A window schedule's goals: "at 08:00 have 180 minutes left", on the days listed (a date of its own lists none).
  const goal = (v: unknown, key: string, ofDate: boolean): WindowGoal => {
    const g = v as Record<string, unknown> | null;
    if (!g || typeof g !== 'object' || Array.isArray(g)) throw new BadRequest(`${key} must be an object`);
    if (typeof g.at !== 'string' || !HH_MM.test(g.at)) throw new BadRequest(`${key}.at must be a time like 08:00`);
    const left = number(g.leftMin, `${key}.leftMin`);
    if (!Number.isInteger(left) || left < 15 || left > WINDOW_MIN) throw new BadRequest(`${key}.leftMin must be a whole number of minutes from 15 to ${WINDOW_MIN}`);
    const days = g.days ?? [];
    if (!Array.isArray(days) || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) throw new BadRequest(`${key}.days must list days from 0 (Monday) to 6 (Sunday)`);
    if (!ofDate && !days.length) throw new BadRequest(`${key} needs at least one day`);
    return {
      id: typeof g.id === 'string' && /^[\w-]{1,40}$/.test(g.id) ? g.id : Math.random().toString(36).slice(2, 10),
      at: g.at,
      leftMin: left,
      days: [...new Set(days as number[])].sort((x, y) => x - y),
      label: typeof g.label === 'string' ? g.label.trim().slice(0, 40) : '',
    };
  };
  const goals = (v: unknown, key: string, ofDate: boolean): WindowGoal[] => {
    if (!Array.isArray(v) || v.length > MAX_GOALS) throw new BadRequest(`${key} must list up to ${MAX_GOALS} goals`);
    const out = v.map((g, i) => goal(g, `${key}[${i}]`, ofDate));
    const ids = new Set<string>();
    for (const g of out) {
      while (ids.has(g.id)) g.id = Math.random().toString(36).slice(2, 10);
      ids.add(g.id);
    }
    return out;
  };
  const schedule = (v: unknown, key: string, into: WindowSchedule): WindowSchedule => {
    const o = v as Record<string, unknown> | null;
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new BadRequest(`${key} must be an object`);
    const out = structuredClone(into);
    if (has(o, 'mode')) out.mode = oneOf(o.mode, `${key}.mode`, WINDOW_START_MODES);
    if (has(o, 'goals')) out.goals = goals(o.goals, `${key}.goals`, false);
    if (has(o, 'days')) {
      if (!Array.isArray(o.days) || o.days.length > MAX_DAYS) throw new BadRequest(`${key}.days must list up to ${MAX_DAYS} dates`);
      const today = dateKey(Date.now());
      const seen = new Set<string>();
      out.days = [];
      for (const [i, raw] of o.days.entries()) {
        const d = raw as Record<string, unknown> | null;
        const date = typeof d?.date === 'string' ? d.date : '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(`${date}T12:00:00`).getTime())) throw new BadRequest(`${key}.days[${i}].date must be a date like 2026-12-24`);
        if (seen.has(date) || date < today) continue;
        seen.add(date);
        out.days.push({ date, goals: d!.goals === null ? null : goals(d!.goals, `${key}.days[${i}].goals`, true) });
      }
      out.days.sort((x, y) => (x.date < y.date ? -1 : 1));
    }
    return out;
  };
  for (const k of ['windowStart', 'codexWindowStart', 'antigravityWindowStart'] as const) if (has(b, k)) next[k] = schedule(b[k], k, prev[k]);
  // An older page's one switch: on starts the next window right after a reset, off leaves it to your first message.
  if (has(b, 'startNextWindow') && !has(b, 'windowStart')) next.windowStart.mode = boolField(b.startNextWindow, prev.windowStart.mode !== 'off') ? 'reset' : 'off';

  if (has(b, 'providers')) {
    if (!Array.isArray(b.providers) || !b.providers.length || !b.providers.every(isProvider)) throw new BadRequest(`providers must list at least one of ${PROVIDERS.join(', ')}`);
    next.providers = [...new Set(b.providers as Provider[])];
  }
  if (has(b, 'defaultProvider')) next.defaultProvider = oneOf(b.defaultProvider, 'defaultProvider', PROVIDERS);
  // The default is always one you added: taking it away hands the default to the first one left.
  if (!next.providers.includes(next.defaultProvider)) {
    if (has(b, 'defaultProvider') && has(b, 'providers')) throw new BadRequest('defaultProvider must be one of providers');
    next.defaultProvider = next.providers[0];
  }
  if (has(b, 'billing')) next.billing = oneOf(b.billing, 'billing', ['subscription', 'api']);
  if (has(b, 'codexBilling')) next.codexBilling = oneOf(b.codexBilling, 'codexBilling', ['subscription', 'api']);
  if (has(b, 'antigravityBilling')) next.antigravityBilling = oneOf(b.antigravityBilling, 'antigravityBilling', ['subscription', 'api']);
  if (has(b, 'economyNote')) next.economyNote = string(b.economyNote, 'economyNote', 2000);
  if (has(b, 'appWindow')) next.appWindow = oneOf(b.appWindow, 'appWindow', ['own', 'browser']);

  if (has(b, 'activeHours')) {
    const h = b.activeHours as Record<string, unknown> | null;
    if (!h || typeof h !== 'object' || Array.isArray(h)) throw new BadRequest('activeHours must be an object');
    if (has(h, 'enabled')) next.activeHours.enabled = boolField(h.enabled, prev.activeHours.enabled);
    for (const k of ['start', 'end'] as const) {
      if (!has(h, k)) continue;
      if (typeof h[k] !== 'string' || !HH_MM.test(h[k] as string)) throw new BadRequest(`activeHours.${k} must be a time like 23:00`);
      next.activeHours[k] = h[k] as string;
    }
  }
  if (has(b, 'notifications')) {
    const n = b.notifications as Record<string, unknown> | null;
    if (!n || typeof n !== 'object' || Array.isArray(n)) throw new BadRequest('notifications must be an object');
    for (const k of Object.keys(prev.notifications) as (keyof Settings['notifications'])[]) if (has(n, k)) next.notifications[k] = boolField(n[k], prev.notifications[k]);
  }
  if (has(b, 'usageAlerts')) {
    const u = b.usageAlerts as Record<string, unknown> | null;
    if (!u || typeof u !== 'object' || Array.isArray(u)) throw new BadRequest('usageAlerts must be an object');
    const a = { ...prev.usageAlerts };
    for (const k of ['windowReset', 'weekReset', 'windowStarted', 'scheduleSlipped'] as const) if (has(u, k)) a[k] = boolField(u[k], a[k]);
    if (has(u, 'windowSoonMin')) a.windowSoonMin = clamp(Math.round(number(u.windowSoonMin, 'usageAlerts.windowSoonMin')), 0, 240);
    if (has(u, 'weekSoonHours')) a.weekSoonHours = clamp(Math.round(number(u.weekSoonHours, 'usageAlerts.weekSoonHours')), 0, 72);
    for (const k of ['windowMinPct', 'windowMaxPct', 'weekMinPct', 'weekMaxPct'] as const) if (has(u, k)) a[k] = clamp(Math.round(number(u[k], `usageAlerts.${k}`)), 0, 100);
    if (a.windowMinPct > a.windowMaxPct) throw new BadRequest('usageAlerts: the 5-hour window\'s minimum must not be above its maximum');
    if (a.weekMinPct > a.weekMaxPct) throw new BadRequest('usageAlerts: the week\'s minimum must not be above its maximum');
    for (const k of ['windowAt', 'weekAt'] as const) {
      if (!has(u, k)) continue;
      const list = u[k];
      if (!Array.isArray(list) || list.length > 5) throw new BadRequest(`usageAlerts.${k} must list up to 5 percentages`);
      a[k] = [...new Set(list.map((v) => clamp(Math.round(number(v, `usageAlerts.${k}`)), 1, 100)))].sort((x, y) => x - y);
    }
    next.usageAlerts = a;
  }
  if (has(b, 'ladder')) next.ladder = ladder(b.ladder, 'ladder', EFFORTS);
  if (has(b, 'codexLadder')) next.codexLadder = ladder(b.codexLadder, 'codexLadder', CODEX_EFFORTS);
  if (has(b, 'antigravityLadder')) next.antigravityLadder = ladder(b.antigravityLadder, 'antigravityLadder', EFFORTS);
  // Autopilot's range: either end may be open (null).
  for (const [k, efforts] of [['range', EFFORTS], ['codexRange', CODEX_EFFORTS], ['antigravityRange', EFFORTS]] as const) {
    if (!has(b, k)) continue;
    const o = b[k] as Record<string, unknown> | null;
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new BadRequest(`${k} must be an object with min and max`);
    for (const end of ['min', 'max'] as const) {
      if (!has(o, end)) continue;
      if (o[end] === null) next[k] = { ...next[k], [end]: null };
      else {
        const r = rung(o[end], efforts);
        if (!r) throw new BadRequest(`${k}.${end} needs a model and an effort (${efforts.join(', ')}), or null`);
        next[k] = { ...next[k], [end]: r };
      }
    }
  }
  for (const [k, efforts] of [['ideas', EFFORTS], ['codexIdeas', CODEX_EFFORTS], ['antigravityIdeas', EFFORTS]] as const) {
    if (!has(b, k)) continue;
    const r = rung({ ...prev[k], ...(b[k] as object) }, efforts);
    if (!r) throw new BadRequest(`${k} needs a model and an effort (${efforts.join(', ')})`);
    next[k] = r;
  }
  return next;
}

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const USAGE_KEEP_DAYS = 90;
/** What toSummary reads, so a run list never loads each run's log. */
const SUMMARY_COLUMNS = 'id, kind, project_id, task_id, provider, model, effort, preset, prompt, status, started_at, ended_at, result_text, cost_units, estimate, actual_window, actual_week, error, session_id';

/** The port the browser used: what a proxy says it forwarded, else the Host header, else the scheme's default. */
function publicPort(c: Context): number {
  const forwarded = Number(c.req.header('x-forwarded-port')?.split(',')[0]);
  if (Number.isInteger(forwarded) && forwarded > 0) return forwarded;
  const inHost = /:(\d+)$/.exec(c.req.header('host') ?? '');
  if (inHost) return Number(inHost[1]);
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0].trim() ?? new URL(c.req.url).protocol.replace(':', '');
  return proto === 'https' ? 443 : 80;
}

/** What a project without a board shows (one whose board file was deleted, or never set). */
const NO_BOARD = 'No board';

/** Where boards created in the app are kept. */
const boardsDir = () => join(dataDir(), 'boards');

/** The longest board the editor or a dropped file may write. */
const MAX_BOARD_CHARS = 2_000_000;
const MAX_CARD_TITLE = 500;
/** The most a prompt you write for a card may hold. */
const MAX_RUN_PROMPT = 20_000;

/** A project name as a file name: nothing a file system or a path would take for something else. */
function safeFileName(name: string): string {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100).replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) || !clean ? (clean ? `${clean} Board` : 'Project Board') : clean;
}

/** The export file: small tables whole, big ones a page at a time. Rows keep the database's column names. */
function* exportChunks(db: Db, head: Record<string, unknown>, runColumns: string[]): Generator<Uint8Array> {
  const bytes = (s: string) => Buffer.from(s);
  yield bytes(`{${Object.entries(head).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',')}`);
  const tables: [string, string][] = [['runs', runColumns.join(', ')], ['tasks', '*'], ['board_events', '*'], ['usage_snapshots', '*'], ['project_reviews', '*'], ['review_work', '*']];
  for (const [table, columns] of tables) {
    yield bytes(`,\n${JSON.stringify(table)}:[`);
    const page = db.sql.prepare(`SELECT ${columns} FROM ${table} WHERE id > ? ORDER BY id LIMIT 200`);
    let last = 0;
    let first = true;
    for (;;) {
      const rows = page.all(last) as { id: number }[];
      if (!rows.length) break;
      let chunk = '';
      for (const r of rows) {
        chunk += `${first ? '' : ','}\n${JSON.stringify(r)}`;
        first = false;
      }
      yield bytes(chunk);
      last = rows[rows.length - 1].id;
    }
    yield bytes('\n]');
  }
  yield bytes('}\n');
}

function pick(input: Partial<ProjectConfig>): Partial<ProjectConfig> {
  const keys = Object.keys(DEFAULT_PROJECT).concat(['model', 'effort']);
  return Object.fromEntries(Object.entries(input).filter(([k]) => keys.includes(k))) as Partial<ProjectConfig>;
}

function toEvent(r: Record<string, any>): BoardEvent {
  let projectName: string | undefined;
  try {
    projectName = r.pconfig ? JSON.parse(r.pconfig).name : undefined;
  } catch {
    projectName = undefined;
  }
  return {
    id: r.id,
    ts: r.ts,
    projectId: r.project_id,
    projectName,
    cardId: r.card_id,
    title: r.title,
    fromLane: r.from_lane,
    toLane: r.to_lane,
    actor: r.actor,
    note: r.note,
    usagePct: r.usage_pct,
    model: r.model ?? null,
    effort: r.effort ?? null,
    split: parseSplit(r.split),
  };
}

function parseSplit(raw: string | null): ModelShare[] | null {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function clamp(n: number, lo: number, hi: number) {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}

function num(v: unknown): number | null {
  return v === null || v === undefined || v === '' ? null : Number(v);
}

function relativeToCwd(p: string) {
  const rel = p.startsWith(process.cwd()) ? p.slice(process.cwd().length + 1) : p;
  return rel || '.';
}

/** Why a prompt can't run on `provider`, or null: it must be one Clauto knows, and one you added. */
function providerProblem(provider: unknown, s: Settings): string | null {
  if (provider === undefined) return null;
  if (!isProvider(provider)) return `Choose one of ${PROVIDERS.map((p) => PROVIDER_SHORT[p]).join(', ')}`;
  return added(s, provider) ? null : notAdded(provider);
}
