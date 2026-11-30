import { PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
import { BOX_KINDS, BOX_SPECS, defaultLayout, type BoxKind, type BoxOpts, type CockpitBox } from '../../../../shared/cockpit.ts';

// What each kind of Cockpit box is called and shows, in the order "Add a box" lists them.
export interface BoxInfo {
  title: string;
  description: string;
  icon: string;
  group: 'Cockpit' | 'Insights' | 'Projects';
}

export const BOX_INFO: Record<BoxKind, BoxInfo> = {
  usage: { title: 'Usage', description: "Every account's window and week as dials, how fast they are going, and what is left in all.", icon: 'gauge', group: 'Cockpit' },
  account: { title: 'One account', description: "One account's dials on their own: its window, its week, its pace and when it resets.", icon: 'gauge', group: 'Cockpit' },
  autopilot: { title: 'Autopilot', description: 'The card autopilot has in hand, its live output, what it takes next and how it runs.', icon: 'bolt', group: 'Cockpit' },
  projects: { title: 'Projects', description: 'Each project’s board at a glance, its top card, and Review & push.', icon: 'folder', group: 'Projects' },
  today: { title: 'Today', description: 'Your prompts and the board moves of the day, on a strip of the hours and as a timeline.', icon: 'activity', group: 'Cockpit' },
  board: { title: 'Project board', description: 'One project’s Kanban board, to read and move its cards without leaving the Cockpit.', icon: 'board', group: 'Projects' },
  windows: { title: 'Windows today', description: 'When the 5-hour windows start and reset today, by the schedule you set.', icon: 'clock', group: 'Cockpit' },
  numbers: { title: 'Key numbers', description: 'What a card costs, how often estimates land, cards done this week and runs today.', icon: 'chart', group: 'Insights' },
  'usage-chart': { title: 'Usage over time', description: "An account's window or week, every reading over the last day or week.", icon: 'chart', group: 'Insights' },
  estimates: { title: 'Estimate against actual', description: 'The last 12 runs: what was estimated before each, and what it used.', icon: 'chart', group: 'Insights' },
  cards: { title: 'Cards per day', description: 'Cards done, to Testing and blocked on each of the last 7 days.', icon: 'chart', group: 'Insights' },
  where: { title: 'Where usage went', description: "An account's use split by project.", icon: 'chart', group: 'Insights' },
  models: { title: 'Models used', description: 'Runs by model, and what a run on each cost on average.', icon: 'chart', group: 'Insights' },
  heading: { title: "Where it's heading", description: 'The window and the week now, and where the current pace takes them by the reset.', icon: 'chart', group: 'Insights' },
};

export const ORDER: BoxKind[] = [...BOX_KINDS];

/** The options a new box of this kind starts with: the first account, the first project, the last week. */
export function defaultOpts(kind: BoxKind, s: AppState, provider: Provider): BoxOpts | undefined {
  const want = BOX_SPECS[kind].opts ?? [];
  if (!want.length) return undefined;
  const o: BoxOpts = {};
  if (want.includes('provider')) o.provider = provider;
  if (want.includes('projectId') && s.projects[0]) o.projectId = s.projects[0].id;
  if (want.includes('period')) o.period = 'week';
  if (want.includes('measure')) o.measure = 'window';
  return o;
}

/** The box's name where it is named (its edit bar, what is said as it moves): "Project board · Clauto". */
export function boxName(b: Pick<CockpitBox, 'kind' | 'opts'>, s: AppState): string {
  const t = BOX_INFO[b.kind].title;
  if (b.opts?.projectId !== undefined) return `${t} · ${s.projects.find((p) => p.id === b.opts!.projectId)?.name ?? 'removed project'}`;
  if (b.opts?.provider && (b.kind === 'account' || s.settings.providers.length > 1)) return `${t} · ${PROVIDER_SHORT[b.opts.provider]}`;
  return t;
}

/**
 * Why a box on the layout isn't shown now, or null when it is: autopilot in simple mode, an account that was taken
 * away. It keeps its place, and shows again when that changes.
 */
export function hiddenWhy(b: CockpitBox, s: AppState): string | null {
  if (BOX_SPECS[b.kind].autopilot && s.settings.simpleMode) return 'Autopilot is off in simple mode';
  if (b.opts?.provider && !s.settings.providers.includes(b.opts.provider)) return `${PROVIDER_SHORT[b.opts.provider]} isn't one of your accounts`;
  return null;
}

/** The Cockpit has the Autopilot box on it, shown: the player bar would only repeat it there. */
export function showsAutopilot(s: AppState): boolean {
  const boxes = s.cockpit?.boxes ?? defaultLayout(s.settings.simpleMode).boxes;
  return boxes.some((b) => b.kind === 'autopilot' && !hiddenWhy(b, s));
}

let n = 0;
/** A new box's id: its kind and something unique. */
export const newBoxId = (kind: BoxKind) => `${kind}-${Date.now().toString(36)}${(++n).toString(36)}`.slice(0, 40);
