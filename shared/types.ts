// Types shared by the server and the web UI.

export type ProviderId = 'claude' | 'antigravity';
export type PresetId = 'low' | 'balanced' | 'max';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const LANES = ['Icebox', 'Backlog', 'This week', 'Doing', 'Blocked', 'Testing', 'Done'] as const;
export type LaneName = (typeof LANES)[number];

/** One step on a provider's cost ladder, cheapest first. */
export interface Rung {
  model: string;
  effort: Effort;
}

export interface ProjectConfig {
  name: string;
  dir: string;
  /** A kanban .md file, or a folder containing one. */
  kanbanPath: string;
  testCommand: string;
  provider: ProviderId;
  /** Dial position (0..1) used for autopilot runs. */
  dial: number;
  /** Pin a model/effort for autopilot runs instead of using the dial. */
  model?: string;
  effort?: Effort;
  /** Extra permission rules on top of the defaults (Claude syntax, e.g. "Bash(npm run lint)"). */
  allowedTools: string[];
  extraInstructions: string;
  baseBranch: string;
  allowPush: boolean;
  autoDone: boolean;
  enabled: boolean;
}

export interface Project extends ProjectConfig {
  id: number;
  priority: number;
}

export interface Settings {
  /** % of each 5-hour window autopilot may use. */
  windowBudgetPct: number;
  /** Autopilot stops completely once weekly usage reaches this %. */
  weeklyCapPct: number;
  /** Clear a reached weekly cap automatically when the weekly window resets. */
  resumeOnWeeklyReset: boolean;
  activeHours: { enabled: boolean; start: string; end: string };
  notifications: {
    desktop: boolean;
    blocked: boolean;
    testing: boolean;
    done: boolean;
    limits: boolean;
    errors: boolean;
  };
  ladders: Record<ProviderId, Rung[]>;
  /** Appended (never prepended) to prompts sent in the Low region of the dial. */
  economyNote: string;
  defaultProvider: ProviderId;
  probeIntervalMin: number;
  startOnBoot: boolean;
}

export interface WindowState {
  /** 0..100, null when unknown. */
  usedPct: number | null;
  /** Unix ms. */
  resetsAt: number | null;
}

export interface UsageState {
  provider: ProviderId;
  window: WindowState;
  week: WindowState;
  /** 'server' = reported by the CLI; 'local' = Clauto's own accounting; 'none' = no data yet. */
  source: 'server' | 'local' | 'none';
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
  provider: ProviderId;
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
  provider?: ProviderId;
  model?: string;
  effort?: Effort;
}

export type RunStatus = 'running' | 'done' | 'error' | 'killed';

export interface RunSummary {
  id: number;
  kind: 'prompt' | 'task' | 'probe';
  projectId: number | null;
  taskId: number | null;
  provider: ProviderId;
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
}

export type AutopilotMode = 'off' | 'idle' | 'waiting' | 'working' | 'pausing';

export interface AutopilotStatus {
  enabled: boolean;
  mode: AutopilotMode;
  reason: string;
  nextWakeAt: number | null;
  current: { taskId: number; projectId: number; title: string; step: string; startedAt: number } | null;
}

export interface CardView {
  id: string | null;
  title: string;
  body: string;
  checked: boolean;
}

export interface BoardView {
  path: string;
  lanes: { name: string; cards: CardView[] }[];
  missingLanes: string[];
}

export interface Stats {
  tasksThisWeek: number;
  avgTaskPct: number | null;
  estAccuracy: number | null;
  runsToday: number;
  usageSeries: { provider: ProviderId; points: { t: number; window: number | null; week: number | null }[] }[];
  estVsActual: { est: number; lo: number; hi: number; actual: number; kind: string; provider: ProviderId }[];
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

export interface AppState {
  settings: Settings;
  boards: BoardSummary[];
  usage: UsageState[];
  autopilot: AutopilotStatus;
  projects: Project[];
  lastEvent: BoardEvent | null;
  stats: Stats;
  pinSet: boolean;
  version: string;
}

export interface CommitInfo {
  sha: string;
  subject: string;
}

/** One clauto/* task branch, as shown in the review-and-push dialog. */
export interface BranchChange {
  branch: string;
  cardId: string | null;
  title: string;
  /** Board lane of the card, null when the card is gone. */
  lane: string | null;
  taskState: string | null;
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
}

export interface ChangesView {
  base: string;
  /** Remote to push to, null when the repo has none. */
  remote: string | null;
  /** Commits on the base branch that the remote doesn't have yet. */
  unpushed: CommitInfo[];
  branches: BranchChange[];
  /** Why merging and pushing isn't possible right now, if it isn't. */
  blocker: string | null;
  job: ShipJob | null;
}

export interface ShipJob {
  projectId: number;
  state: 'running' | 'done' | 'error';
  step: string;
  startedAt: number;
  merged: string[];
  conflicts: { branch: string; reason: string }[];
  pushed: boolean;
  error: string | null;
}

/** Server → client push events over SSE. */
export type PushEvent =
  | { type: 'state'; data: Partial<AppState> }
  | { type: 'run-log'; runId: number; line: string; kind: 'text' | 'tool' | 'info' | 'error' }
  | { type: 'run-done'; run: RunSummary }
  | { type: 'board'; event: BoardEvent }
  | { type: 'ship'; job: ShipJob }
  | { type: 'toast'; level: 'info' | 'warn' | 'error'; title: string; body: string };
