/**
 * The command palette's commands and the small shell-wide state they drive.
 * `buildCommands(query)` reads reactive state, so call it inside a $derived.
 */
import { tick } from 'svelte';
import { PROVIDER_SHORT, type AutopilotProvider, type Project, type Provider } from '../../../shared/types.ts';
import { app, simple, ui } from './store.svelte.ts';
import { go } from './router.svelte.ts';
import { acceptCard, autopilot, continueCard, refreshUsage, setAutopilotProvider, skipCard, skipCheck, stopRun } from './actions.ts';
import { PREF, setTheme, theme, writePref } from './prefs.svelte.ts';
import { checkUpdates, installUpdate } from './updates.svelte.ts';

export interface Command {
  id: string;
  title: string;
  group: string;
  icon: string;
  /** Shortcut hint, in lib/shortcuts syntax: 'mod+k', 'g d'. */
  keys?: string;
  /** Extra words the fuzzy match also searches. */
  keywords?: string;
  danger?: boolean;
  run: () => void;
}

/** Shell-wide transient state owned by the commands (the shell renders what these ask for). */
export const shell = $state({
  /** Review & push dialog target (ShipDialog { project, onclose }). */
  ship: null as Project | null,
  /** Open the status panel with "Stop now" already asking for confirmation. */
  armStop: false,
  /** The Cockpit's boxes are being arranged (moved, resized, added, removed). */
  arranging: false,
});

/** Settings sections that are autopilot's alone, hidden in simple mode. */
export const AUTOPILOT_SECTIONS = new Set(['limits', 'schedule', 'picks']);

/** The same names as the Settings page's own section index. */
export const SETTINGS_SECTIONS: [string, string][] = [
  ['mode', 'Mode (simple or full)'],
  ['account', 'Providers & billing'],
  ['limits', 'Limits'],
  ['schedule', 'Active hours'],
  ['models', 'Models'],
  ['picks', 'Smart picks'],
  ['usage-data', 'Usage data'],
  ['notifications', 'Notifications'],
  ['access', 'Access'],
  ['service', 'Running 24/7'],
  ['appearance', 'Appearance'],
  ['accessibility', 'Accessibility'],
  ['privacy', 'Privacy & data'],
  ['about', 'About'],
];

/** Open the prompt window and focus it (the `/` key, the New prompt buttons). */
export async function newPrompt() {
  ui.paletteOpen = false;
  // The prompt window floats over whatever page is open: no need to go anywhere first.
  ui.composerOpen = true;
  ui.composerMin = false;
  await tick();
  ui.focusComposer++;
}

/**
 * A new prompt on one account (the Cockpit's "Most room"). The prompt window keeps its provider while a prompt runs
 * or a follow-up is set up, so it only opens then.
 */
export async function newPromptOn(provider: Provider) {
  const busy = (ui.activeRunId !== null && !(ui.activeRunId in app.finished)) || ui.followUp !== null;
  if (!busy) writePref(PREF.provider, provider);
  await newPrompt();
}

/** Open the status panel (popover, or sheet on a phone). */
export function openStatus(armStop = false) {
  shell.armStop = armStop;
  ui.statusOpen = true;
}

/** A new prompt on a dial preset: the preference is written and the prompt window opens with it, wherever you are. */
export async function setDialPreset(value: number) {
  writePref(PREF.dial, value);
  await newPrompt();
}

function activeRunning(): number | null {
  const id = ui.activeRunId;
  return id !== null && !(id in app.finished) ? id : null;
}

export function buildCommands(query: string): Command[] {
  const s = app.state;
  const out: Command[] = [];
  const add = (c: Command) => out.push(c);

  // Navigation
  const pages: [string, string, string, string, string][] = [
    ['Go to Cockpit', '/', 'gauge', 'g d', 'home dashboard'],
    ['Go to Queue', '/queue', 'runs', '', 'autopilot next playlist'],
    ['Go to Projects', '/projects', 'folder', 'g p', 'repos priority'],
    ['Go to Activity', '/history', 'history', 'g h', 'history events cards'],
    ['Activity: Runs', '/history?view=runs', 'runs', 'g r', 'history prompts tasks'],
    ['Go to Insights', '/insights', 'chart', '', 'usage stats charts'],
    ['Go to Settings', '/settings', 'settings', 'g s', 'preferences options'],
  ];
  for (const [title, path, icon, keys, keywords] of pages) if (!(simple() && path === '/queue')) add({ id: `go:${path}`, title, group: 'Navigate', icon, keys: keys || undefined, keywords, run: () => go(path) });
  for (const p of s?.projects ?? []) add({ id: `project:${p.id}`, title: `Open project: ${p.name}`, group: 'Navigate', icon: 'folder', keywords: p.dir, run: () => go(`/projects/${p.id}`) });
  const m = query.trim().match(/^#?(\d{1,7})$/);
  if (m) add({ id: `run:${m[1]}`, title: `Open run #${m[1]}`, group: 'Navigate', icon: 'runs', run: () => go(`/runs/${m[1]}`) });

  add({ id: 'cockpit:arrange', title: 'Arrange the Cockpit', group: 'Navigate', icon: 'layout', keywords: 'customize layout boxes widgets dashboard add remove resize move grid', run: () => { shell.arranging = true; go('/'); } });

  // Prompt
  add({ id: 'prompt:new', title: 'New prompt', group: 'Prompt', icon: 'pencil', keys: '/', keywords: 'compose write ask', run: () => void newPrompt() });
  for (const [name, v, k] of [['Low', 0.1, 'alt+1'], ['Balanced', 0.5, 'alt+2'], ['Max', 0.9, 'alt+3']] as const)
    add({ id: `dial:${name}`, title: `Set dial: ${name}`, group: 'Prompt', icon: 'sliders', keys: k, keywords: 'effort model', run: () => void setDialPreset(v) });
  const running = activeRunning();
  if (running !== null) add({ id: 'prompt:stop', title: 'Stop running prompt', group: 'Prompt', icon: 'stop', keys: 'mod+.', danger: true, run: () => void stopRun(running) });

  // A card you ran yourself (simple mode): pause it, stop it, or continue it once paused.
  if (s && simple()) {
    const a = s.autopilot;
    const cur = a.current;
    const working = (a.mode === 'working' || a.mode === 'pausing') && !!cur?.taskId;
    if (working) add({ id: 'card:pause', title: 'Pause the running card', group: 'Card', icon: 'pause', keywords: 'stop hold', run: () => void autopilot('pause') });
    if (a.mode === 'paused' && cur?.taskId) add({ id: 'card:continue', title: `Continue "${cur.title}"`, group: 'Card', icon: 'play', keywords: 'resume', run: () => void continueCard(cur.taskId) });
    if (working || (a.mode === 'paused' && cur)) add({ id: 'card:stop', title: 'Stop the card now…', group: 'Card', icon: 'stop', danger: true, keywords: 'kill cancel blocked', run: () => openStatus(true) });
  }

  // Autopilot
  if (s && !simple()) {
    const a = s.autopilot;
    const working = a.mode === 'working' || a.mode === 'pausing';
    if (!a.enabled) add({ id: 'ap:start', title: a.mode === 'paused' ? 'Resume autopilot' : 'Start autopilot', group: 'Autopilot', icon: 'play', run: () => void autopilot('start') });
    else add({ id: 'ap:pause', title: working ? 'Pause now' : 'Pause autopilot', group: 'Autopilot', icon: 'pause', keywords: 'stop hold', run: () => void autopilot('pause') });
    if (a.mode === 'working') add({ id: 'ap:pause-after', title: 'Pause after this card', group: 'Autopilot', icon: 'pause', run: () => void autopilot('pause-after') });
    // What can be done to the card in hand follows where it is (see StopMenu).
    const cur = a.current;
    const card = !!cur?.taskId && (working || a.mode === 'paused');
    if (working && cur?.phase === 'ideas') add({ id: 'ap:skip', title: 'Skip the Icebox ideas', group: 'Autopilot', icon: 'arrow', keywords: 'next card', run: () => void skipCard() });
    else if (card && cur?.phase !== 'committing') add({ id: 'ap:skip', title: 'Skip this card', group: 'Autopilot', icon: 'arrow', keywords: 'next backlog', run: () => void skipCard() });
    if (card && cur?.phase !== 'committing' && cur?.phase !== 'starting') add({ id: 'ap:accept', title: 'Take the card as it is', group: 'Autopilot', icon: 'check', keywords: 'finish now accept commit testing', run: () => void acceptCard() });
    if (working && (cur?.phase === 'checking' || cur?.phase === 'reviewing')) add({ id: 'ap:uncheck', title: cur.phase === 'reviewing' ? 'Skip the review' : 'Skip the self-check', group: 'Autopilot', icon: 'arrow', keywords: 'check tests', run: () => void skipCheck() });
    if (working || (a.mode === 'paused' && a.current)) add({ id: 'ap:stop', title: 'Stop now…', group: 'Autopilot', icon: 'stop', danger: true, keywords: 'kill cancel', run: () => openStatus(true) });
    const added = s.settings.providers;
    const choices: [AutopilotProvider, string][] = [['project', 'each project’s own provider'], ...(added.length > 1 ? [['auto', 'Auto, whichever account has more room'] as [AutopilotProvider, string]] : []), ...added.map((p) => [p, `${PROVIDER_SHORT[p]} only`] as [AutopilotProvider, string])];
    for (const [v, label] of choices)
      add({ id: `ap:provider:${v}`, title: `Autopilot runs on ${label}${a.provider === v ? ' (current)' : ''}`, group: 'Autopilot', icon: 'sparkle', keywords: 'provider account claude codex antigravity agy auto switch', run: () => void setAutopilotProvider(v) });
  }

  // Usage
  for (const p of s?.settings.providers ?? ['claude'])
    add({ id: p === 'claude' ? 'usage:refresh' : `usage:refresh-${p}`, title: `Refresh usage from ${PROVIDER_SHORT[p]}`, group: 'Usage', icon: 'refresh', keywords: p === 'codex' ? 'limits check chatgpt' : p === 'antigravity' ? 'limits check agy gemini' : 'limits check', run: () => void refreshUsage(p) });

  // Projects
  add({ id: 'project:add', title: 'Add project', group: 'Projects', icon: 'plus', keywords: 'new folder repo', run: () => go('/projects/new') });
  const ready = (s?.projects ?? []).map((p) => ({ p, n: s?.boards.find((b) => b.projectId === p.id)?.ready ?? 0 })).sort((a, b) => b.n - a.n);
  for (const { p, n } of ready)
    add({ id: `ship:${p.id}`, title: `Review & push: ${p.name}${n ? ` (${n} ready)` : ''}`, group: 'Projects', icon: 'git-merge', keywords: 'merge ship commit', run: () => (shell.ship = p) });

  // Settings
  for (const [id, label] of SETTINGS_SECTIONS) if (!(simple() && AUTOPILOT_SECTIONS.has(id))) add({ id: `settings:${id}`, title: `Settings: ${label}`, group: 'Settings', icon: 'settings', run: () => go(`/settings/${id}`) });

  // Appearance
  for (const [t, label] of [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const)
    add({ id: `theme:${t}`, title: `Theme: ${label}${theme.pref === t ? ' (current)' : ''}`, group: 'Appearance', icon: t === 'dark' ? 'moon' : t === 'light' ? 'sun' : 'sliders', run: () => setTheme(t) });

  // Updates: the same action as the button in the Clauto menu and Settings › About.
  const up = s?.update;
  if (up?.canUpdate) add({ id: 'app:update', title: 'Update Clauto and restart', group: 'App', icon: 'download', keywords: 'upgrade new version install pull', run: () => void installUpdate() });
  else add({ id: 'app:check', title: 'Check for updates', group: 'App', icon: 'refresh', keywords: 'upgrade new version', run: () => void checkUpdates() });

  // Help
  add({ id: 'help:keys', title: 'Keyboard shortcuts', group: 'Help', icon: 'keyboard', keys: '?', keywords: 'help hotkeys', run: () => (ui.shortcutsOpen = true) });
  add({ id: 'help:privacy', title: 'Privacy policy', group: 'Help', icon: 'shield', keywords: 'data policy telemetry gdpr legal', run: () => go('/privacy') });
  return out;
}

// ---- fuzzy match: prefix > word start > subsequence --------------------------

export function matchScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  if (t.startsWith(q)) return 1000 - t.length;
  const words = t.split(/[\s:·/\-_.#]+/);
  const at = t.indexOf(q);
  if (at >= 0 && (at === 0 || /[\s:·/\-_.#]/.test(t[at - 1]))) return 800 - at;
  // every query word starts some word
  const qs = q.split(/\s+/);
  if (qs.length > 1 && qs.every((w) => words.some((x) => x.startsWith(w)))) return 700 - t.length;
  if (at >= 0) return 500 - at;
  // subsequence
  let ti = 0;
  let gaps = 0;
  let last = -1;
  for (const ch of q.replace(/\s+/g, '')) {
    const f = t.indexOf(ch, ti);
    if (f < 0) return -1;
    if (last >= 0 && f !== last + 1) gaps++;
    last = f;
    ti = f + 1;
  }
  return 300 - gaps * 10 - t.length / 10;
}

export function filterCommands(all: Command[], query: string): Command[] {
  const q = query.trim();
  if (!q) return all;
  return all
    .map((c) => ({ c, s: Math.max(matchScore(q, c.title), matchScore(q, `${c.group} ${c.title}`) - 50, c.keywords ? matchScore(q, c.keywords) - 100 : -1) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
}
