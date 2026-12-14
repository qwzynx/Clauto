// Types shared by the server and the web UI.

export type PresetId = 'low' | 'balanced' | 'max';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Codex's reasoning efforts; its CLI takes no "max". */
export const CODEX_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh'];

/**
 * Every provider Clauto knows how to run. Knowing one doesn't mean using it: only the ones added in
 * Settings (Settings.providers) are checked, shown or run. A new provider is an entry here and an
 * adapter on the server (see server/src/providers.ts and docs/providers.md).
 */
import type { CockpitLayout } from './cockpit.ts';

export type Provider = 'claude' | 'codex' | 'antigravity';
export interface ProviderInfo {
  /** With the account in brackets, e.g. "Codex (ChatGPT)". */
  name: string;
  /** The name alone, for tight places. */
  short: string;
  /** A letter or two, for the tightest (the phone's status pill). */
  abbr: string;
  /** What it does, where it is added. */
  blurb: string;
  /** The reasoning efforts its CLI takes, lowest first. */
  efforts: Effort[];
  /** What its short usage window is called. */
  windowName: string;
}
export const PROVIDER_INFO: Record<Provider, ProviderInfo> = {
  claude: { name: 'Claude', short: 'Claude', abbr: 'C', blurb: 'Claude Code, on your Claude plan or an Anthropic API key.', efforts: EFFORTS, windowName: '5-hour window' },
  codex: { name: 'Codex (ChatGPT)', short: 'Codex', abbr: 'CX', blurb: 'The Codex CLI, on your ChatGPT plan or an OpenAI API key.', efforts: CODEX_EFFORTS, windowName: 'Usage window' },
  antigravity: { name: 'Antigravity (Google)', short: 'Antigravity', abbr: 'AG', blurb: 'The Antigravity CLI (agy), on your Google plan or a Gemini API key.', efforts: EFFORTS, windowName: '5-hour window' },
};
export const PROVIDERS = Object.keys(PROVIDER_INFO) as Provider[];
export const PROVIDER_NAMES = Object.fromEntries(PROVIDERS.map((p) => [p, PROVIDER_INFO[p].name])) as Record<Provider, string>;
export const PROVIDER_SHORT = Object.fromEntries(PROVIDERS.map((p) => [p, PROVIDER_INFO[p].short])) as Record<Provider, string>;
export const providerEfforts = (p: Provider): Effort[] => PROVIDER_INFO[p].efforts;
/** How a project's cards run: on one provider, on whichever has more room for each card ('auto'), or implemented by one and reviewed by the other ('both'). */
export type ProviderMode = Provider | 'auto' | 'both';

export const LANES = ['Icebox', 'Backlog', 'This week', 'Doing', 'Blocked', 'Testing', 'Done'] as const;
export type LaneName = (typeof LANES)[number];

/** One step on the cost ladder, cheapest first. */
export interface Rung {
  model: string;
  effort: Effort;
}

/** The weakest and strongest model and effort autopilot may pick on its own; null leaves that end open (see modelScale). */
export interface RungRange {
  min: Rung | null;
  max: Rung | null;
}

/** A model a provider offers, to choose from a list: the name it runs by and how it reads. */
export interface ModelOption {
  id: string;
  label: string;
  description?: string;
}
/** GET /api/models/options: a provider's models, and why its list couldn't be read (the list then holds what is known). */
export interface ModelOptions {
  models: ModelOption[];
  error: string | null;
}

export interface ProjectConfig {
  provider: ProviderMode;
  /** In paired autopilot, this provider implements and the other reviews and fixes. */
  leadProvider: Provider;
  name: string;
  dir: string;
  /** A kanban .md file, or a folder containing one. */
  kanbanPath: string;
  testCommand: string;
  /**
   * Start the app, e.g. "npm install && npm run dev", to run a branch or try a finished card. They run side by
   * side (a backend and a frontend, say) in a separate checkout of the branch, so autopilot and your own
   * checkout are left alone.
   */
  runCommands: string[];
  /** Auto detects Tauri/Electron projects; desktop apps open on the server's computer. */
  runMode: 'auto' | 'web' | 'desktop';
  /** Where the app opens once it runs. Empty: the first web address the run commands print. */
  runUrl: string;
  /** Dial position (0..1) used for autopilot runs. */
  dial: number;
  /** Pin a model/effort for autopilot runs instead of using the dial. */
  model?: string;
  effort?: Effort;
  /** Extra permission rules on top of the defaults (Claude syntax, e.g. "Bash(npm run lint)"). */
  allowedTools: string[];
  /**
   * Runs use Claude's auto permission mode: actions outside allowedTools are approved or refused by
   * Claude's safety check instead of always being denied. Pushing stays denied either way.
   */
  autoPermissions: boolean;
  extraInstructions: string;
  baseBranch: string;
  /**
   * The branch finished cards are merged into and pushed, e.g. your own branch when several
   * people run Clauto on the same repo. Empty means the base branch. It is created from its
   * remote copy or the base branch. New cards always start from the base branch.
   */
  pushBranch: string;
  allowPush: boolean;
  autoDone: boolean;
  enabled: boolean;
  /**
   * Whether a card may continue the chat of the card autopilot finished right before it in this project, on that
   * card's branch: 'auto' asks a cheap model whether the two are related, 'always' continues without asking,
   * 'never' gives every card a chat and a branch of its own. A card's #same-chat or #new-chat tag has the last word.
   */
  chat: ChatMode;
  /** The most cards one chat may hold before the next card starts a new one, 2 to 20. */
  chatMaxCards: number;
  /** Whether a finished card's own chat checks its work: as Settings says, or always, or never for this project. */
  selfCheck: 'inherit' | 'on' | 'off';
  /** Minutes the test command may run before it is stopped, 1 to 240. */
  testTimeoutMin: number;
  /** How often the tests may run on one card (the first run and the repairs after it), 1 to 6. */
  testAttempts: number;
  /** Keep autopilot's own ideas in this project's Icebox. */
  ideas: boolean;
  /** Extra environment for everything Clauto runs in the project: the AI, the test command and the run commands. */
  env: Record<string, string>;
  /** The most cards autopilot starts in this project per day; 0 means no limit. */
  dailyCardLimit: number;
  /** An image in the project folder to use as its icon (a path relative to that folder); empty finds one. */
  iconFile: string;
}

export type ChatMode = 'auto' | 'always' | 'never';
export const CHAT_MODES: ChatMode[] = ['auto', 'always', 'never'];

export interface Project extends ProjectConfig {
  id: number;
  priority: number;
}

export type Billing = 'subscription' | 'api';

/** How much of an account autopilot may use. */
export interface Limits {
  /** % of each usage window (Claude's 5 hours) autopilot may use. */
  windowBudgetPct: number;
  /** Autopilot stops completely once weekly usage reaches this %. */
  weeklyCapPct: number;
  /** Plan the weekly cap by day, with the days in weeklyDays (see weekCapToday). */
  weeklyRamp: boolean;
  /** Monday to Sunday: the % of the week each day may use, adding up to weeklyCapPct. What a day leaves carries over to later days. */
  weeklyDays: number[];
}

/**
 * The limits at the top level apply to both accounts, or to Claude alone with perProviderLimits on,
 * when Codex has codexLimits (see limitsFor).
 */
export interface Settings extends Limits {
  /**
   * The providers you added, in the order you added them; never empty. Nothing else is checked, shown or
   * run, so a provider you don't use never reports itself as missing.
   */
  providers: Provider[];
  /** One of `providers`: the provider new prompts use, and the one autopilot prefers on Auto when both accounts have about the same room. */
  defaultProvider: Provider;
  /** 'subscription' runs on the logged-in Claude plan; 'api' bills an Anthropic API key per token. */
  billing: Billing;
  /** With API billing, the spend (USD) that counts as 100% of a 5-hour window and of a week. */
  apiWindowUsd: number;
  apiWeekUsd: number;
  /** 'subscription' runs on the ChatGPT plan that codex is logged in to; 'api' bills an OpenAI API key per token. */
  codexBilling: Billing;
  /** With Codex on API billing, the spend (USD) that counts as 100% of a 5-hour window and of a week. */
  codexApiWindowUsd: number;
  codexApiWeekUsd: number;
  /** 'subscription' runs on the Google account that agy is logged in to; 'api' bills a Gemini API key per token. */
  antigravityBilling: Billing;
  /** With Antigravity on API billing, the spend (USD) that counts as 100% of a 5-hour window and of a week. */
  antigravityApiWindowUsd: number;
  antigravityApiWeekUsd: number;
  /** Limit each provider on its own; off, the top-level limits apply to every account. */
  perProviderLimits: boolean;
  codexLimits: Limits;
  antigravityLimits: Limits;
  /** Clear a reached weekly cap automatically when the weekly window resets. */
  resumeOnWeeklyReset: boolean;
  /**
   * When each provider's 5-hour window starts (see shared/windowPlan.ts): never on its own, right after each reset, or
   * on your schedule. Claude's, and every provider's unless perProviderWindowStart is on.
   */
  windowStart: WindowSchedule;
  /** Give each provider a schedule of its own; off, windowStart applies to every account. */
  perProviderWindowStart: boolean;
  codexWindowStart: WindowSchedule;
  antigravityWindowStart: WindowSchedule;
  /** Autopilot waits rather than start a window that would run past a goal of the schedule. */
  windowStartHold: boolean;
  activeHours: { enabled: boolean; start: string; end: string };
  notifications: {
    desktop: boolean;
    blocked: boolean;
    testing: boolean;
    done: boolean;
    limits: boolean;
    errors: boolean;
    /** Smaller news: a merge or push finished, new Icebox ideas, a provider back, a task resuming. */
    info: boolean;
    /** Usage alerts: a limit resetting, a reset coming up, usage passing a level. What each one does is in `usageAlerts`. */
    usage: boolean;
  };
  usageAlerts: UsageAlerts;
  /** Claude's models and efforts, cheapest first: what the dial and autopilot choose from. */
  ladder: Rung[];
  /** The same for Codex. Its model "default" is the Codex CLI's own default model. */
  codexLadder: Rung[];
  /** The same for Antigravity. Its model "default" is the Antigravity CLI's own default model. */
  antigravityLadder: Rung[];
  /** The part of Claude's ladder autopilot may pick from on its own; a card's tag and a project's pinned model run as written. */
  range: RungRange;
  /** The same for Codex. */
  codexRange: RungRange;
  /** The same for Antigravity. */
  antigravityRange: RungRange;
  /** Model and effort for the runs that fill a project's Icebox with ideas, on each provider. */
  ideas: Rung;
  codexIdeas: Rung;
  antigravityIdeas: Rung;
  /** Appended (never prepended) to prompts sent in the Low region of the dial. */
  economyNote: string;
  probeIntervalMin: number;
  startOnBoot: boolean;
  /**
   * Days to keep the text of finished runs (prompt, log, reply) and the board history. Older ones are
   * blanked or deleted daily; numbers the estimator learns from stay. 0 keeps everything forever.
   * Allowed: 0, 7, 30, 90, 180, 365.
   */
  retentionDays: number;
  /** How many cards behind the top one of This week autopilot may start when the top one doesn't fit what is left of the window budget, 0 to 3 (0: only ever the top card). */
  lookahead: number;
  /** Lean each card's effort a step up or down when the week is on course to leave the cap unused or to pass it. */
  pacing: boolean;
  /** Move the pick for cards of a size up or down the ladder by how recent cards of that size turned out. */
  calibrate: boolean;
  /** When a run errors or the tests fail, retry on the next stronger option (within what Auto would spend) instead of the same one. */
  escalate: boolean;
  /** Review the whole card before accepting it, including after repairs and on Fast. Paired cards use the other provider instead. */
  selfCheck: boolean;
  /** Show the window's rate left as a small always-on-top widget on this computer's desktop (see server/src/widget.ts). */
  desktopWidget: boolean;
  /** The desktop widget spares an OLED screen: black, dimmed while nobody uses it, and gone while nobody is there. */
  widgetOled: boolean;
  /**
   * Where Clauto opens on this computer: 'own' is a window of its own (the desktop runtime the widget uses, once
   * that is installed), 'browser' an app window of Chrome, Edge, Brave or Chromium. Either way there is only one.
   */
  appWindow: 'own' | 'browser';
  /**
   * Simple mode: Clauto without autopilot, for people who prompt the AI themselves. Autopilot stays off and can't be
   * started, its screens are hidden, and a card runs only when you start it yourself (Autopilot.runCard), on a branch
   * of its own that Review & push merges as usual.
   */
  simpleMode: boolean;
  /**
   * The installed desktop app also updates to betas: pre-releases built from main, newer than the latest release
   * (app/updater.js). A Git checkout follows its branch whatever this says.
   */
  betaUpdates: boolean;
}

/** GET /api/window: how Clauto's window opens on this computer (see server/src/appWindow.ts). */
export interface WindowInfo {
  /** 'app': Clauto's desktop app owns the window. 'service': the server runs on its own and opens one on request. */
  kind: 'app' | 'service';
  /** The desktop runtime (Electron) is installed, so the window can be Clauto's own. */
  runtime: boolean;
  /** The runtime is being installed right now. */
  installing: boolean;
  /** A Clauto window on this computer is connected. */
  open: boolean;
  mode: Settings['appWindow'];
}

/**
 * One thing you want of a provider's 5-hour clock: at `at`, have `leftMin` minutes of a window left. 300 is a new
 * window starting then (a reset); less is a window that started before, so "3 h left at 08:00" starts at 06:00.
 */
export interface WindowGoal {
  id: string;
  /** Local time, HH:MM in 15-minute steps. */
  at: string;
  /** 15 … 300, in 15-minute steps. */
  leftMin: number;
  /** The days it applies to, 0 = Monday … 6 = Sunday. */
  days: number[];
  /** Your name for it ("Work", "Home"); may be empty. */
  label: string;
}

/** 'off': windows start at your first message. 'reset': Clauto starts the next one as soon as one resets. 'schedule': Clauto starts them to meet your goals. */
export type WindowStartMode = 'off' | 'reset' | 'schedule';
export const WINDOW_START_MODES: WindowStartMode[] = ['off', 'reset', 'schedule'];

/** One date that isn't like its weekday: other goals, or none at all (null skips the day). */
export interface WindowDay {
  /** Local date, YYYY-MM-DD. */
  date: string;
  goals: WindowGoal[] | null;
}

export interface WindowSchedule {
  mode: WindowStartMode;
  goals: WindowGoal[];
  /** Dates that differ from their weekday. Past ones are dropped. */
  days: WindowDay[];
}

/** Settings → Notifications → Usage alerts, for every provider you added. */
export interface UsageAlerts {
  /** A 5-hour window reset (and, when it was the cause, the limit lifted). */
  windowReset: boolean;
  /** The week reset. */
  weekReset: boolean;
  /** Minutes before a 5-hour window resets to remind you; 0 = off. */
  windowSoonMin: number;
  /** Hours before the week resets to remind you; 0 = off. */
  weekSoonHours: number;
  /**
   * The usage range a 5-hour window's alerts are sent in (0 … 100, min ≤ max): a reset by what the window ended at,
   * a reminder or a level by what is used then. A limit lifting is told above the maximum too.
   */
  windowMinPct: number;
  windowMaxPct: number;
  /** The same for the week. */
  weekMinPct: number;
  weekMaxPct: number;
  /** Tell when a 5-hour window's usage passes each of these percentages (once each per window). */
  windowAt: number[];
  /** The same for the week. */
  weekAt: number[];
  /** Tell when Clauto starts a window on your schedule. */
  windowStarted: boolean;
  /** Tell when a window started at a time that pushes a goal of your schedule back. */
  scheduleSlipped: boolean;
}

export interface WindowState {
  /** 0..100, null when unknown. */
  usedPct: number | null;
  /** Unix ms. */
  resetsAt: number | null;
}

export interface UsageState {
  window: WindowState;
  week: WindowState;
  /** 'server' = reported by the CLI; 'local' = Clauto's own accounting; 'api' = spend against the API budgets; 'none' = no data yet. */
  source: 'server' | 'local' | 'api' | 'none';
  /** With API billing, USD spent in the current window and week. */
  spentUsd: { window: number; week: number } | null;
  calibrated: boolean;
  updatedAt: number | null;
  rateLimitedUntil: number | null;
  weeklyCapHit: boolean;
}

export interface Range {
  lo: number;
  mid: number;
  hi: number;
}

export interface Estimate {
  units: Range;
  window: Range | null;
  week: Range | null;
  basis: 'prior' | 'model';
  samples: number;
  calibrated: boolean;
}

export interface Choice {
  provider?: Provider;
  model: string;
  effort: Effort;
  appendNote: string;
  complexity: number;
  preset: PresetId;
}

export interface EstimateResponse {
  choice: Choice;
  estimate: Estimate;
}

export interface ManualOverride {
  model?: string;
  effort?: Effort;
}

export type RunStatus = 'running' | 'done' | 'error' | 'killed';

export interface RunSummary {
  provider: Provider;
  id: number;
  kind: 'prompt' | 'task' | 'probe' | 'ideas' | 'branch';
  projectId: number | null;
  taskId: number | null;
  model: string;
  effort: string;
  preset: string;
  prompt: string;
  status: RunStatus;
  startedAt: number;
  endedAt: number | null;
  resultText: string | null;
  costUnits: number | null;
  estimate: Estimate | null;
  actualWindow: number | null;
  actualWeek: number | null;
  error: string | null;
  /** The CLI's chat this run was part of; runs that share it continued one another. */
  sessionId: string | null;
}

/** GET /api/runs/:id for a card's run: the card, and every run of the chat it belongs to, oldest first. */
export interface RunTask {
  id: number;
  cardId: string;
  title: string;
  state: string;
  round: number;
  branch: string | null;
  /** The card whose chat this one continued, when it did. */
  chatOf: { taskId: number; title: string } | null;
  chat: { runId: number; taskId: number | null; title: string; startedAt: number; status: RunStatus }[];
}

/** One card of a project's This week as autopilot sees it now (GET /api/queue). */
export interface QueueItem {
  /** Its place in This week, 0 at the top. */
  index: number;
  id: string | null;
  title: string;
  /** Autopilot is working on it. */
  running: boolean;
  /** What it would run on, e.g. "sonnet/medium", on which account and why; null for cards past the first few. */
  provider: Provider | null;
  pick: string | null;
  why: string | null;
  /** What it is expected to use of that account's window, in %. */
  est: { lo: number; hi: number } | null;
  /** Why it can't start right now and when that lifts (null: when you change something). */
  wait: { reason: string; until: number | null } | null;
}

export interface QueueProject {
  projectId: number;
  /** Why autopilot passes the whole project over right now (no board, a repo problem, paused, its daily limit). */
  problem: string | null;
  items: QueueItem[];
  /** Every card in This week, including those past `items`. */
  total: number;
}

export interface QueueView {
  projects: QueueProject[];
  /** The card you asked to run next, until autopilot takes it. */
  next: { projectId: number; cardId: string } | null;
}

export interface BoardEvent {
  id: number;
  ts: number;
  projectId: number;
  projectName?: string;
  cardId: string | null;
  title: string;
  fromLane: string | null;
  toLane: string;
  actor: 'ai' | 'user';
  note: string | null;
  usagePct: number | null;
  /** Autopilot moves: the model and effort the task ran with. */
  model: string | null;
  effort: string | null;
  /** Each model's share of what the task spent so far (subagents and helpers included), largest first. */
  split: ModelShare[] | null;
}

export interface ModelShare {
  /** The full model id, e.g. "claude-sonnet-5-5". */
  model: string;
  pct: number;
}

/** 'pausing': finishing (or stopping) the current task before turning off. 'paused': paused by the user; an unfinished task continues on start. */
export type AutopilotMode = 'off' | 'idle' | 'waiting' | 'working' | 'pausing' | 'paused';

export interface AutopilotStatus {
  enabled: boolean;
  mode: AutopilotMode;
  reason: string;
  nextWakeAt: number | null;
  current: {
    taskId: number;
    projectId: number;
    title: string;
    step: string;
    startedAt: number;
    /** What the task runs on, e.g. "opus/high". */
    pick?: string;
    /** Why that was picked: the card's size, what was learned, the effort setting, pacing. */
    why?: string;
    /** The account it runs on. */
    provider?: Provider;
    /** The card whose chat (and branch) this one continues. */
    chatOf?: string;
    /** Where the card is in its run, which decides what can be done to it right now. */
    phase?: TaskPhase;
    /** A note of yours that waits for the card's next run (shortened). */
    note?: string;
    /** You started this card yourself (Run on its board), rather than autopilot picking it. */
    manual?: true;
  } | null;
  /**
   * Unfinished cards that are not running and not the one in `current`: set aside until their provider has room
   * again, waiting for the checkout, or paused along with autopilot. Each can be skipped, stopped, taken as it is or left a note.
   */
  waiting: WaitingTask[];
  effort: AutopilotEffort;
  provider: AutopilotProvider;
}

/**
 * Where a running card is: 'starting' (its branch, and whether it continues another card's chat), 'ideas' (the
 * Icebox is being topped up before it), 'working' (the AI implements or repairs), 'checking' (the AI goes over
 * its own work), 'reviewing' (the other provider does), 'testing' (the project's tests), 'committing'.
 */
export type TaskPhase = 'starting' | 'ideas' | 'working' | 'checking' | 'reviewing' | 'testing' | 'committing';

export interface WaitingTask {
  taskId: number;
  projectId: number;
  title: string;
  /** What it waits for. */
  why: string;
  /** What it runs on, e.g. "opus/high". */
  pick?: string;
  provider?: Provider;
  /** The check of its work is still to come when it continues. */
  checkOwed: boolean;
  note?: string;
}

/**
 * Which account autopilot runs cards on: each project's own choice ('project'), whichever account has more
 * room left under its limits for each card ('auto'), or only one of them. All but 'project' apply to every
 * project, paired ones included.
 */
export type AutopilotProvider = 'project' | 'auto' | Provider;
export const AUTOPILOT_PROVIDERS: AutopilotProvider[] = ['project', 'auto', ...PROVIDERS];

/**
 * How hard autopilot works, from least to most usage. 'auto' runs each card on what its project's dial
 * picks for it; the others spend less or more than that on the same card, keeping its model where they can.
 */
export type AutopilotEffort = 'fastest' | 'fast' | 'auto' | 'thorough' | 'max';
export const AUTOPILOT_EFFORTS: AutopilotEffort[] = ['fastest', 'fast', 'auto', 'thorough', 'max'];

export interface CardView {
  id: string | null;
  title: string;
  body: string;
  checked: boolean;
  /** On a plain Markdown list: the "## Section" the task is under (or came from, while Clauto has it in Doing, Testing…). */
  section?: string;
}

export interface BoardView {
  path: string;
  /** An Obsidian Kanban board, or a plain Markdown list whose sections all feed This week. */
  format: 'kanban' | 'list';
  lanes: { name: string; cards: CardView[] }[];
  missingLanes: string[];
}

export interface Stats {
  tasksThisWeek: number;
  avgTaskPct: number | null;
  estAccuracy: number | null;
  runsToday: number;
  usageSeries: { t: number; window: number | null; week: number | null }[];
  codexUsageSeries: { t: number; window: number | null; week: number | null }[];
  antigravityUsageSeries: { t: number; window: number | null; week: number | null }[];
  estVsActual: { est: number; lo: number; hi: number; actual: number; kind: string }[];
  tasksPerDay: { day: string; testing: number; blocked: number; done: number }[];
}

export interface BoardSummary {
  projectId: number;
  counts: Record<string, number>;
  next: string | null;
  error: string | null;
  /** Finished task branches waiting to be merged and pushed. */
  ready: number;
}

/** Where a provider's usage is heading, from its recent readings (see usage/forecast.ts). */
export interface Forecast {
  provider: Provider;
  window: {
    /** % of the 5-hour window per hour over the last 90 minutes; null without enough readings. */
    ratePerHour: number | null;
    /** When the window budget is reached at that pace, if before the window resets. */
    budgetAt: number | null;
    /** When the window is full at that pace, if before it resets. */
    limitAt: number | null;
  };
  week: {
    ratePerDay: number | null;
    /** The week's use at its reset if the pace holds. */
    projectedPct: number | null;
    /** When the weekly cap is reached at that pace, if before the reset. */
    capAt: number | null;
    state: 'under' | 'on-track' | 'ahead' | 'unknown';
    daysLeft: number | null;
    /**
     * The week's use day by day (% of the week), 24 hours at a time from the week's start (the reset a week
     * before the next one): seven entries, null for the days still to come. Empty without the week's use or reset.
     */
    days: (number | null)[];
  };
  /** How pacing leans each card: +1 up a step (use is lagging, budget would go unused), -1 down (heading past the cap). */
  pace: { step: -1 | 0 | 1; why: string };
}

export interface UpdateStatus {
  /** Changes when the backend restarts, so pages can reload only after an installed update comes back. */
  instanceId: string;
  state: 'idle' | 'checking' | 'current' | 'available' | 'updating' | 'restarting' | 'error';
  checkedAt: number | null;
  currentCommit: string | null;
  latestCommit: string | null;
  commitsBehind: number;
  canUpdate: boolean;
  message: string;
  error: string | null;
  /** The installed desktop app: the version an update would install, when there is one. */
  latestVersion?: string | null;
  /** The installed desktop app on macOS, which can't replace itself unsigned: where to download the update. */
  downloadUrl?: string | null;
  /** Updates come from releases (the installed desktop app), where Settings' betaUpdates picks the channel. */
  channels?: boolean;
}

export interface AppState {
  settings: Settings;
  boards: BoardSummary[];
  usage: UsageState;
  providerUsage: Record<Provider, UsageState>;
  forecast?: Record<Provider, Forecast>;
  providerErrors: Record<Provider, string | null>;
  autopilot: AutopilotStatus;
  projects: Project[];
  lastEvent: BoardEvent | null;
  stats: Stats;
  pinSet: boolean;
  /** How the stored API key ends ("…a1b2"), 'env' when it comes from ANTHROPIC_API_KEY, null when there is none. */
  apiKeyHint: string | null;
  /** The same for Codex's OpenAI API key, 'env' when it comes from CODEX_API_KEY or OPENAI_API_KEY. */
  codexApiKeyHint: string | null;
  /** The same for Antigravity's Gemini API key, 'env' when it comes from GEMINI_API_KEY or GOOGLE_API_KEY. */
  antigravityApiKeyHint: string | null;
  version: string;
  update: UpdateStatus;
  /** Card branches running for you to try, at most one per project. */
  previews: Preview[];
  widget: WidgetStatus;
  /** Notifications sent to a URL (ntfy or a webhook). The address itself stays on the server. */
  urlNotify: UrlNotifyView;
  /** The Cockpit's boxes as you arranged them; null until you do (the app then shows its own). */
  cockpit: CockpitLayout | null;
}

export const URL_NOTIFY_FORMATS = ['ntfy', 'json'] as const;
/** 'ntfy': ntfy's JSON publish (title, priority, tags, a tap that opens Clauto). 'json': a plain JSON POST for any webhook. */
export type UrlNotifyFormat = (typeof URL_NOTIFY_FORMATS)[number];

/** What the app may show of the URL channel (server/src/urlNotify.ts). */
export interface UrlNotifyView {
  on: boolean;
  format: UrlNotifyFormat;
  /** Enough to recognise the address: "http://localhost:8090/cl…ts". Null when none is set. */
  target: string | null;
  /** A token is stored (sent as a bearer token). */
  hasToken: boolean;
  /** Where a tap opens Clauto; empty means Clauto's secure tailnet address when there is one. */
  linkBase: string;
  /** The address taps open now, after the automatic choice. */
  linkUsed: string | null;
  /** How the last send went. */
  last: { at: number; ok: boolean; title: string; error: string | null } | null;
  /** The live status (usage and autopilot) is kept as one notification on the ntfy topic. */
  status: boolean;
  /** Why the live status didn't go out last time; null when it did. */
  statusError: string | null;
}

/** Changing the URL channel (PUT /api/notify/url). Leaving a key out keeps it; `token: null` removes the token. */
export interface UrlNotifyPatch {
  on?: boolean;
  url?: string | null;
  token?: string | null;
  format?: UrlNotifyFormat;
  linkBase?: string;
  status?: boolean;
}

/**
 * The desktop widget's process. 'installing': fetching its desktop runtime the first time it is turned on;
 * 'starting': launched, its window not up yet; 'error': it could not start or stopped by itself.
 */
export interface WidgetStatus {
  state: 'off' | 'installing' | 'starting' | 'running' | 'error';
  error: string | null;
}

/** A branch (a card's, or any other) checked out on its own and started with the project's run commands, so you can try it. */
export interface Preview {
  mode?: 'web' | 'desktop';
  projectId: number;
  branch: string;
  title: string;
  /** Ids of the cards done on the branch. */
  cards: string[];
  /** How many run commands it started. */
  commands: number;
  /** Short sha of what runs. */
  sha: string | null;
  /** 'preparing': checking the branch out; 'running': the run commands are up; 'exited': they stopped by themselves. */
  state: 'preparing' | 'running' | 'exited' | 'error';
  /** Where to open the app, once known. */
  url: string | null;
  /** The separate checkout it runs in. */
  dir: string;
  startedAt: number;
  /** Why it stopped or failed, with the end of its output. */
  error: string | null;
}

/** GET /api/projects/:id/run-branches: what the project's Run menu offers. */
export interface RunBranches {
  /** The base branch, when it exists here; listed first. */
  base: string | null;
  /** The branch the project folder has checked out. */
  current: string | null;
  /** Local branches, then branches only on a remote, without card branches. */
  branches: string[];
  /** Those of `branches` that are only on a remote. */
  remote: string[];
  /** Card branches (clauto/*) with the titles of their cards. */
  cards: { branch: string; title: string }[];
}

export interface CommitInfo {
  sha: string;
  subject: string;
}

export interface ReviewSummaryItem {
  title: string;
  summary: string | null;
}

/** A permanent snapshot of a review successfully pushed from Clauto. */
export interface ProjectReview {
  id: number;
  pushedAt: number;
  base: string;
  remote: string;
  head: string;
  items: ReviewSummaryItem[];
  commits: CommitInfo[];
}

/** One clauto/* task branch, as shown in the review-and-push dialog. */
export interface BranchChange {
  branch: string;
  /** The first card on the branch; `cards` has all of them when related cards share it. */
  cardId: string | null;
  title: string;
  cards: { cardId: string; title: string; lane: string | null; summary: string | null }[];
  /** Board lane of the card, null when the card is gone. */
  lane: string | null;
  taskState: string | null;
  /** The card's provider and default model/effort for a follow-up in review. */
  refineChoice: (Rung & { provider: Provider }) | null;
  /** A failed merge that still needs to be resolved on this branch. */
  conflict: MergeConflict | null;
  summary: string | null;
  testsPassed: boolean | null;
  commits: CommitInfo[];
  files: { path: string; added: number | null; removed: number | null }[];
  added: number;
  removed: number;
  /** Contains a work-in-progress commit from a blocked round. */
  wip: boolean;
  /** Finished and tested: selected by default. */
  ready: boolean;
  /** Why the branch can't be merged yet (unfinished work on it, or a card that isn't in Testing or Done), if it can't. */
  hold: string | null;
}

export interface ChangesView {
  /** The branch the cards are merged into and pushed: the project's push branch, or its base branch. */
  base: string;
  /** When that branch doesn't exist here yet: what it will be created from. */
  startsFrom: string | null;
  /** Remote to push to, null when the repo has none. */
  remote: string | null;
  /** Commits on the base branch that the remote doesn't have yet; without a remote, the ones Clauto merged there. */
  unpushed: CommitInfo[];
  /** The last merge, while it can still be taken back: nothing was pushed or committed on top of it. */
  undo: { cards: string[]; commits: number; at: number } | null;
  branches: BranchChange[];
  /** Why merging and pushing isn't possible right now, if it isn't. */
  blocker: string | null;
  /** Why a follow-up prompt can't be sent right now, if it can't. */
  refineBlocker: string | null;
  /** What a follow-up sent now waits for before it runs (autopilot's card in this project, or a prompt), if anything. */
  refineWait: string | null;
  job: ShipJob | null;
  /** The latest follow-up prompt on a card branch in this project (see RefineJob). */
  refine: RefineJob | null;
}

/** Where the cards of a discarded branch go: back to This week for another round, to the Backlog, or off the board. */
export type CardFate = 'requeue' | 'backlog' | 'delete';

export interface MergeConflict {
  branch: string;
  title: string;
  base: string;
  reason: string;
  files: string[];
}

export interface ShipJob {
  projectId: number;
  state: 'running' | 'done' | 'error';
  step: string;
  startedAt: number;
  /** The base branch is pushed after merging. Off when merging only, to try the merged result before pushing it. */
  push: boolean;
  merged: string[];
  /** Merged branches whose conflicts with the base branch Clauto resolved itself (with the AI) on the way. */
  resolved: string[];
  conflicts: MergeConflict[];
  pushed: boolean;
  error: string | null;
  /** The end of what the tests printed, when they failed on the merged result. */
  output?: string | null;
  /** The user asked to cancel; the merge stops at its next step. */
  cancelling?: boolean;
}

/**
 * A follow-up prompt from Review & push, run on a finished card's branch: the AI continues the card's
 * own session, the result is committed on the branch and the tests run again. The card stays in review.
 * Sent while autopilot or a prompt has the project's checkout, it is queued and starts once that is done.
 */
export interface RefineJob {
  projectId: number;
  branch: string;
  /** 0 while queued. */
  runId: number;
  state: 'queued' | 'running' | 'done' | 'error';
  step: string;
  startedAt: number;
  /** What the AI said it changed. */
  summary: string | null;
  testsPassed: boolean | null;
  /** Commits this follow-up added to the branch. */
  commits: number;
  error: string | null;
}

/**
 * The live status notification on a phone (Web Push, see server/src/live.ts). Sent as data: the phone's service
 * worker (web/public/sw.js) writes the text, so times are in the phone's own time zone and countdowns are from
 * when it is shown.
 */
export interface LiveStatus {
  /** When the server built it. */
  at: number;
  /** The usage windows averaged over the accounts with a reading, as the widget shows it. */
  avg: number | null;
  providers: {
    provider: Provider;
    name: string;
    window: WindowState;
    week: WindowState;
    /** Hit the provider's own limit: when it lifts. */
    limitedUntil: number | null;
    error: string | null;
    /** On a window schedule with no window running: when the next one starts, and the goal it is for. */
    nextWindow?: { at: number; goal: string | null } | null;
  }[];
  autopilot: {
    mode: AutopilotMode;
    reason: string;
    nextWakeAt: number | null;
    task: { title: string; project: string | null; step: string; startedAt: number; pick: string | null } | null;
    /** Cards waiting in This week over the enabled projects. */
    queued: number;
    /** The card autopilot takes next: the top of This week in the first enabled project that has one. */
    next: string | null;
    /** Simple mode: there is no autopilot, only the card you ran yourself (`task`), if one is running. */
    simple?: boolean;
  };
  /**
   * Something that just happened and is switched on in Settings → Notifications (a card ready or blocked, a limit,
   * an error): shown on top for 10 minutes. The phone buzzes once for each new one (a new `at`).
   */
  alert: { kind: string; title: string; body: string; at: number } | null;
  /** Sent as Clauto shuts down: the numbers are from then and won't change until it is back. */
  offline?: boolean;
}

/** Server → client push events over SSE. */
export type PushEvent =
  | { type: 'state'; data: Partial<AppState> }
  | { type: 'run-log'; runId: number; line: string; kind: 'text' | 'tool' | 'info' | 'error' }
  | { type: 'run-done'; run: RunSummary }
  | { type: 'board'; event: BoardEvent }
  | { type: 'ship'; job: ShipJob }
  | { type: 'refine'; job: RefineJob }
  | { type: 'preview'; projectId: number; preview: Preview | null }
  | { type: 'toast'; level: 'info' | 'warn' | 'error'; title: string; body: string }
  | { type: 'terminals'; sessions: TerminalSession[] };

/** A shell the in-app terminal keeps running for a project (server/src/webterm). */
export interface TerminalSession {
  id: string;
  projectId: number;
  dir: string;
  cols: number;
  rows: number;
  startedAt: number;
  lastInputAt: number | null;
  /** Browsers showing it now. */
  viewers: number;
  /** "this computer", or the Tailscale name of the device that opened it. */
  openedBy: string;
  exited: boolean;
}

/** Whether this browser may use the in-app terminal, and if not, why (see server/src/webterm/access.ts). */
export type TerminalAccess =
  | { ok: true; local: boolean; device: string }
  | { ok: false; local: false; code: 'lan' | 'off' | 'not-owner' | 'shared' | 'tagged' | 'tailscale' | 'unsupported'; reason: string };

export interface TerminalOverview {
  access: TerminalAccess;
  /** The switch for devices other than this computer. */
  enabled: boolean;
  /** Every running shell; empty unless `access.ok`. */
  sessions: TerminalSession[];
}

/** Whether a phone can reach Clauto over HTTPS inside the tailnet (`tailscale serve`), and if not, what is in the way. */
export type PhoneAccess =
  /** No Tailscale on this computer. */
  | { state: 'missing' }
  /** Installed, but not running or not signed in. */
  | { state: 'stopped'; detail: string }
  /**
   * The tailnet hasn't turned on HTTPS certificates yet. `enableUrl` is the page Tailscale gave for turning it on,
   * once setup has been tried; until then, or if it gave none, the admin console's DNS page.
   */
  | { state: 'no-https'; enableUrl: string }
  /** Ready to set up. */
  | { state: 'off' }
  /** Both HTTPS ports Clauto would use already serve something else. */
  | { state: 'busy' }
  /** Clauto is at `url`. `funnel`: Tailscale also publishes that address on the internet, which it must not. */
  | { state: 'ready'; url: string; funnel: boolean }
  | { state: 'error'; detail: string };
