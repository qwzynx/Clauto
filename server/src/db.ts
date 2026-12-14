import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PROVIDERS, WINDOW_START_MODES, type Project, type ProjectConfig, type Provider, type Settings, type WindowSchedule } from '../../shared/types.ts';
import { dateKey } from '../../shared/windowPlan.ts';
import { evenWeek, planDays } from '../../shared/limits.ts';
import { antigravityLadderOf, codexLadderOf } from './providers.ts';

/** ~/.local/share/clauto on Linux, ~/Library/Application Support/Clauto on macOS, %LOCALAPPDATA%\Clauto on Windows. */
export function defaultDataDir(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library/Application Support/Clauto');
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData/Local'), 'Clauto');
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'clauto');
}

/** Holds prompts, logs and the PIN hash, so only the owner gets in (Windows ignores the mode). */
export function dataDir(): string {
  const dir = process.env.CLAUTO_DATA_DIR ?? defaultDataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const MIGRATIONS: string[] = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE projects (
     id INTEGER PRIMARY KEY, priority INTEGER NOT NULL, config TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE TABLE runs (
     id INTEGER PRIMARY KEY, kind TEXT NOT NULL, project_id INTEGER, task_id INTEGER,
     provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, preset TEXT NOT NULL,
     prompt TEXT NOT NULL, appended TEXT NOT NULL DEFAULT '', features TEXT,
     status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
     session_id TEXT, result_text TEXT, structured TEXT, tokens TEXT, cost_units REAL,
     estimate TEXT, actual_window REAL, actual_week REAL, denials TEXT, error TEXT, log TEXT NOT NULL DEFAULT '');
   CREATE INDEX runs_started ON runs(started_at);
   CREATE TABLE tasks (
     id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, card_id TEXT NOT NULL, title TEXT NOT NULL,
     round INTEGER NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
     branch TEXT, base TEXT, session_id TEXT, provider TEXT, model TEXT, effort TEXT,
     summary TEXT, blocked_reason TEXT, tests_passed INTEGER, usage_pct REAL NOT NULL DEFAULT 0, estimate TEXT,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
     UNIQUE(project_id, card_id, round));
   CREATE TABLE board_events (
     id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, project_id INTEGER NOT NULL, card_id TEXT, title TEXT NOT NULL,
     from_lane TEXT, to_lane TEXT NOT NULL, actor TEXT NOT NULL, note TEXT, usage_pct REAL);
   CREATE INDEX board_events_ts ON board_events(ts);
   CREATE TABLE usage_snapshots (
     id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, provider TEXT NOT NULL,
     window_pct REAL, window_resets INTEGER, week_pct REAL, week_resets INTEGER, source TEXT NOT NULL);
   CREATE INDEX usage_snapshots_ts ON usage_snapshots(provider, ts);`,
  // How the AI proposed to split its changes into commits (JSON).
  `ALTER TABLE tasks ADD COLUMN commit_plan TEXT;`,
  // Antigravity support was removed: drop its usage data and hand unfinished tasks to Claude
  // without a session, so they are requeued or finished instead of resuming a foreign conversation.
  `DELETE FROM usage_snapshots WHERE provider = 'antigravity';
   DELETE FROM meta WHERE key IN ('usage:antigravity', 'limitHitUnknown:antigravity', 'agyManagedRules');
   UPDATE tasks SET provider = 'claude', model = NULL, effort = NULL, session_id = NULL
     WHERE provider = 'antigravity' AND state IN ('picked', 'running', 'verifying', 'committing');`,
  // Claude is the only backend, so nothing is keyed by provider any more.
  `DROP INDEX usage_snapshots_ts;
   ALTER TABLE usage_snapshots DROP COLUMN provider;
   CREATE INDEX usage_snapshots_ts ON usage_snapshots(ts);
   ALTER TABLE runs DROP COLUMN provider;
   ALTER TABLE tasks DROP COLUMN provider;
   UPDATE meta SET key = 'usage' WHERE key = 'usage:claude';
   UPDATE meta SET key = 'limitHitUnknown' WHERE key = 'limitHitUnknown:claude';
   DELETE FROM meta WHERE key LIKE 'usage:%' OR key LIKE 'limitHitUnknown:%';
   UPDATE meta SET value = json_set(value, '$.ladder', json(json_extract(value, '$.ladders.claude')))
     WHERE key = 'settings' AND json_type(value, '$.ladders.claude') = 'array';
   UPDATE meta SET value = json_remove(value, '$.ladders', '$.defaultProvider') WHERE key = 'settings';
   UPDATE projects SET config = json_remove(config, '$.provider');`,
  // What a run spent on each model (JSON { model id: USD }), so estimates know which model an alias ran as.
  `ALTER TABLE runs ADD COLUMN models TEXT;`,
  // Autopilot moves record the model and effort the task ran with, and each model's share of its spend (JSON).
  `ALTER TABLE board_events ADD COLUMN model TEXT;
   ALTER TABLE board_events ADD COLUMN effort TEXT;
   ALTER TABLE board_events ADD COLUMN split TEXT;`,
  `ALTER TABLE runs ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude';
   ALTER TABLE tasks ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude';
   ALTER TABLE tasks ADD COLUMN workflow TEXT NOT NULL DEFAULT 'claude';
   ALTER TABLE tasks ADD COLUMN review_session_id TEXT;
   ALTER TABLE tasks ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE usage_snapshots ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude';
   CREATE INDEX runs_provider ON runs(provider, started_at);
   CREATE INDEX usage_provider ON usage_snapshots(provider, ts);`,
  // Why autopilot picked what it did, and how the task ended: the card's size, where the pick came from (tag, pin, auto, dial),
  // a sentence about it, the effort setting, the most it may escalate to, and an outcome mark that outcome learning settles once.
  // Retries are counted apart by kind (a run error is not a test failure); attempts stays as the total.
  `ALTER TABLE tasks ADD COLUMN size REAL;
   ALTER TABLE tasks ADD COLUMN pick_src TEXT;
   ALTER TABLE tasks ADD COLUMN why TEXT;
   ALTER TABLE tasks ADD COLUMN stop TEXT;
   ALTER TABLE tasks ADD COLUMN cap REAL;
   ALTER TABLE tasks ADD COLUMN outcome TEXT;
   ALTER TABLE tasks ADD COLUMN run_errors INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tasks ADD COLUMN test_fails INTEGER NOT NULL DEFAULT 0;
   UPDATE tasks SET test_fails = CASE WHEN tests_passed IS NOT NULL THEN attempts ELSE 0 END,
                    run_errors = CASE WHEN tests_passed IS NULL THEN attempts ELSE 0 END;
   CREATE INDEX runs_task ON runs(task_id);
   CREATE INDEX board_events_card ON board_events(project_id, card_id, id);`,
  // Review snapshots survive task cleanup and branch deletion. Work waits here until a successful push.
  `CREATE TABLE review_work (
     id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, head TEXT NOT NULL, items TEXT NOT NULL, commits TEXT NOT NULL,
     UNIQUE(project_id, head));
   CREATE TABLE project_reviews (
     id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, pushed_at INTEGER NOT NULL,
     base TEXT NOT NULL, remote TEXT NOT NULL, head TEXT NOT NULL, items TEXT NOT NULL, commits TEXT NOT NULL);
   CREATE INDEX project_reviews_project ON project_reviews(project_id, id);`,
  // Recovery limits and the next instruction survive pauses, quota waits and restarts.
  `ALTER TABLE tasks ADD COLUMN completion_retries INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tasks ADD COLUMN review_retries INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tasks ADD COLUMN pending_prompt TEXT;`,
  // A card may continue the chat of the card before it (chat_parent), which is only worth it while that chat is
  // small (ctx_tokens); and a note sent to a running task waits here until its next run takes it (steer).
  `ALTER TABLE tasks ADD COLUMN chat_parent INTEGER;
   ALTER TABLE tasks ADD COLUMN ctx_tokens INTEGER;
   ALTER TABLE tasks ADD COLUMN steer TEXT;
   CREATE INDEX runs_status ON runs(status, project_id);
   CREATE INDEX tasks_project_state ON tasks(project_id, state);`,
  // The prompt you wrote for a card you ran yourself (simple mode): what its checks and reviews hold the work to.
  `ALTER TABLE tasks ADD COLUMN own_prompt TEXT;`,
];

/**
 * Usage alert settings with their defaults. Before the min/max ranges, a reminder had only its own "at most this much
 * used" (windowSoonUnderPct, weekSoonUnderPct): it becomes the range's maximum.
 */
function usageAlertsOf(stored: Partial<Settings['usageAlerts']> & { windowSoonUnderPct?: number; weekSoonUnderPct?: number } = {}): Settings['usageAlerts'] {
  const { windowSoonUnderPct, weekSoonUnderPct, ...rest } = stored;
  return {
    ...DEFAULT_SETTINGS.usageAlerts,
    ...(typeof windowSoonUnderPct === 'number' ? { windowMaxPct: windowSoonUnderPct } : {}),
    ...(typeof weekSoonUnderPct === 'number' ? { weekMaxPct: weekSoonUnderPct } : {}),
    ...rest,
  };
}

/**
 * A provider's window schedule with its defaults. Before schedules there was one switch, startNextWindow: on is
 * starting the next window right after a reset, off is leaving it to your first message. Dates already past are dropped.
 */
function scheduleOf(stored: Partial<WindowSchedule> | undefined, startNextWindow?: boolean): WindowSchedule {
  const mode = stored?.mode && WINDOW_START_MODES.includes(stored.mode) ? stored.mode : startNextWindow === false ? 'off' : 'reset';
  const today = dateKey(Date.now());
  return {
    mode,
    goals: Array.isArray(stored?.goals) ? stored.goals : [],
    days: Array.isArray(stored?.days) ? stored.days.filter((d) => typeof d?.date === 'string' && d.date >= today) : [],
  };
}

export const DEFAULT_SETTINGS: Settings = {
  providers: ['claude'],
  defaultProvider: 'claude',
  billing: 'subscription',
  apiWindowUsd: 5,
  apiWeekUsd: 40,
  codexBilling: 'subscription',
  codexApiWindowUsd: 5,
  codexApiWeekUsd: 40,
  antigravityBilling: 'subscription',
  antigravityApiWindowUsd: 5,
  antigravityApiWeekUsd: 40,
  windowBudgetPct: 60,
  weeklyCapPct: 80,
  weeklyRamp: false,
  weeklyDays: evenWeek(80),
  perProviderLimits: false,
  codexLimits: { windowBudgetPct: 60, weeklyCapPct: 80, weeklyRamp: false, weeklyDays: evenWeek(80) },
  antigravityLimits: { windowBudgetPct: 60, weeklyCapPct: 80, weeklyRamp: false, weeklyDays: evenWeek(80) },
  resumeOnWeeklyReset: false,
  windowStart: { mode: 'reset', goals: [], days: [] },
  perProviderWindowStart: false,
  codexWindowStart: { mode: 'reset', goals: [], days: [] },
  antigravityWindowStart: { mode: 'reset', goals: [], days: [] },
  windowStartHold: true,
  activeHours: { enabled: false, start: '23:00', end: '07:00' },
  notifications: { desktop: true, blocked: true, testing: true, done: false, limits: true, errors: true, info: false, usage: false },
  usageAlerts: { windowReset: true, weekReset: true, windowSoonMin: 15, weekSoonHours: 0, windowMinPct: 0, windowMaxPct: 100, weekMinPct: 0, weekMaxPct: 100, windowAt: [90], weekAt: [80], windowStarted: false, scheduleSlipped: true },
  ladder: [
    { model: 'haiku', effort: 'low' },
    { model: 'haiku', effort: 'medium' },
    { model: 'sonnet', effort: 'low' },
    { model: 'sonnet', effort: 'medium' },
    { model: 'sonnet', effort: 'high' },
    { model: 'opus', effort: 'medium' },
    { model: 'opus', effort: 'high' },
    { model: 'opus', effort: 'xhigh' },
    { model: 'opus', effort: 'max' },
  ],
  codexLadder: codexLadderOf(),
  antigravityLadder: antigravityLadderOf(),
  range: { min: null, max: null },
  codexRange: { min: null, max: null },
  antigravityRange: { min: null, max: null },
  ideas: { model: 'sonnet', effort: 'medium' },
  codexIdeas: { model: 'default', effort: 'medium' },
  antigravityIdeas: { model: 'default', effort: 'medium' },
  economyNote:
    'Work economically: read only the files you need, avoid re-reading files, skip optional exploration, and keep your final reply short.',
  probeIntervalMin: 12,
  startOnBoot: false,
  // Off until the user chooses: an upgrade must never delete existing history.
  retentionDays: 0,
  lookahead: 2,
  pacing: true,
  calibrate: true,
  escalate: true,
  selfCheck: true,
  desktopWidget: false,
  widgetOled: false,
  appWindow: 'own',
  simpleMode: false,
  betaUpdates: false,
};

function pickLimits(s: Partial<Settings>): Partial<Settings['codexLimits']> {
  return Object.fromEntries(Object.entries(s).filter(([k]) => ['windowBudgetPct', 'weeklyCapPct', 'weeklyRamp', 'weeklyDays'].includes(k)));
}

export const DEFAULT_PROJECT: ProjectConfig = {
  provider: 'claude',
  leadProvider: 'claude',
  name: '',
  dir: '',
  kanbanPath: '',
  testCommand: '',
  runCommands: [],
  runMode: 'auto',
  runUrl: '',
  dial: 0.5,
  allowedTools: [],
  autoPermissions: true,
  extraInstructions: '',
  baseBranch: 'main',
  pushBranch: '',
  allowPush: false,
  autoDone: false,
  enabled: true,
  chat: 'auto',
  chatMaxCards: 5,
  selfCheck: 'inherit',
  testTimeoutMin: 20,
  testAttempts: 3,
  ideas: true,
  env: {},
  dailyCardLimit: 0,
  iconFile: '',
};

/** A stored project with every setting it was saved without filled in. */
function toProject(r: { id: number; priority: number; config: string }): Project {
  // Projects saved before a project could have several run commands kept one in runCommand.
  const { runCommand, ...cfg } = JSON.parse(r.config) as Partial<ProjectConfig> & { runCommand?: string };
  if (!Array.isArray(cfg.runCommands)) cfg.runCommands = runCommand?.trim() ? [runCommand.trim()] : [];
  return { ...DEFAULT_PROJECT, ...cfg, env: { ...cfg.env }, id: r.id, priority: r.priority };
}

export class Db {
  sql: DatabaseSync;

  constructor(file = join(dataDir(), 'clauto.db')) {
    this.sql = new DatabaseSync(file);
    // The timeout first, so a second process opening the file at the same time waits instead of failing.
    this.sql.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    this.migrate();
    if (process.platform !== 'win32' && file !== ':memory:') {
      // Best effort: the data folder is already owner-only, this covers a folder that existed before.
      for (const f of [file, `${file}-wal`, `${file}-shm`]) {
        try {
          chmodSync(f, 0o600);
        } catch {
          // not there (yet) or not ours
        }
      }
    }
  }

  /** One step per transaction, reading the version inside it so two processes starting together never run a step twice. */
  private migrate() {
    for (let done = false; !done; ) {
      done = this.tx(() => {
        this.sql.exec('CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)');
        const row = this.sql.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined;
        const v = row?.v ?? 0;
        if (!row) this.sql.prepare('INSERT INTO schema_version (v) VALUES (0)').run();
        if (v > MIGRATIONS.length) {
          throw new Error(
            `This database was created by a newer version of Clauto (schema ${v}, this one knows ${MIGRATIONS.length}). Update Clauto, or point CLAUTO_DATA_DIR at a different folder.`,
          );
        }
        if (v === MIGRATIONS.length) return true;
        this.sql.exec(MIGRATIONS[v]);
        this.sql.prepare('UPDATE schema_version SET v = ?').run(v + 1);
        return false;
      });
    }
  }

  tx<T>(fn: () => T): T {
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.sql.exec('COMMIT');
      return out;
    } catch (e) {
      this.sql.exec('ROLLBACK');
      throw e;
    }
  }

  // --- meta: small JSON key/value store for state that must survive restarts ---

  getMeta<T>(key: string, fallback: T): T {
    const row = this.sql.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : fallback;
  }

  setMeta(key: string, value: unknown) {
    this.sql
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  // --- settings ---

  getSettings(): Settings {
    // Before Codex had a ladder, one model ran at each of its efforts; before window schedules, one switch started the next window.
    const { codexModel, startNextWindow, ...stored } = this.getMeta<Partial<Settings> & { codexModel?: string; startNextWindow?: boolean }>('settings', {});
    const out: Settings = {
      ...DEFAULT_SETTINGS,
      ...stored,
      activeHours: { ...DEFAULT_SETTINGS.activeHours, ...stored.activeHours },
      notifications: { ...DEFAULT_SETTINGS.notifications, ...stored.notifications },
      usageAlerts: usageAlertsOf(stored.usageAlerts),
      ladder: stored.ladder?.length ? stored.ladder : DEFAULT_SETTINGS.ladder,
      codexLadder: stored.codexLadder?.length ? stored.codexLadder : codexLadderOf(codexModel),
      antigravityLadder: stored.antigravityLadder?.length ? stored.antigravityLadder : antigravityLadderOf(),
      range: { ...DEFAULT_SETTINGS.range, ...stored.range },
      codexRange: { ...DEFAULT_SETTINGS.codexRange, ...stored.codexRange },
      antigravityRange: { ...DEFAULT_SETTINGS.antigravityRange, ...stored.antigravityRange },
      ideas: { ...DEFAULT_SETTINGS.ideas, ...stored.ideas },
      codexIdeas: { ...DEFAULT_SETTINGS.codexIdeas, ...(codexModel ? { model: codexModel } : {}), ...stored.codexIdeas },
      antigravityIdeas: { ...DEFAULT_SETTINGS.antigravityIdeas, ...stored.antigravityIdeas },
      // Until each provider is limited on its own, its limits start as copies of the shared ones.
      codexLimits: { ...DEFAULT_SETTINGS.codexLimits, ...(stored.perProviderLimits ? {} : pickLimits(stored)), ...stored.codexLimits },
      antigravityLimits: { ...DEFAULT_SETTINGS.antigravityLimits, ...(stored.perProviderLimits ? {} : pickLimits(stored)), ...stored.antigravityLimits },
      windowStart: scheduleOf(stored.windowStart, startNextWindow),
      // Until each provider has a schedule of its own, its schedule starts as a copy of the shared one.
      codexWindowStart: scheduleOf(stored.codexWindowStart ?? stored.windowStart, startNextWindow),
      antigravityWindowStart: scheduleOf(stored.antigravityWindowStart ?? stored.windowStart, startNextWindow),
    };
    // The days add up to the weekly cap. Days saved as shares of the cap (adding up to 100) keep their proportions.
    for (const l of [out, out.codexLimits, out.antigravityLimits]) l.weeklyDays = planDays(Array.isArray(l.weeklyDays) ? l.weeklyDays : [], l.weeklyCapPct);
    const providers = Array.isArray(stored.providers) ? PROVIDERS.filter((p) => stored.providers!.includes(p)) : [];
    out.providers = providers.length ? providers : DEFAULT_SETTINGS.providers;
    if (!out.providers.includes(out.defaultProvider)) out.defaultProvider = out.providers[0];
    return out;
  }

  /**
   * Settings saved before providers were added one by one keep the ones in use: Claude, and Codex/Antigravity if
   * they ever ran, reported usage, hold a key or are a project's provider. A first start adds the first CLI `installed`
   * finds (Claude before Codex before Antigravity), and you add the rest. Runs once; afterwards the saved list is yours.
   */
  settleProviders(installed: (p: Provider) => boolean) {
    const stored = this.getMeta<(Partial<Settings> & Record<string, unknown>) | null>('settings', null);
    if (Array.isArray(stored?.providers)) return;
    let providers: Provider[];
    if (stored) {
      const used = (p: Provider) =>
        p === 'claude' ||
        stored.defaultProvider === p ||
        !!this.sql.prepare('SELECT 1 FROM runs WHERE provider = ? LIMIT 1').get(p) ||
        this.getMeta(`usage:${p}`, null) !== null ||
        this.getMeta(`${p}ApiKey`, null) !== null ||
        this.listProjects().some((pr) => pr.provider === p || pr.provider === 'both');
      providers = PROVIDERS.filter(used);
    } else providers = PROVIDERS.filter(installed).slice(0, 1);
    this.saveSettings({ ...this.getSettings(), providers: providers.length ? providers : DEFAULT_SETTINGS.providers });
  }

  saveSettings(s: Settings) {
    this.setMeta('settings', s);
  }

  // --- projects ---

  listProjects(): Project[] {
    const rows = this.sql.prepare('SELECT id, priority, config FROM projects ORDER BY priority, id').all() as {
      id: number;
      priority: number;
      config: string;
    }[];
    return rows.map(toProject);
  }

  getProject(id: number): Project | undefined {
    const row = this.sql.prepare('SELECT id, priority, config FROM projects WHERE id = ?').get(id) as { id: number; priority: number; config: string } | undefined;
    return row && toProject(row);
  }

  createProject(cfg: ProjectConfig): Project {
    const max = this.sql.prepare('SELECT COALESCE(MAX(priority), -1) AS m FROM projects').get() as { m: number };
    // Removed projects may keep their reports; never give that history to a new project.
    const next = this.sql.prepare(`SELECT COALESCE(MAX(id), 0) + 1 AS id FROM (
      SELECT id FROM projects UNION ALL SELECT project_id FROM project_reviews UNION ALL SELECT project_id FROM review_work
    )`).get() as { id: number };
    const res = this.sql
      .prepare('INSERT INTO projects (id, priority, config, created_at) VALUES (?, ?, ?, ?)')
      .run(next.id, max.m + 1, JSON.stringify(cfg), Date.now());
    return this.getProject(Number(res.lastInsertRowid))!;
  }

  updateProject(id: number, cfg: ProjectConfig) {
    this.sql.prepare('UPDATE projects SET config = ? WHERE id = ?').run(JSON.stringify(cfg), id);
  }

  deleteProject(id: number) {
    this.sql.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  reorderProjects(ids: number[]) {
    this.tx(() => {
      const stmt = this.sql.prepare('UPDATE projects SET priority = ? WHERE id = ?');
      ids.forEach((id, i) => stmt.run(i, id));
    });
  }
}
