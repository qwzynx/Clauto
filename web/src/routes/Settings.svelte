<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import { CODEX_EFFORTS, EFFORTS, PROVIDERS, PROVIDER_INFO, PROVIDER_NAMES, PROVIDER_SHORT, type ModelOption, type Provider, type WindowInfo, type Rung, type Settings } from '../../../shared/types.ts';
  import { api, ApiError } from '../lib/api.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { ago, plural } from '../lib/format.ts';
  import { app, pending, simple, toast } from '../lib/store.svelte.ts';
  import { AUTOPILOT_SECTIONS } from '../lib/commands.svelte.ts';
  import { refreshUsage } from '../lib/actions.ts';
  import { liveOff, liveOn, liveState, type LiveState } from '../lib/push.ts';
  import { route, go, guardNavigation } from '../lib/router.svelte.ts';
  import { dur, motion } from '../lib/motion.svelte.ts';
  import { clearUiPrefs, setTheme, theme, type Theme } from '../lib/prefs.svelte.ts';
  import { a11y, a11yChanged, resetA11y, type TextSize } from '../lib/a11y.svelte.ts';
  import Toggle from '../components/Toggle.svelte';
  import Segmented from '../components/Segmented.svelte';
  import HoursClock from '../components/HoursClock.svelte';
  import Icon from '../components/Icon.svelte';
  import BrandMark from '../ui/BrandMark.svelte';
  import UpdateButton from '../components/UpdateButton.svelte';
  import PageHeader from '../ui/PageHeader.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import Field from '../ui/Field.svelte';
  import Select from '../ui/Select.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import SaveBar from '../ui/SaveBar.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import StatusDot, { type Tone } from '../ui/StatusDot.svelte';
  import CopyButton from '../ui/CopyButton.svelte';
  import Section from '../components/settings/Section.svelte';
  import SectionNav from '../components/settings/SectionNav.svelte';
  import LimitsEditor from '../components/settings/LimitsEditor.svelte';
  import ModelLadder from '../components/settings/ModelLadder.svelte';
  import ModelRange from '../components/settings/ModelRange.svelte';
  import RungPicker from '../components/settings/RungPicker.svelte';
  import ApiBilling from '../components/settings/ApiBilling.svelte';
  import PhoneApp from '../components/settings/PhoneApp.svelte';
  import TerminalAccess from '../components/settings/TerminalAccess.svelte';
  import UrlNotify from '../components/settings/UrlNotify.svelte';
  import UsageAlerts from '../components/settings/UsageAlerts.svelte';
  import WindowSchedule from '../components/settings/WindowSchedule.svelte';
  import { install } from '../lib/install.svelte.ts';
  import { loadModels, models } from '../lib/models.svelte.ts';

  const SECTIONS = [
    { id: 'mode', label: 'Mode', group: 'General' },
    { id: 'account', label: 'Providers & billing', group: 'Accounts' },
    { id: 'limits', label: 'Limits', group: 'Autopilot' },
    { id: 'windows', label: '5-hour windows', group: 'Autopilot' },
    { id: 'schedule', label: 'Active hours', group: 'Autopilot' },
    { id: 'models', label: 'Models', group: 'Autopilot' },
    { id: 'picks', label: 'Smart picks', group: 'Autopilot' },
    { id: 'usage-data', label: 'Usage data', group: 'Usage and alerts' },
    { id: 'notifications', label: 'Notifications', group: 'Usage and alerts' },
    { id: 'access', label: 'Access', group: 'System' },
    { id: 'service', label: 'Running 24/7', group: 'System' },
    { id: 'appearance', label: 'Appearance', group: 'This device' },
    { id: 'accessibility', label: 'Accessibility', group: 'This device' },
    { id: 'privacy', label: 'Privacy & data', group: 'Data' },
    { id: 'about', label: 'About', group: 'Data' },
  ] as const;
  // Simple mode hides autopilot's own sections; the 5-hour windows and the models serve your prompts too.
  const sections = $derived(
    simple()
      ? SECTIONS.filter((x) => !AUTOPILOT_SECTIONS.has(x.id)).map((x) => (x.group === 'Autopilot' ? { ...x, group: 'Windows and models' } : x))
      : SECTIONS,
  );
  // retentionDays, as the server allows it (0 keeps everything).
  const RETENTION = [[0, 'Forever'], [7, '7 days'], [30, '30 days'], [90, '90 days'], [180, '6 months'], [365, '1 year']] as const;

  // What each "Clear" button deletes, said exactly: the confirm dialog shows it, then the toast reports the counts.
  type Scope = 'runs' | 'history' | 'usage' | 'all';
  type Counts = { runsBlanked: number; runsDeleted: number; tasksDeleted: number; boardEventsDeleted: number; usageSnapshotsDeleted: number };
  const CLEAR: Record<Scope, { name: string; blurb: string; title: string; confirm: string; deletes: string[]; keeps: string[]; after?: string }> = {
    runs: {
      name: 'Run contents',
      confirm: 'Erase contents',
      blurb: 'Erase the prompt, reply and log of every finished run. The runs stay in the list with their numbers.',
      title: 'Clear the contents of finished runs?',
      deletes: ['The prompt, the reply, the log and any error text of every finished run.'],
      keeps: ['The runs themselves, with their model, cost, usage and estimates.', 'Anything still running.'],
      after: 'Cost estimates keep what they learned.',
    },
    history: {
      name: 'History',
      confirm: 'Delete history',
      blurb: 'Delete finished runs, finished autopilot tasks and the history of card moves.',
      title: 'Delete runs, tasks and board history?',
      deletes: ['Every finished run, with its prompt, reply, log and numbers.', 'Every finished autopilot task.', 'The whole history of card moves on your boards.'],
      keeps: ['Anything still running or waiting.', 'Your boards, projects and settings.'],
      after: 'The charts and cost estimates that learn from these runs start over.',
    },
    usage: {
      name: 'Usage data',
      confirm: 'Delete usage data',
      blurb: 'Delete the saved readings of your Claude, Codex and Antigravity usage that the charts draw.',
      title: 'Delete saved usage readings?',
      deletes: ['Every saved reading of your Claude, Codex and Antigravity usage percentages.'],
      keeps: ['Live usage: Clauto reads it again within minutes.', 'Runs, tasks and history.'],
    },
    all: {
      name: 'Everything',
      confirm: 'Delete everything',
      blurb: 'All three of the above.',
      title: 'Delete everything Clauto recorded?',
      deletes: ['Every finished run, with its prompt, reply, log and numbers.', 'Every finished autopilot task and the history of card moves.', 'Every saved usage reading.'],
      keeps: ['Anything still running or waiting.', 'Your projects, settings, PIN and API keys.'],
      after: 'The charts and cost estimates start over.',
    },
  };
  const SIZES = [['90', '90%'], ['100', '100%'], ['112.5', '112.5%'], ['125', '125%'], ['150', '150%']] as const;
  type SizeKey = (typeof SIZES)[number][0];

  const clone = (x: Settings): Settings => structuredClone($state.snapshot(x));
  let s = $state<Settings>(clone(app.state!.settings));
  let system = $state<{
    serviceInstalled: boolean;
    service: { kind: 'systemd' | 'launchd' | 'startup'; bootSupported: boolean; description: string; installCommand: string };
    dataDir: string;
    addresses: { address: string; tailnet: boolean }[];
    port: number;
    trusted: boolean;
    /** The providers whose CLI is on this computer. */
    installed: Provider[];
  } | null>(null);
  // Each provider's models, as /models/options lists them; null until it has answered.
  const modelOptions = models.options;
  const loadingModels = models.loading;
  let pin = $state('');
  let pinDialog = $state(false);
  let savingKey = $state(false);
  // A number field that was cleared binds null, not '': both mean "not given".
  let calib = $state<{ window: number | string | null; week: number | string | null }>({ window: '', week: '' });
  let saving = $state(false);
  let notifPerm = $state<string>(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
  // Confirm dialogs for the things that can't be taken back.
  let removeKeyOpen = $state(false);
  let removeKeyFor = $state<Provider>('claude'); // whose key the dialog removes, kept while it animates away
  let prefsOpen = $state(false);
  let clearOpen = $state(false);
  let clearScope = $state<Scope>('runs'); // kept while the dialog animates away, so its text doesn't change under the exit
  let clearing = $state(false);
  let clearError = $state('');
  // Why the server refused the last save (400): shown in the SaveBar until the form changes.
  let saveError = $state('');

  // What /system and /models/options answered; a failure is shown (with Retry) where the missing data would leave a blank.
  let systemError = $state('');
  let loadingSystem = $state(false);
  async function loadSystem() {
    loadingSystem = true;
    try {
      system = await api.get<typeof system>('/system');
      systemError = '';
    } catch (e) {
      systemError = e instanceof Error ? e.message : 'Request failed';
    } finally {
      loadingSystem = false;
    }
  }
  // Clauto's window: what GET /api/window says (null where the server has no such answer, or off this computer).
  let win = $state<WindowInfo | null>(null);
  let winTimer: ReturnType<typeof setTimeout> | undefined;
  let installingWin = $state(false);
  async function loadWindow() {
    clearTimeout(winTimer);
    try {
      win = await api.get<WindowInfo>('/window');
      // The runtime installs in the background: look again until it is done.
      if (win.installing) winTimer = setTimeout(loadWindow, 2000);
    } catch {
      win = null;
    }
  }
  async function installRuntime() {
    installingWin = true;
    try {
      win = await api.post<WindowInfo>('/window/runtime');
      if (win.installing) winTimer = setTimeout(loadWindow, 2000);
    } catch (e) {
      toast('error', "Couldn't install the desktop window", e instanceof Error ? e.message : '');
    } finally {
      installingWin = false;
    }
  }
  onDestroy(() => clearTimeout(winTimer));
  onMount(() => {
    void loadWindow();
    void liveState().then((v) => (live = v)).catch(() => (live = 'off'));
    void loadSystem();
    for (const p of s.providers) void loadModels(p);
  });

  // ---- dirty tracking: the form vs the settings the server has ------------------
  const saved = $derived(app.state!.settings);
  function changes(a: unknown, b: unknown): number {
    if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b) ? 0 : 1;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const x = a as Record<string, unknown>;
      const y = b as Record<string, unknown>;
      let n = 0;
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) n += changes(x[k], y[k]);
      return n;
    }
    return a === b ? 0 : 1;
  }
  const count = $derived(changes($state.snapshot(s), $state.snapshot(saved)));
  const dirty = $derived(count > 0);

  $effect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });
  // Moving between the sections of this page isn't leaving it.
  $effect(() => guardNavigation((to) => dirty && to.parts[0] !== 'settings'));

  // Settings changed elsewhere (another device) while the form is untouched: follow them quietly.
  let base = JSON.stringify($state.snapshot(app.state!.settings));
  $effect(() => {
    const next = JSON.stringify($state.snapshot(saved));
    untrack(() => {
      if (next === base) return;
      if (JSON.stringify($state.snapshot(s)) === base) s = JSON.parse(next);
      base = next;
    });
  });

  // ---- validation: shown on the field itself, and it keeps Save off until fixed ------
  const timeOk = (v: string) => /^\d{2}:\d{2}$/.test(v);
  // What a time field holds while it isn't a time (cleared, half typed). The settings keep the last good time and the
  // field keeps showing what the person typed, so a half-typed time isn't wiped; the draft only drives the error.
  let timeDraft = $state<{ start: string | null; end: string | null }>({ start: null, end: null });
  function editTime(which: 'start' | 'end', v: string) {
    if (timeOk(v)) {
      s.activeHours[which] = v;
      timeDraft[which] = null;
    } else timeDraft[which] = v;
  }
  // The clock dial sets a good time too: whatever it replaces is no longer a pending mistake.
  $effect(() => {
    void s.activeHours.start;
    untrack(() => (timeDraft.start = null));
  });
  $effect(() => {
    void s.activeHours.end;
    untrack(() => (timeDraft.end = null));
  });

  const problems = $derived.by(() => {
    const out: { id: string; label: string; msg: string }[] = [];
    if (s.notifications.usage && s.usageAlerts.windowMinPct > s.usageAlerts.windowMaxPct) out.push({ id: 'ua-window-min', label: 'Usage alerts, 5-hour window', msg: 'The minimum is above the maximum.' });
    if (s.notifications.usage && s.usageAlerts.weekMinPct > s.usageAlerts.weekMaxPct) out.push({ id: 'ua-week-min', label: 'Usage alerts, week', msg: 'The minimum is above the maximum.' });
    if (s.billing === 'api') {
      if (!(Number(s.apiWindowUsd) >= 0.1)) out.push({ id: 'usd-window', label: 'Per 5-hour window', msg: 'Enter at least $0.10.' });
      if (!(Number(s.apiWeekUsd) >= 0.1)) out.push({ id: 'usd-week', label: 'Per week', msg: 'Enter at least $0.10.' });
    }
    if (s.codexBilling === 'api') {
      if (!(Number(s.codexApiWindowUsd) >= 0.1)) out.push({ id: 'codex-usd-window', label: 'Codex per 5-hour window', msg: 'Enter at least $0.10.' });
      if (!(Number(s.codexApiWeekUsd) >= 0.1)) out.push({ id: 'codex-usd-week', label: 'Codex per week', msg: 'Enter at least $0.10.' });
    }
    if (s.antigravityBilling === 'api') {
      if (!(Number(s.antigravityApiWindowUsd) >= 0.1)) out.push({ id: 'antigravity-usd-window', label: 'Antigravity per 5-hour window', msg: 'Enter at least $0.10.' });
      if (!(Number(s.antigravityApiWeekUsd) >= 0.1)) out.push({ id: 'antigravity-usd-week', label: 'Antigravity per week', msg: 'Enter at least $0.10.' });
    }
    if (s.activeHours.enabled) {
      if (timeDraft.start !== null) out.push({ id: 'hours-start', label: 'Start', msg: 'Enter a time, like 23:00.' });
      if (timeDraft.end !== null) out.push({ id: 'hours-end', label: 'End', msg: 'Enter a time, like 23:00.' });
    }
    return out;
  });
  const problemFor = (id: string) => problems.find((p) => p.id === id)?.msg ?? '';
  const blocked = $derived(problems.length === 0 ? '' : problems.length === 1 ? `${problems[0].label}: ${problems[0].msg}` : `${problems.length} fields need attention.`);
  const showProblem = () => document.getElementById(problems[0]?.id ?? '')?.focus();

  // The server's refusal of the last save stays in the bar until the form is edited again.
  const formKey = $derived(JSON.stringify($state.snapshot(s)));
  $effect(() => {
    void formKey;
    untrack(() => (saveError = ''));
  });

  async function save() {
    if (problems.length) return showProblem();
    saving = true;
    saveError = '';
    try {
      const body = clone(s);
      // Budgets only matter with API billing; a half-typed one that is out of sight keeps the saved value.
      if (body.billing !== 'api') {
        if (!(Number(body.apiWindowUsd) >= 0.1)) body.apiWindowUsd = saved.apiWindowUsd;
        if (!(Number(body.apiWeekUsd) >= 0.1)) body.apiWeekUsd = saved.apiWeekUsd;
      }
      if (body.codexBilling !== 'api') {
        if (!(Number(body.codexApiWindowUsd) >= 0.1)) body.codexApiWindowUsd = saved.codexApiWindowUsd;
        if (!(Number(body.codexApiWeekUsd) >= 0.1)) body.codexApiWeekUsd = saved.codexApiWeekUsd;
      }
      if (body.antigravityBilling !== 'api') {
        if (!(Number(body.antigravityApiWindowUsd) >= 0.1)) body.antigravityApiWindowUsd = saved.antigravityApiWindowUsd;
        if (!(Number(body.antigravityApiWeekUsd) >= 0.1)) body.antigravityApiWeekUsd = saved.antigravityApiWeekUsd;
      }
      const r = await api.put<{ settings: Settings; message: string | null }>('/settings', body);
      const next = r.settings ?? body;
      if (app.state) app.state.settings = next; // don't wait for the next state push
      s = clone(next);
      base = JSON.stringify(next);
      toast('info', 'Settings saved', r.message ?? '');
    } catch (e) {
      // 400: the server read the form and found something wrong; say what, where the person is looking.
      if (e instanceof ApiError && e.status === 400) saveError = e.message;
      else toast('error', 'Could not save', (e as Error).message);
    } finally {
      saving = false;
    }
  }
  function discard() {
    s = clone(saved);
    timeDraft = { start: null, end: null };
    saveError = '';
  }

  // ---- immediate actions (not part of the form) -----------------------------------
  const pinOk = $derived(/^\d{6,12}$/.test(pin));
  function askPin() {
    if (!pinOk) return;
    if (app.state!.pinSet) pinDialog = true;
    else void setPin();
  }
  async function setPin() {
    pinDialog = false;
    try {
      await api.post('/pin', { pin });
      pin = '';
      toast('info', 'PIN set', 'Devices on your LAN will ask for it once.');
    } catch (e) {
      toast('error', 'Could not set PIN', (e as Error).message);
    }
  }
  async function saveKey(value: string | null, provider: Provider): Promise<boolean> {
    savingKey = true;
    try {
      await api.put('/api-key', { key: value, provider });
      toast('info', `${PROVIDER_SHORT[provider]} API key ${value ? 'saved' : 'removed'}`, '');
      return true;
    } catch (e) {
      toast('error', 'Could not save the key', (e as Error).message);
      return false;
    } finally {
      savingKey = false;
    }
  }
  function askRemoveKey(provider: Provider) {
    removeKeyFor = provider;
    removeKeyOpen = true;
  }
  const given = (v: unknown) => v !== null && v !== undefined && v !== '';
  async function calibrate() {
    try {
      await api.post('/usage/calibrate', { windowPct: given(calib.window) ? Number(calib.window) : null, weekPct: given(calib.week) ? Number(calib.week) : null });
      calib = { window: '', week: '' };
      toast('info', 'Calibrated', 'Estimates now use your numbers.');
    } catch (e) {
      toast('error', 'Could not calibrate', (e as Error).message);
    }
  }
  async function askNotify() {
    if (typeof Notification === 'undefined') return;
    notifPerm = await Notification.requestPermission();
  }
  // The live status notification on this device (see lib/push.ts).
  let live = $state<LiveState | null>(null);
  let liveBusy = $state(false);
  async function setLive(on: boolean) {
    liveBusy = true;
    try {
      live = await (on ? liveOn() : liveOff());
      if (typeof Notification !== 'undefined') notifPerm = Notification.permission;
      if (on && live === 'denied') toast('error', 'Notifications are blocked', "Allow them for this site in the browser's settings, then turn this on again.");
    } catch (e) {
      toast('error', on ? 'Could not turn on the live status' : 'Could not turn off the live status', (e as Error).message);
    } finally {
      liveBusy = false;
    }
  }
  function clearPrefs() {
    prefsOpen = false;
    clearUiPrefs();
    toast('info', 'Cleared', 'Saved drafts and view preferences on this device were removed.');
  }
  async function removeKey() {
    removeKeyOpen = false;
    await saveKey(null, removeKeyFor);
  }

  // ---- clear data (Privacy & data) ----------------------------------------------------
  function askClear(scope: Scope) {
    clearScope = scope;
    clearError = '';
    clearOpen = true;
  }
  const list = (parts: string[]) => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
  /** What the server says it removed, in words: "12 runs, 4 tasks and 30 card moves". */
  function summary(scope: Scope, c: Counts): string {
    if (scope === 'runs') return c.runsBlanked ? `The text of ${plural(c.runsBlanked, 'run')} was erased.` : 'Nothing to clear.';
    const parts = [
      c.runsDeleted && plural(c.runsDeleted, 'run'),
      c.tasksDeleted && plural(c.tasksDeleted, 'task'),
      c.boardEventsDeleted && plural(c.boardEventsDeleted, 'card move'),
      c.usageSnapshotsDeleted && plural(c.usageSnapshotsDeleted, 'usage reading'),
    ].filter((p): p is string => !!p);
    return parts.length ? `Deleted ${list(parts)}.` : 'Nothing to clear.';
  }
  async function clearData() {
    clearing = true;
    clearError = '';
    try {
      const r = await api.post<{ ok: boolean; scope: Scope; counts: Counts }>('/data/clear', { scope: clearScope });
      clearOpen = false;
      toast('info', `${CLEAR[clearScope].name} cleared`, summary(clearScope, r.counts));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      clearError =
        status === 403
          ? 'Only from this computer or your tailnet. Open Clauto there to clear data.'
          : status === 409
            ? 'Autopilot or a prompt is working. Wait until they are idle, then try again.'
            : (e as Error).message;
    } finally {
      clearing = false;
    }
  }
  function resetAccessibility() {
    resetA11y();
    toast('info', 'Accessibility settings reset', 'Back to the defaults on this device.');
  }

  // ---- each provider: its state, its limits and its models ----------------------------
  const usageOf = (p: Provider) => app.state!.providerUsage[p];
  /** How an account's connection and usage readings stand, in a few words. */
  function status(p: Provider): { tone: Tone; text: string } {
    if (!saved.providers.includes(p)) return { tone: 'idle', text: 'Save to check it' };
    const u = usageOf(p);
    const err = app.state!.providerErrors[p];
    if (u.source === 'api') return err ? { tone: 'off', text: 'API key · not set up' } : { tone: 'good', text: 'API key · spend counted by Clauto' };
    if (err && u.source === 'none') return { tone: 'off', text: 'Not set up' };
    if (err) return { tone: 'warning', text: `Last check failed · read ${ago(u.updatedAt, app.now)}` };
    if (u.source === 'server') return { tone: 'good', text: `Connected · usage read ${ago(u.updatedAt, app.now)}` };
    if (u.source === 'local') return { tone: u.calibrated ? 'idle' : 'warning', text: u.calibrated ? 'Estimated · calibrated by you' : 'Estimated · not calibrated' };
    return { tone: 'off', text: 'No usage read yet' };
  }
  const reading = (p: Provider, kind: 'window' | 'week') => (usageOf(p).source === 'none' ? null : usageOf(p)[kind].usedPct);
  const currentOf = (p: Provider) => ({ window: { pct: reading(p, 'window'), label: 'now' }, week: { pct: reading(p, 'week'), label: 'now' } });
  /** For limits both accounts share, where usage is now: the fuller account's, named. */
  function fullest(kind: 'window' | 'week'): { pct: number | null; label: string } {
    const known = s.providers.flatMap((p) => (reading(p, kind) === null ? [] : [{ p, v: reading(p, kind)! }]));
    if (!known.length) return { pct: null, label: 'now' };
    const top = known.reduce((a, b) => (b.v > a.v ? b : a));
    return { pct: top.v, label: `${PROVIDER_SHORT[top.p]} now` };
  }
  // Shared limits plan their days from the first provider's weekly reset that is known.
  const sharedReset = $derived(s.providers.map((p) => usageOf(p).week.resetsAt).find((t) => t !== null) ?? null);

  // ---- which providers are added: Clauto checks, shows and runs only these ----------
  const addable = $derived(PROVIDERS.filter((p) => !s.providers.includes(p)));
  /** With one provider added there is nothing to choose between: no default, no tabs, no "same for both". */
  const solo = $derived(s.providers.length === 1 ? s.providers[0] : null);
  function addProvider(p: Provider) {
    s.providers = [...s.providers, p];
    if (!modelOptions[p]) void loadModels(p);
  }
  /** Its ladder, limits and API key stay saved, ready if it is added again. */
  function removeProvider(p: Provider) {
    if (s.providers.length < 2) return;
    s.providers = s.providers.filter((x) => x !== p);
    if (s.defaultProvider === p) s.defaultProvider = s.providers[0];
  }

  // Which provider's limits and models are open: what's on screen, not a setting. Always one that is added.
  let limitTab = $state<Provider>(app.state!.settings.providers[0]);
  let modelTab = $state<Provider>(app.state!.settings.providers[0]);
  $effect(() => {
    if (!s.providers.includes(limitTab)) limitTab = s.providers[0];
    if (!s.providers.includes(modelTab)) modelTab = s.providers[0];
  });
  /** Turning per-provider limits on starts Codex from its saved limits if it had its own, else from the shared ones; off puts them back as saved. */
  function setSplit(v: 'shared' | 'split') {
    const on = v === 'split';
    if (on === s.perProviderLimits) return;
    const from = !on || saved.perProviderLimits ? saved.codexLimits : s;
    s.codexLimits = { windowBudgetPct: from.windowBudgetPct, weeklyCapPct: from.weeklyCapPct, weeklyRamp: from.weeklyRamp, weeklyDays: [...from.weeklyDays] };
    const fromAgy = !on || saved.perProviderLimits ? saved.antigravityLimits : s;
    s.antigravityLimits = { windowBudgetPct: fromAgy.windowBudgetPct, weeklyCapPct: fromAgy.weeklyCapPct, weeklyRamp: fromAgy.weeklyRamp, weeklyDays: [...fromAgy.weeklyDays] };
    s.perProviderLimits = on;
  }
  // Which provider's window schedule is open, with a schedule each.
  let windowTab = $state<Provider>(app.state!.settings.providers[0]);
  $effect(() => {
    if (!s.providers.includes(windowTab)) windowTab = s.providers[0];
  });
  /** One schedule for every account, or one each: split, each starts as a copy of the shared one. */
  function setWindowSplit(v: 'shared' | 'split') {
    const on = v === 'split';
    if (on === s.perProviderWindowStart) return;
    if (on && !saved.perProviderWindowStart) {
      s.codexWindowStart = structuredClone($state.snapshot(s.windowStart));
      s.antigravityWindowStart = structuredClone($state.snapshot(s.windowStart));
    }
    s.perProviderWindowStart = on;
  }
  const windowShown = $derived(solo ?? (s.perProviderWindowStart ? windowTab : s.providers[0]));

  /** A provider's models, then any other name its ladder already uses, to choose its Icebox model from. */
  const withLadder = (options: ModelOption[], ladder: Rung[]): ModelOption[] => [
    ...options,
    ...[...new Set(ladder.map((r) => r.model))].filter((m) => !options.some((o) => o.id === m)).map((m) => ({ id: m, label: m })),
  ];
  const claudeOptions = $derived(modelOptions.claude?.models ?? []);
  const codexOptions = $derived(modelOptions.codex?.models.length ? modelOptions.codex.models : [{ id: 'default', label: 'Default' }]);
  // The strongest model on Codex's ladder that a tag can name ("default" is the CLI's own choice, not a name).
  const namedCodex = $derived(s.codexLadder.findLast((r) => r.model !== 'default')?.model ?? null);
  const antigravityOptions = $derived(modelOptions.antigravity?.models.length ? modelOptions.antigravity.models : [{ id: 'default', label: 'Default' }]);
  const namedAntigravity = $derived(s.antigravityLadder.findLast((r) => r.model !== 'default')?.model ?? null);
  const trusted = $derived(system?.trusted ?? true); // until /system answers, assume yes; the server has the last word (403)

  // ---- section nav: scrollspy + deep links ----------------------------------------
  let active = $state<string>(SECTIONS.some((x) => x.id === route.parts[1]) ? route.parts[1] : SECTIONS[0].id);
  let quiet = 0; // the spy pauses while a scroll we started is under way
  let deepFrame = 0;

  function scrollToSection(id: string, smooth: boolean) {
    const el = document.getElementById(`settings-${id}`);
    if (!el) return;
    quiet = performance.now() + (smooth ? 900 : 100);
    el.scrollIntoView({ behavior: smooth && !motion.reduced ? 'smooth' : 'auto', block: 'start' });
  }
  // A click in the section index: scroll there, and put the section in the address (silently: that's what we are already showing).
  function pick(id: string) {
    active = id;
    go(`/settings/${id}`, { replace: true, silent: true });
    scrollToSection(id, true);
  }
  // A link from elsewhere (the palette's "Settings: Limits", #/settings/limits): scroll there. route.nav counts every
  // navigation, so following the very address we are on still scrolls. The spy's silent address updates don't count.
  $effect(() => {
    void route.nav;
    untrack(() => {
      const id = route.parts[1];
      if (route.parts[0] !== 'settings' || !id || !sections.some((x) => x.id === id)) return;
      active = id;
      cancelAnimationFrame(deepFrame);
      deepFrame = requestAnimationFrame(() => scrollToSection(id, false));
    });
  });
  $effect(() => () => cancelAnimationFrame(deepFrame));

  let spyFrame = 0;
  function spy() {
    spyFrame = 0;
    if (performance.now() < quiet) return;
    const first = document.getElementById(`settings-${sections[0].id}`);
    // The section's own scroll margin, plus what the page keeps clear under the sticky top bar.
    const clear = (first ? parseFloat(getComputedStyle(first).scrollMarginTop) : 24) + (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0);
    const line = clear + 24;
    let cur: string = sections[0].id;
    for (const sec of sections) {
      const el = document.getElementById(`settings-${sec.id}`);
      if (el && el.getBoundingClientRect().top <= line) cur = sec.id;
    }
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = sections[sections.length - 1].id;
    if (cur !== active) {
      active = cur;
      // Keep the address on the section in view, so a reload or a copied link returns here (no scroll: we are there).
      go(`/settings/${cur}`, { replace: true, silent: true });
    }
  }
  const onscroll = () => {
    if (!spyFrame) spyFrame = requestAnimationFrame(spy);
  };
  $effect(() => () => cancelAnimationFrame(spyFrame));
</script>

<svelte:window {onscroll} />

<div class="page settings">
  <PageHeader title="Settings" subtitle={system ? `Stored locally in ${system.dataDir}.` : 'Stored locally on this computer.'} />

  <div class="layout">
    <SectionNav items={sections} {active} onselect={pick} />

    <div class="col">
      <!-- 0 · Mode -->
      <Section id="mode" icon="sliders" title="Mode" intro="How you use Clauto. Switch at any time: your projects, boards, branches and history stay as they are.">
        <Toggle
          bind:checked={s.simpleMode}
          label="Simple mode"
          hint={s.simpleMode
            ? 'You write every prompt yourself. Autopilot is off and hidden. Run a card from its board to give it a branch of its own, tested and committed, ready for Review & push. Usage, the 5-hour windows, alerts, Insights and the board all stay.'
            : 'Off: autopilot can work through each board’s This week on its own, within the limits you set. On: you prompt the AI yourself and keep everything else.'}
        />
        {#if s.simpleMode && !simple() && app.state?.autopilot.mode === 'working'}
          <p class="note mt">Autopilot finishes the card it is on, then stops.</p>
        {/if}
      </Section>

      <!-- 1 · Providers & billing -->
      <Section id="account" icon="user" title="Providers & billing" intro="Add the AI providers you use. Clauto only checks, shows and runs the ones added here, each through its CLI on this computer and on its own account and quota.">
        {#if !solo}
          <Field label="Default provider" for="default-provider" hint="New prompts start on it, and autopilot's Auto picks it when the accounts have about as much room left.">
            <div class="provider-select"><Select id="default-provider" label="Default provider" bind:value={s.defaultProvider} options={s.providers.map((p) => ({ value: p, label: PROVIDER_NAMES[p] }))} /></div>
          </Field>
        {/if}

        <div class="pcards">
          {#snippet head(p: Provider, title: string)}
            <div class="pc-head">
              <h3 class="sub" id="pc-{p}">{title}</h3>
              <span class="pc-status"><StatusDot tone={status(p).tone} size="sm" /><span>{status(p).text}</span></span>
              {#if !solo}
                <button type="button" class="btn btn-ghost btn-sm pc-remove" onclick={() => removeProvider(p)} aria-label={`Remove ${PROVIDER_SHORT[p]}`} use:tooltip={'Stop using it. Its settings and API key are kept if you add it again.'}>
                  <Icon name="minus" size={14} />Remove
                </button>
              {/if}
            </div>
          {/snippet}
          {#if s.providers.includes('claude')}
          <!-- Claude -->
          <section class="pcard" aria-labelledby="pc-claude">
            {@render head('claude', 'Claude')}
            <!-- The switch comes before the text that explains it: choosing changes only what is under the pointer's row. -->
            <div class="pc-row">
              <span class="fl">Billing</span>
              <Segmented options={[['subscription', 'Subscription'], ['api', 'API key']] as const} bind:value={s.billing} label="Claude billing" size="sm" />
            </div>
            <p class="note">
              {#if s.billing === 'api'}
                Runs still go through Claude Code, but bill an Anthropic API key per token instead of your plan. Plans have no say here, so the 5-hour and weekly limits become spending budgets you set.
              {:else}
                Runs use the Claude plan that <code class="t-mono">claude</code> is logged in to, within its 5-hour and weekly limits.
              {/if}
            </p>
            {#if s.billing === 'api'}
              <div class="stack pc-api" transition:slide={{ duration: dur(220) }}>
                <ApiBilling
                  provider="claude"
                  hint={app.state!.apiKeyHint}
                  trusted={!!system?.trusted}
                  saving={savingKey}
                  bind:windowUsd={s.apiWindowUsd}
                  bind:weekUsd={s.apiWeekUsd}
                  windowError={problemFor('usd-window')}
                  weekError={problemFor('usd-week')}
                  onsave={(k) => saveKey(k, 'claude')}
                  onremove={() => askRemoveKey('claude')}
                />
              </div>
            {/if}
          </section>
          {/if}

          {#if s.providers.includes('codex')}
          <!-- Codex -->
          <section class="pcard" aria-labelledby="pc-codex">
            {@render head('codex', 'Codex · ChatGPT')}
            {#if saved.providers.includes('codex') && app.state?.providerErrors.codex}<p class="note warnline"><Icon name="alert" size={14} />{app.state.providerErrors.codex}</p>{/if}
            <div class="pc-row">
              <span class="fl">Billing</span>
              <Segmented options={[['subscription', 'Subscription'], ['api', 'API key']] as const} bind:value={s.codexBilling} label="Codex billing" size="sm" />
            </div>
            <p class="note">
              {#if s.codexBilling === 'api'}
                Install the current Codex CLI with <code>npm install -g @openai/codex</code>. Runs go through Codex but bill an OpenAI API key per token instead of your ChatGPT plan, so the 5-hour and weekly limits become spending budgets you set. No <code>codex login</code> is needed.
              {:else}
                Install the current Codex CLI with <code>npm install -g @openai/codex</code>, then run <code>codex login</code> on this computer and sign in with ChatGPT. Clauto uses that login for Codex runs, and reads its quotas without spending any.
              {/if}
            </p>
            {#if s.codexBilling === 'api'}
              <div class="stack pc-api" transition:slide={{ duration: dur(220) }}>
                <ApiBilling
                  provider="codex"
                  hint={app.state!.codexApiKeyHint}
                  trusted={!!system?.trusted}
                  saving={savingKey}
                  bind:windowUsd={s.codexApiWindowUsd}
                  bind:weekUsd={s.codexApiWeekUsd}
                  windowError={problemFor('codex-usd-window')}
                  weekError={problemFor('codex-usd-week')}
                  onsave={(k) => saveKey(k, 'codex')}
                  onremove={() => askRemoveKey('codex')}
                />
              </div>
            {/if}
          </section>
          {/if}

          {#if s.providers.includes('antigravity')}
          <!-- Antigravity -->
          <section class="pcard" aria-labelledby="pc-antigravity">
            {@render head('antigravity', 'Antigravity · Google DeepMind')}
            {#if saved.providers.includes('antigravity') && app.state?.providerErrors.antigravity}<p class="note warnline"><Icon name="alert" size={14} />{app.state.providerErrors.antigravity}</p>{/if}
            <div class="pc-row">
              <span class="fl">Billing</span>
              <Segmented options={[['subscription', 'Subscription'], ['api', 'API key']] as const} bind:value={s.antigravityBilling} label="Antigravity billing" size="sm" />
            </div>
            <p class="note">
              {#if s.antigravityBilling === 'api'}
                Runs go through the Antigravity CLI (<code>agy</code>) and bill a Gemini API key per token instead of your plan, so the 5-hour and weekly limits become spending budgets you set.
              {:else}
                Sign in with <code>agy auth login</code> on this computer. Clauto uses that login for Antigravity runs, and reads your quota without spending any.
              {/if}
            </p>
            {#if s.antigravityBilling === 'api'}
              <div class="stack pc-api" transition:slide={{ duration: dur(220) }}>
                <ApiBilling
                  provider="antigravity"
                  hint={app.state!.antigravityApiKeyHint}
                  trusted={!!system?.trusted}
                  saving={savingKey}
                  bind:windowUsd={s.antigravityApiWindowUsd}
                  bind:weekUsd={s.antigravityApiWeekUsd}
                  windowError={problemFor('antigravity-usd-window')}
                  weekError={problemFor('antigravity-usd-week')}
                  onsave={(k) => saveKey(k, 'antigravity')}
                  onremove={() => askRemoveKey('antigravity')}
                />
              </div>
            {/if}
          </section>
          {/if}
        </div>

        {#if addable.length}
          <div class="zone">
            <h3 class="sub">Add a provider</h3>
            <ul class="padd">
              {#each addable as p (p)}
                <li class="padd-row">
                  <div class="padd-text">
                    <span class="padd-name">{PROVIDER_NAMES[p]}</span>
                    <span class="note">{PROVIDER_INFO[p].blurb}{#if system}{system.installed.includes(p) ? ' Found on this computer.' : ' Not found on this computer yet.'}{/if}</span>
                  </div>
                  <button type="button" class="btn btn-secondary btn-sm" onclick={() => addProvider(p)} aria-label={`Add ${PROVIDER_SHORT[p]}`}><Icon name="plus" size={14} />Add</button>
                </li>
              {/each}
            </ul>
          </div>
        {/if}
      </Section>

      {#if !simple()}
      <!-- 2 · Autopilot limits -->
      <Section id="limits" icon="sliders" title="Autopilot limits" intro={solo ? 'How much of your account autopilot may use.' : 'How much of each account autopilot may use. Each account is measured against its own quota; a paired card waits until both have room.'}>
        {#if solo}
          <!-- One account: its own limits, which are the shared ones unless Codex has its own. -->
          {#if solo === 'antigravity' && s.perProviderLimits}
            <LimitsEditor bind:limits={s.antigravityLimits} id="lim-antigravity" windowName="5-hour window" current={currentOf('antigravity')} weekReset={usageOf('antigravity').week.resetsAt} />
          {:else if solo === 'codex' && s.perProviderLimits}
            <LimitsEditor bind:limits={s.codexLimits} id="lim-codex" windowName="usage window" current={currentOf('codex')} weekReset={usageOf('codex').week.resetsAt} />
          {:else}
            <LimitsEditor bind:limits={s} id="lim" windowName={PROVIDER_INFO[solo].windowName.toLowerCase()} current={currentOf(solo)} weekReset={usageOf(solo).week.resetsAt} />
          {/if}
        {:else}
        <!-- The switch before the line that explains it: on a phone the line wraps under it, so a longer or shorter line
             never moves the switch. -->
        <div class="row-between">
          <Segmented options={[['shared', 'Same for all'], ['split', 'Per provider']] as const} value={s.perProviderLimits ? 'split' : 'shared'} label="Autopilot limits" onchange={setSplit} />
          <p class="note">
            {#if s.perProviderLimits}
              Each account has limits of its own.
            {:else}
              The same limits apply to each account on its own.
            {/if}
          </p>
        </div>
        {#if s.perProviderLimits}
          <div class="ptabs" transition:slide={{ duration: dur(220) }}>
            <Segmented options={s.providers.map((p) => [p, PROVIDER_SHORT[p]] as const)} bind:value={limitTab} label="Limits of" size="sm" />
          </div>
          {#if limitTab === 'claude'}
            <LimitsEditor bind:limits={s} id="lim-claude" windowName="5-hour window" current={currentOf('claude')} weekReset={usageOf('claude').week.resetsAt} />
          {:else if limitTab === 'antigravity'}
            <LimitsEditor bind:limits={s.antigravityLimits} id="lim-antigravity" windowName="5-hour window" current={currentOf('antigravity')} weekReset={usageOf('antigravity').week.resetsAt} />
          {:else}
            <LimitsEditor bind:limits={s.codexLimits} id="lim-codex" windowName="usage window" current={currentOf('codex')} weekReset={usageOf('codex').week.resetsAt} />
          {/if}
        {:else}
          <LimitsEditor bind:limits={s} id="lim" windowName="usage window" current={{ window: fullest('window'), week: fullest('week') }} weekReset={sharedReset} />
        {/if}
        {/if}
        <div class="zone tight">
          <Toggle bind:checked={s.resumeOnWeeklyReset} label="Resume automatically after the weekly reset" hint={solo ? 'Off: a reached cap waits for you.' : 'For every account. Off: a reached cap waits for you.'} />
        </div>
      </Section>

      {/if}

      <!-- 2b · 5-hour windows -->
      <Section id="windows" icon="refresh" title="5-hour windows" intro="A window starts with the first message after the last one ended. Clauto can start them for you: right after each reset, or when your day needs them, like 3 hours left when you get to work and a new window when you get home.">
        {#if !solo}
          <div class="row-between">
            <Segmented options={[['shared', 'Same for all'], ['split', 'Per provider']] as const} value={s.perProviderWindowStart ? 'split' : 'shared'} label="Window schedules" onchange={setWindowSplit} />
            <p class="note">{s.perProviderWindowStart ? 'Each account keeps a schedule of its own.' : 'Every account keeps the same schedule, each on its own clock.'}</p>
          </div>
          {#if s.perProviderWindowStart}
            <div class="ptabs" transition:slide={{ duration: dur(220) }}>
              <Segmented options={s.providers.map((p) => [p, PROVIDER_SHORT[p]] as const)} bind:value={windowTab} label="Schedule of" size="sm" />
            </div>
          {/if}
        {/if}
        <div class="mt">
          {#if s.perProviderWindowStart && windowShown === 'codex'}
            <WindowSchedule bind:schedule={s.codexWindowStart} bind:hold={s.windowStartHold} provider="codex" usage={usageOf('codex')} now={app.now} id="ws-codex" />
          {:else if s.perProviderWindowStart && windowShown === 'antigravity'}
            <WindowSchedule bind:schedule={s.antigravityWindowStart} bind:hold={s.windowStartHold} provider="antigravity" usage={usageOf('antigravity')} now={app.now} id="ws-antigravity" />
          {:else}
            <WindowSchedule bind:schedule={s.windowStart} bind:hold={s.windowStartHold} provider={windowShown} usage={usageOf(windowShown)} now={app.now} id="ws" />
          {/if}
        </div>
      </Section>

      {#if !simple()}
      <!-- 3 · Active hours -->
      <Section id="schedule" icon="clock" title="Active hours" intro="Only run autopilot during these hours, e.g. overnight.">
        <Toggle bind:checked={s.activeHours.enabled} label="Limit autopilot to these hours" />
        <div class="hours" class:off={!s.activeHours.enabled}>
          <div class="clockbox">
            <HoursClock bind:start={s.activeHours.start} bind:end={s.activeHours.end} disabled={!s.activeHours.enabled} />
            <p class="note center">Drag the handles or use the arrow keys · 15-minute steps</p>
          </div>
          <div class="times">
            <Field label="Start" for="hours-start" error={problemFor('hours-start')}>
              <input id="hours-start" class="input tabular" type="time" step="900" value={s.activeHours.start} disabled={!s.activeHours.enabled} oninput={(e) => editTime('start', e.currentTarget.value)} />
            </Field>
            <Field label="End" for="hours-end" error={problemFor('hours-end')}>
              <input id="hours-end" class="input tabular" type="time" step="900" value={s.activeHours.end} disabled={!s.activeHours.enabled} oninput={(e) => editTime('end', e.currentTarget.value)} />
            </Field>
          </div>
        </div>
        {#if s.activeHours.enabled && s.activeHours.start === s.activeHours.end}
          <p class="note mt">The same start and end means autopilot may run at any hour.</p>
        {/if}
      </Section>

      {/if}

      <!-- 4 · Models -->
      <Section id="models" icon="sparkle" title="Models" intro="Each provider has its own ladder of models and efforts, cheapest first. The dial and autopilot pick from the ladder of the provider a prompt or card runs on.">
        {#if !solo}
          <div class="ptabs first">
            <Segmented options={s.providers.map((p) => [p, `${PROVIDER_SHORT[p]} · ${(p === 'claude' ? s.ladder : p === 'codex' ? s.codexLadder : s.antigravityLadder).length} steps`] as const)} bind:value={modelTab} label="Models of" size="sm" />
          </div>
        {/if}
        {#if modelTab === 'antigravity'}
          <h3 class="sub">Antigravity ladder</h3>
          <p class="note">The models are the ones Antigravity lists for your account; “Default” is whichever the Antigravity CLI runs when none is named.
            {#if namedAntigravity}A card can pick a model on this ladder with a tag like <code>#{namedAntigravity} high</code>.{:else}Add the models you want here, and a card can pick one with a tag like <code>#model-name high</code>.{/if}</p>
          {#if loadingModels.antigravity && !modelOptions.antigravity}
            <p class="note mt loadline" role="status"><Spinner size={14} />Asking Antigravity which models your account has…</p>
          {:else if modelOptions.antigravity?.error}
            <p class="note warnline mt" role="status">
              <Icon name="alert" size={14} />Couldn't read Antigravity's models: {modelOptions.antigravity.error} Choose “Other model…” to type a name.
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => loadModels('antigravity', true)} disabled={loadingModels.antigravity} aria-busy={loadingModels.antigravity || undefined}>Retry</button>
            </p>
          {/if}
          <div class="mt"><ModelLadder bind:ladder={s.antigravityLadder} options={antigravityOptions} efforts={EFFORTS} name="Antigravity" /></div>
          {#if !simple()}
          <div class="zone">
            <h3 class="sub">Autopilot's range on Antigravity</h3>
            <p class="note">The weakest and strongest model and effort autopilot may pick for a card on Antigravity on its own, retries and reviews included. A card's tag and a project's pinned model run as written.</p>
            <div class="mt"><ModelRange bind:range={s.antigravityRange} ladder={s.antigravityLadder} efforts={EFFORTS} name="Antigravity" /></div>
          </div>
          <div class="zone">
            <h3 class="sub">Icebox ideas on Antigravity</h3>
            <p class="note">When the card about to start runs on Antigravity, its project's Icebox ideas come from this model and effort.</p>
            <div class="mt"><RungPicker bind:rung={s.antigravityIdeas} id="idea-antigravity" options={withLadder(antigravityOptions, s.antigravityLadder)} efforts={EFFORTS} label="Icebox ideas on Antigravity" /></div>
          </div>
          {/if}
        {:else if modelTab === 'claude'}
          <h3 class="sub">Claude ladder</h3>
          <p class="note">Low picks from the start, Max from the end, and how big the prompt or card looks moves the pick within that band. A card can name any Claude model with a tag like <code>#opus max</code>.</p>
          {#if modelOptions.claude?.error}
            <p class="note warnline mt" role="status">
              <Icon name="alert" size={14} />Couldn't load the list of models ({modelOptions.claude.error}). Choose “Other model…” to type a name.
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => loadModels('claude')} disabled={loadingModels.claude} aria-busy={loadingModels.claude || undefined}>Retry</button>
            </p>
          {/if}
          <div class="mt"><ModelLadder bind:ladder={s.ladder} options={claudeOptions} efforts={EFFORTS} name="Claude" /></div>
          {#if !simple()}
          <div class="zone">
            <h3 class="sub">Autopilot's range on Claude</h3>
            <p class="note">The weakest and strongest model and effort autopilot may pick for a card on its own, retries and reviews included. Each card still gets the cheapest pick that fits it, so a rename stays near the left end. A card's tag and a project's pinned model run as written.</p>
            <div class="mt"><ModelRange bind:range={s.range} ladder={s.ladder} efforts={EFFORTS} name="Claude" /></div>
          </div>
          <div class="zone">
            <h3 class="sub">Icebox ideas on Claude</h3>
            <p class="note">Before a card starts, autopilot tops each project's Icebox up to 5 ideas of its own, on the account the card runs on. On Claude these runs always use this model and effort.</p>
            <div class="mt"><RungPicker bind:rung={s.ideas} id="idea-claude" options={withLadder(claudeOptions, s.ladder)} efforts={EFFORTS} label="Icebox ideas on Claude" /></div>
          </div>
          {/if}
        {:else}
          <h3 class="sub">Codex ladder</h3>
          <p class="note">The models are the ones Codex lists for your account; “Default” is whichever the Codex CLI runs when none is named. Clauto runs Codex at efforts up to xhigh, so Max on the dial runs as xhigh.
            {#if namedCodex}A card can pick a model on this ladder with a tag like <code>#{namedCodex} high</code>.{:else}Add the models you want here, and a card can pick one with a tag like <code>#model-name high</code>.{/if}</p>
          {#if loadingModels.codex && !modelOptions.codex}
            <p class="note mt loadline" role="status"><Spinner size={14} />Asking Codex which models your account has…</p>
          {:else if modelOptions.codex?.error}
            <p class="note warnline mt" role="status">
              <Icon name="alert" size={14} />Couldn't read Codex's models: {modelOptions.codex.error} Choose “Other model…” to type a name.
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => loadModels('codex', true)} disabled={loadingModels.codex} aria-busy={loadingModels.codex || undefined}>Retry</button>
            </p>
          {/if}
          <div class="mt"><ModelLadder bind:ladder={s.codexLadder} options={codexOptions} efforts={CODEX_EFFORTS} name="Codex" /></div>
          {#if !simple()}
          <div class="zone">
            <h3 class="sub">Autopilot's range on Codex</h3>
            <p class="note">The weakest and strongest model and effort autopilot may pick for a card on Codex on its own, retries and reviews included. A card's tag and a project's pinned model run as written.</p>
            <div class="mt"><ModelRange bind:range={s.codexRange} ladder={s.codexLadder} efforts={CODEX_EFFORTS} name="Codex" /></div>
          </div>
          <div class="zone">
            <h3 class="sub">Icebox ideas on Codex</h3>
            <p class="note">When the card about to start runs on Codex, its project's Icebox ideas come from this model and effort.</p>
            <div class="mt"><RungPicker bind:rung={s.codexIdeas} id="idea-codex" options={withLadder(codexOptions, s.codexLadder)} efforts={CODEX_EFFORTS} label="Icebox ideas on Codex" /></div>
          </div>
          {/if}
        {/if}
        <div class="zone">
          <h3 class="sub">{solo ? 'Every prompt' : 'For every provider'}</h3>
          <div class="mt">
            <Field label="Note added to Low prompts" for="economy-note" hint="Appended to prompts sent in the Low region of the dial, and to autopilot cards on Fast or Fastest, whichever provider runs them.">
              <textarea id="economy-note" class="input" rows="3" bind:value={s.economyNote}></textarea>
            </Field>
          </div>
        </div>
      </Section>

      {#if !simple()}
      <!-- 5 · Smart picks -->
      <Section id="picks" icon="activity" title="Smart picks" intro="How autopilot sizes up each card and spends your usage, on whichever provider runs it. A card's tag (#opus max) and a project's pinned model always win.">
        <div class="toggles">
          <Toggle bind:checked={s.calibrate} label="Learn from outcomes" hint="Move picks for each size of card up or down by how recent cards of that size turned out: blocked, retried, sent back, or clean." />
          <Toggle bind:checked={s.escalate} label="Retry on a stronger option" hint="When a run errors or tests fail, retry on the next stronger model or effort, within what Auto would spend on the card." />
          <Toggle bind:checked={s.selfCheck} label="Check its own work" hint="Check the whole card and fix missed requirements before accepting it, including on Fast and after test repairs. Costs an extra run; a failed check retries instead of counting as reviewed. Paired cards use the other provider's review." />
          <Toggle bind:checked={s.pacing} label="Pace by the week" hint="Lean each card's effort a step up when its account's week is heading well short of its cap, or a step down when it is heading past it." />
        </div>
        <Field label="Run ahead" for="lookahead" hint="When the top card needs more than is left of the window budget, how many cards behind it autopilot may look at to start one that fits. Off keeps strict top-first order.">
          <div class="lookahead"><Select id="lookahead" label="Run ahead" bind:value={s.lookahead} options={[{value: 0, label: 'Off'}, {value: 1, label: '1 card'}, {value: 2, label: '2 cards'}, {value: 3, label: '3 cards'}]} /></div>
        </Field>
      </Section>

      {/if}

      <!-- 6 · Usage data -->
      <Section id="usage-data" icon="chart" title="Usage data" intro="Where each account's usage numbers come from.">
        {#if s.providers.includes('claude')}
        <h3 class="sub">Claude</h3>
        {#if usageOf('claude').source === 'api'}
          <p class="note">With an API key Clauto adds up what each run costs, so there's nothing to calibrate.</p>
          <p class="spend tabular">
            <strong>${usageOf('claude').spentUsd?.window.toFixed(2) ?? '0.00'}</strong> this 5-hour window · <strong>${usageOf('claude').spentUsd?.week.toFixed(2) ?? '0.00'}</strong> this week
          </p>
        {:else}
          <p class="status"><StatusDot tone={status('claude').tone} /> <span>{status('claude').text}</span></p>
          <p class="note">Clauto reads your real 5-hour and weekly percentages from Claude every few minutes and after every run. Until it can, it counts usage itself; enter what Claude's own usage screen shows to calibrate it.</p>
          <form class="calib" onsubmit={(e) => { e.preventDefault(); void calibrate(); }}>
            <Field label="5-hour window now" for="calib-window">
              <div class="input-group"><input id="calib-window" class="input tabular" type="number" inputmode="decimal" min="0" max="100" bind:value={calib.window} /><span class="input-adorn" aria-hidden="true">%</span></div>
            </Field>
            <Field label="Week now" for="calib-week">
              <div class="input-group"><input id="calib-week" class="input tabular" type="number" inputmode="decimal" min="0" max="100" bind:value={calib.week} /><span class="input-adorn" aria-hidden="true">%</span></div>
            </Field>
            <div class="calib-actions">
              <button class="btn btn-secondary" type="submit" disabled={!given(calib.window) && !given(calib.week)}>Calibrate</button>
              <button class="btn btn-ghost" type="button" onclick={() => refreshUsage('claude')} disabled={pending.usage} aria-busy={pending.usage || undefined}>
                {#if pending.usage}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}Check now
              </button>
            </div>
          </form>
        {/if}
        {/if}
        {#if s.providers.includes('codex')}
        <div class={s.providers.includes('claude') ? 'zone' : ''}>
          <h3 class="sub">Codex</h3>
          {#if usageOf('codex').source === 'api'}
            <p class="note">With an API key Clauto adds up what each run's tokens cost at list prices, so there's nothing to calibrate.</p>
            <p class="spend tabular">
              <strong>${usageOf('codex').spentUsd?.window.toFixed(2) ?? '0.00'}</strong> this 5-hour window · <strong>${usageOf('codex').spentUsd?.week.toFixed(2) ?? '0.00'}</strong> this week
            </p>
          {:else}
            <p class="status"><StatusDot tone={status('codex').tone} /> <span>{status('codex').text}</span></p>
            <p class="note">Codex reports its window and weekly quotas through the official <code>codex app-server</code>, read every five minutes and after each run without spending any, so there's nothing to calibrate. Clauto learns what Codex's tokens cost in quota from your runs.</p>
            <button type="button" class="btn btn-ghost btn-sm mt" onclick={() => refreshUsage('codex')} disabled={pending.usage} aria-busy={pending.usage || undefined}>
              {#if pending.usage}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}Check now
            </button>
          {/if}
        </div>
        {/if}
        {#if s.providers.includes('antigravity')}
        <div class={s.providers.includes('claude') || s.providers.includes('codex') ? 'zone' : ''}>
          <h3 class="sub">Antigravity</h3>
          {#if usageOf('antigravity').source === 'api'}
            <p class="note">With an API key Clauto adds up what each run's tokens cost at list prices, so there's nothing to calibrate.</p>
            <p class="spend tabular">
              <strong>${usageOf('antigravity').spentUsd?.window.toFixed(2) ?? '0.00'}</strong> this 5-hour window · <strong>${usageOf('antigravity').spentUsd?.week.toFixed(2) ?? '0.00'}</strong> this week
            </p>
          {:else}
            <p class="status"><StatusDot tone={status('antigravity').tone} /> <span>{status('antigravity').text}</span></p>
            <p class="note">Antigravity reports its quota through <code>agy usage</code>, read every five minutes and after each run without spending any, so there's nothing to calibrate. Clauto learns what Antigravity's tokens cost in quota from your runs.</p>
            <button type="button" class="btn btn-ghost btn-sm mt" onclick={() => refreshUsage('antigravity')} disabled={pending.usage} aria-busy={pending.usage || undefined}>
              {#if pending.usage}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}Check now
            </button>
          {/if}
        </div>
        {/if}
      </Section>

      <!-- 7 · Notifications -->
      <Section id="notifications" icon="bell" title="Notifications">
        <h3 class="sub">Where they go</h3>
        <div class="toggles">
          <Toggle bind:checked={s.notifications.desktop} label="This computer" hint="A desktop notification from Clauto, even with no window open." />
        </div>
        <div class="zone browser">
          <div class="b-text">
            <p class="b-title">Live status on this device</p>
            <p class="note">
              {#if live === 'needs-https'}{#if install.secureUrl}Needs the secure address. <a class="link" href={install.secureUrl}>Open Clauto there</a>, install it, and turn this on in the installed app.{:else}Needs the secure address. Set up <strong>Phone app</strong> under Access below, then open Clauto there and install it.{/if}
              {:else if live === 'unsupported'}This browser can't show it. On Android, open Clauto in Chrome and add it to your home screen.
              {:else if live === 'dev'}Not under the dev server: the service worker that draws it only runs in a build.
              {:else if live === 'denied'}Notifications are blocked. Allow them for this site in your browser's settings.
              {:else}One notification that stays up to date: average usage and autopilot's state, and every account's usage with when it resets when you expand it. Pause or start autopilot from its buttons. The events switched on below show on it and buzz once.{/if}
            </p>
          </div>
          {#if live === 'on'}
            <div class="live-on">
              <span class="tag tag-good"><Icon name="check" size={12} />On</span>
              <button class="btn btn-ghost btn-sm" disabled={liveBusy} aria-busy={liveBusy || undefined} onclick={() => setLive(false)}>Turn off</button>
            </div>
          {:else if live === 'off'}
            <button class="btn btn-secondary btn-sm" disabled={liveBusy} aria-busy={liveBusy || undefined} onclick={() => setLive(true)}>
              {#if liveBusy}<Spinner size={14} />{/if}Show live status here
            </button>
          {/if}
        </div>
        <div class="zone">
          <UrlNotify {trusted} tailnetAddress={system?.addresses.find((a) => a.tailnet && /^\d+\.\d+\.\d+\.\d+$/.test(a.address))?.address ?? null} />
        </div>
        <div class="zone browser">
          <div class="b-text">
            <p class="b-title">This browser</p>
            <p class="note">
              {#if notifPerm === 'granted'}Shows notifications while Clauto is in the background.
              {:else if notifPerm === 'unsupported'}This browser can't show notifications.
              {:else if notifPerm === 'denied'}Blocked. Allow notifications for this site in your browser's settings.
              {:else}Get notified here too, not only on the PC running Clauto.{/if}
            </p>
          </div>
          {#if notifPerm === 'granted'}
            <span class="tag tag-good"><Icon name="check" size={12} />On</span>
          {:else if notifPerm === 'default'}
            <button class="btn btn-secondary btn-sm" onclick={askNotify}>Also notify on this device</button>
          {/if}
        </div>

        <div class="zone">
          <h3 class="sub">What they're about</h3>
          <p class="note">Each one goes everywhere above that's on. Opening a terminal from another device is always sent.</p>
          <div class="toggles mt">
            <Toggle bind:checked={s.notifications.testing} label="Card ready in Testing" hint="What it did, its commits and what it used." />
            <Toggle bind:checked={s.notifications.done} label="Card moved to Done" />
            <Toggle bind:checked={s.notifications.blocked} label="Card moved to Blocked" hint="Why it stopped, so you can answer from your phone." />
            <Toggle bind:checked={s.notifications.limits} label="Limits reached or reset" />
            <Toggle bind:checked={s.notifications.errors} label="Errors" />
            <Toggle bind:checked={s.notifications.info} label="Smaller news" hint="Merges and pushes finished, new Icebox ideas, a provider back, a task resuming." />
            <UsageAlerts bind:on={s.notifications.usage} bind:alerts={s.usageAlerts} />
          </div>
        </div>
      </Section>

      <!-- 8 · Access -->
      <Section id="access" icon="lock" title="Access from other devices" intro="This computer and your Tailscale tailnet get in without a PIN. Other devices on your LAN enter the PIN once.">
        <PhoneApp {trusted} />
        <TerminalAccess />
        {#if systemError && !system}
          <ErrorState compact title="Couldn't load the addresses" description={systemError} onretry={loadSystem} retrying={loadingSystem} />
        {/if}
        {#if system}
          <div class="zone">
            <ul class="addrs">
              <li><span class="url">http://localhost:{system.port}</span><span class="tag">this computer</span><CopyButton text="http://localhost:{system.port}" label="Copy address" /></li>
              {#each system.addresses as a}
                <li>
                  <span class="url">http://{a.address}:{system.port}</span>
                  <span class="tag" class:tag-good={a.tailnet}>{a.tailnet ? 'tailnet · no PIN' : 'LAN · PIN'}</span>
                  <CopyButton text="http://{a.address}:{system.port}" label="Copy address" />
                </li>
              {/each}
            </ul>
          </div>
        {/if}
        <div class="zone">
          {#if system?.trusted}
            <Field label="PIN" for="pin-input" hint="6–12 digits. Changing it signs out every LAN device.">
              <form class="inline" onsubmit={(e) => { e.preventDefault(); askPin(); }}>
                <!-- Masked like a password, but numeric and one-time-code shaped so browsers don't offer to save it. -->
                <input id="pin-input" class="input tabular pin" type="password" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder={app.state!.pinSet ? 'New PIN' : 'Set a PIN'} bind:value={pin} />
                <button class="btn btn-secondary" type="submit" disabled={!pinOk}>{app.state!.pinSet ? 'Change PIN' : 'Set PIN'}</button>
              </form>
            </Field>
          {:else if system}
            <p class="fl">PIN</p>
            <p class="note mt-1">The PIN can only be changed from this computer or your tailnet.</p>
          {/if}
        </div>
      </Section>

      <!-- 9 · Running 24/7 -->
      <Section id="service" icon="bolt" title="Running 24/7">
        {#if systemError && !system}
          <ErrorState compact title="Couldn't load the service status" description={systemError} onretry={loadSystem} retrying={loadingSystem} />
        {/if}
        {#if !system || system.service.bootSupported}
          <Toggle bind:checked={s.startOnBoot} label="Start on boot" hint="Starts before you log in (systemd lingering). Without it, Clauto starts when you log in." disabled={!system?.serviceInstalled} />
        {/if}
        {#if system && !system.serviceInstalled}
          <div class="zone">
            <p class="note">Install once so Clauto keeps running with no window open, and shows up in your app launcher:</p>
            <div class="cmd"><code>{system.service.installCommand}</code><CopyButton text={system.service.installCommand} label="Copy command" /></div>
          </div>
        {:else if system}
          <p class="svc"><span class="ok"><Icon name="circle-check" size={16} /></span>{system.service.description}</p>
        {/if}
        <!-- Like the desktop widget switch, only on the computer Clauto runs on. -->
        {#if win && app.state?.widget}
          <div class="zone">
            <div class="row-between">
              <span class="b-title" id="appwin-l">Clauto's window</span>
              {#if win.kind !== 'app'}
                <Segmented options={[['own', 'Its own window'], ['browser', 'A browser app window']] as const} bind:value={s.appWindow} label="Clauto's window" size="sm" />
              {/if}
            </div>
            {#if win.kind === 'app'}
              <p class="note">The Clauto desktop app owns the window.</p>
            {:else if s.appWindow === 'own' && !win.runtime}
              <p class="note">A window of its own needs Clauto's desktop runtime (about 100 MB, the same one the desktop widget uses).</p>
              <button type="button" class="btn btn-secondary btn-sm" disabled={win.installing || installingWin} aria-busy={win.installing || installingWin || undefined} onclick={installRuntime}>
                {#if win.installing || installingWin}<Spinner size={14} />Installing…{:else}Install{/if}
              </button>
            {/if}
            <p class="note">Opening Clauto again always brings this one window forward.</p>
          </div>
          <Toggle
            bind:checked={s.widgetOled}
            label="Protect an OLED screen"
            hint="Keeps the desktop widget from burning in: black instead of grey, dimmed a minute after you last used it, and gone while you're away from the computer."
          />
        {/if}
      </Section>

      <!-- 10 · Appearance -->
      <Section id="appearance" icon="sun" title="Appearance" intro="This device only. Applies immediately.">
        <div class="row-between">
          <span class="b-title" id="theme-l">Theme</span>
          <Segmented options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const} value={theme.pref} label="Theme" onchange={(t: Theme) => setTheme(t)} />
        </div>
        <div class="zone row-between">
          <p class="note">Drafts, the dial, the last project and list filters are remembered in this browser.</p>
          <button class="btn btn-secondary btn-sm" onclick={() => (prefsOpen = true)}>Clear saved drafts &amp; UI preferences</button>
        </div>
      </Section>

      <!-- 11 · Accessibility -->
      <Section id="accessibility" icon="accessibility" title="Accessibility" intro="This device only. Applies immediately.">
        <div class="arow">
          <div class="atext">
            <span class="b-title">Motion</span>
            <p class="hint">System follows your device. Reduce stops sliding and fading; Full keeps animation even if your device asks for less.</p>
          </div>
          <Segmented options={[['system', 'System'], ['reduce', 'Reduce'], ['full', 'Full']] as const} bind:value={a11y.motion} label="Motion" />
        </div>
        <div class="arow">
          <div class="atext">
            <span class="b-title">Text size</span>
            <p class="hint">Makes the text across Clauto smaller or larger. 100% is the default.</p>
          </div>
          <Segmented options={SIZES} value={String(a11y.textSize) as SizeKey} label="Text size" onchange={(v) => (a11y.textSize = Number(v) as TextSize)} />
        </div>
        <div class="arow">
          <div class="atext">
            <span class="b-title">Contrast</span>
            <p class="hint">More makes text darker, borders and focus rings stronger, and bars solid. System follows your device.</p>
          </div>
          <Segmented options={[['system', 'System'], ['more', 'More']] as const} bind:value={a11y.contrast} label="Contrast" />
        </div>
        <div class="arow">
          <div class="atext">
            <span class="b-title">Status colors</span>
            <p class="hint">Color-blind safe shows good as blue and trouble as orange, and adds a shape to each status dot.</p>
          </div>
          <Segmented options={[['default', 'Default'], ['cvd', 'Color-blind safe']] as const} bind:value={a11y.palette} label="Status colors" />
        </div>
        <div class="arow">
          <div class="atext">
            <span class="b-title">Notification time</span>
            <p class="hint">How long a message stays on screen. Hovering or focusing it always holds it, and it can always be closed.</p>
          </div>
          <Segmented options={[['normal', 'Normal'], ['long', 'Longer'], ['sticky', 'Until closed']] as const} bind:value={a11y.notifyTime} label="Notification time" />
        </div>
        <div class="zone tight">
          <Toggle
            bind:checked={a11y.singleKeys}
            label="Single-key shortcuts"
            hint="/ for a new prompt, ? for help, and g then a letter to go to a page. Turn off if a stray key press gets in your way (voice control, switch access). Shortcuts with Ctrl, Alt or ⌘ keep working."
          />
        </div>
        <div class="zone row-between">
          <p class="note">These settings stay on this device and aren't part of the form above.</p>
          <button type="button" class="btn btn-secondary btn-sm" onclick={resetAccessibility} disabled={!a11yChanged()}>Reset accessibility settings</button>
        </div>
      </Section>

      <!-- 12 · Privacy & data -->
      <Section
        id="privacy"
        icon="shield"
        title="Privacy & data"
        intro="Everything Clauto stores stays on this computer. Nothing is sent to us. Only your prompts and cards leave it, for the AI tools you chose."
      >
        <div class="mt">
          <Field
            label="Keep run contents and board history for"
            for="retention"
            hint="Once a day, Clauto clears the prompt, reply and log of runs older than this, and deletes older card moves. It keeps the numbers its estimates learn from. Saved with the other settings."
          >
            <div class="retention"><Select id="retention" label="Keep run contents and board history for" bind:value={s.retentionDays} options={RETENTION.map(([value, label]) => ({value, label}))} /></div>
          </Field>
        </div>

        <div class="zone">
          <h3 class="sub">Export</h3>
          <p class="note">A JSON file with your settings, projects, runs, tasks and board history. Secrets (your PIN, API keys and login tokens) are never in it. Run logs can be large and list the files and commands the AI used.</p>
          <div class="btnrow">
            <a class="btn btn-secondary" href="/api/export" download><Icon name="download" size={16} />Export data</a>
            <a class="btn btn-secondary" href="/api/export?logs=1" download><Icon name="download" size={16} />Export with run logs</a>
          </div>
        </div>

        <div class="zone">
          <h3 class="sub" id="clear-h">Clear data</h3>
          {#if trusted}
            <p class="note">Deletes from this computer, and can't be undone. Each button shows what it will delete before it does anything.</p>
          {:else}
            <p class="note warnline"><Icon name="lock" size={14} />Clearing data works only from this computer or your tailnet.</p>
          {/if}
          <ul class="crows" aria-labelledby="clear-h">
            {#each Object.entries(CLEAR) as [scope, c] (scope)}
              <li class="crow">
                <div class="atext">
                  <span class="b-title">{c.name}</span>
                  <p class="hint">{c.blurb}</p>
                </div>
                <button type="button" class="btn btn-danger btn-sm" disabled={!trusted} onclick={() => askClear(scope as Scope)} aria-label="Clear {c.name.toLowerCase()}…">Clear…</button>
              </li>
            {/each}
          </ul>
          <p class="note mt">Deleting here does not delete what Anthropic or OpenAI already received. Use their own controls for that.</p>
        </div>

        <div class="zone row-between">
          <p class="note">What leaves this computer, what is stored here, and how to delete it: the full policy.</p>
          <a class="btn btn-secondary btn-sm" href="#/privacy"><Icon name="shield" size={16} />Privacy policy</a>
        </div>
      </Section>

      <!-- 13 · About -->
      <Section id="about" icon="info" title="About">
        <div class="about-head">
          <BrandMark size={40} />
          <div>
            <p class="b-title">Clauto</p>
            <p class="note">Version {app.state!.version}</p>
          </div>
        </div>
        <!-- Clauto checks by itself when it starts and when the app opens; this checks again, or installs what it found. -->
        <div class="about-update"><UpdateButton card /></div>
        <!-- Only the installed app chooses: a Git checkout follows its branch, main for the installer's. -->
        {#if app.state!.update.channels}
          <div class="about-beta">
            <Toggle
              bind:checked={s.betaUpdates}
              label="Beta updates"
              hint={s.betaUpdates
                ? 'Updates to betas built from the main branch too: the newest changes, tested less than a release.'
                : 'Off: releases only. Leaving the betas, Clauto stays on its beta until a newer release is out.'}
            />
          </div>
        {/if}
        <ul class="alinks">
          <li>
            <a href="https://github.com/qwzynx/Clauto/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">
              <Icon name="file-text" size={16} /><span class="al-t"><span class="al-n">License</span><span class="al-d">All rights reserved · free for personal use</span></span><Icon name="external" size={14} /><span class="sr-only">(opens in a new tab)</span>
            </a>
          </li>
          <li>
            <a href="#/privacy"><Icon name="shield" size={16} /><span class="al-t"><span class="al-n">Privacy policy</span><span class="al-d">What is stored, what leaves, how to delete it</span></span><Icon name="chevron" size={14} /></a>
          </li>
          <li>
            <a href="https://github.com/qwzynx/Clauto/blob/main/SECURITY.md" target="_blank" rel="noopener noreferrer">
              <Icon name="lock" size={16} /><span class="al-t"><span class="al-n">Security</span><span class="al-d">How to report a vulnerability</span></span><Icon name="external" size={14} /><span class="sr-only">(opens in a new tab)</span>
            </a>
          </li>
          <li>
            <a href="https://github.com/qwzynx/Clauto/blob/main/THIRD_PARTY_NOTICES.md" target="_blank" rel="noopener noreferrer">
              <Icon name="file-text" size={16} /><span class="al-t"><span class="al-n">Third-party notices</span><span class="al-d">Licenses of the software Clauto includes</span></span><Icon name="external" size={14} /><span class="sr-only">(opens in a new tab)</span>
            </a>
          </li>
          <li>
            <a href="https://github.com/qwzynx/Clauto" target="_blank" rel="noopener noreferrer">
              <Icon name="code" size={16} /><span class="al-t"><span class="al-n">Source on GitHub</span><span class="al-d">github.com/qwzynx/Clauto</span></span><Icon name="external" size={14} /><span class="sr-only">(opens in a new tab)</span>
            </a>
          </li>
          <li>
            <a href="mailto:mahan207gh@gmail.com"><Icon name="mail" size={16} /><span class="al-t"><span class="al-n">Contact</span><span class="al-d">mahan207gh@gmail.com</span></span></a>
          </li>
        </ul>
        <p class="note mt">Clauto is not affiliated with or endorsed by Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic; Codex and ChatGPT are trademarks of OpenAI.</p>
      </Section>
    </div>
  </div>

  <SaveBar visible={dirty} {count} {saving} {blocked} error={saveError} onfix={showProblem} onsave={save} ondiscard={discard} />
</div>

<Dialog bind:open={pinDialog} title="Change the PIN?" description="Every device on your LAN is signed out and needs the new PIN." size="sm" sheet="never">
  <p class="note">Your tailnet and this computer are not affected.</p>
  {#snippet footer()}
    <button class="btn btn-ghost" onclick={() => (pinDialog = false)}>Cancel</button>
    <button class="btn btn-primary" onclick={setPin}>Change PIN</button>
  {/snippet}
</Dialog>

<Dialog bind:open={removeKeyOpen} title="Remove the saved {PROVIDER_SHORT[removeKeyFor]} API key?" description="Clauto deletes the key it stored in clauto.db on this computer." size="sm">
  <p class="note">{PROVIDER_SHORT[removeKeyFor]} runs can't bill this key any more, and you'll need to enter a key again to use API billing. The key itself stays valid in {removeKeyFor === 'claude' ? 'the Anthropic Console' : removeKeyFor === 'codex' ? 'your OpenAI account' : 'Google AI Studio'}.</p>
  {#snippet footer()}
    <button class="btn btn-ghost" onclick={() => (removeKeyOpen = false)}>Cancel</button>
    <button class="btn btn-danger-solid" onclick={removeKey}>Remove key</button>
  {/snippet}
</Dialog>

<Dialog bind:open={prefsOpen} title="Clear saved drafts and UI preferences?" description="This device only." size="sm">
  <p class="note">Removes your unsent prompt drafts, the dial position, the last project you used and your list filters from this browser. Your theme and accessibility settings stay.</p>
  {#snippet footer()}
    <button class="btn btn-ghost" onclick={() => (prefsOpen = false)}>Cancel</button>
    <button class="btn btn-danger-solid" onclick={clearPrefs}>Clear</button>
  {/snippet}
</Dialog>

<Dialog bind:open={clearOpen} title={CLEAR[clearScope].title} size="sm" dismissible={!clearing}>
  <div class="cd">
    <p class="cd-h">This will delete</p>
    <ul>{#each CLEAR[clearScope].deletes as d (d)}<li>{d}</li>{/each}</ul>
    <p class="cd-h">This stays</p>
    <ul>{#each CLEAR[clearScope].keeps as k (k)}<li>{k}</li>{/each}</ul>
    {#if CLEAR[clearScope].after}<p class="note">{CLEAR[clearScope].after}</p>{/if}
    <p class="cd-warn"><Icon name="alert" size={16} /><span>This can't be undone. What Anthropic or OpenAI already received is not deleted.</span></p>
    {#if clearError}<p class="cd-err" role="alert"><Icon name="circle-x" size={16} /><span>{clearError}</span></p>{/if}
  </div>
  {#snippet footer()}
    <button class="btn btn-ghost" onclick={() => (clearOpen = false)} disabled={clearing}>Cancel</button>
    <button class="btn btn-danger-solid" onclick={clearData} disabled={clearing} aria-busy={clearing || undefined}>
      {#if clearing}<Spinner size={16} />{/if}{CLEAR[clearScope].confirm}
    </button>
  {/snippet}
</Dialog>

<style>
  .settings {
    --sticky-offset: calc(var(--topbar-h, 64px) + 52px);
  }
  .layout {
    min-width: 0;
  }
  .col {
    display: grid;
    gap: 16px;
    min-width: 0;
    margin-top: 8px;
  }
  @media (min-width: 1024px) {
    .settings {
      --sticky-offset: calc(var(--topbar-h, 64px) + 16px);
    }
    .layout {
      display: grid;
      grid-template-columns: 200px minmax(0, 720px);
      gap: 0 40px;
      align-items: start;
    }
    .col {
      margin-top: 0;
    }
  }

  .note {
    max-width: 64ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .note.center {
    margin-top: 8px;
    text-align: center;
    color: var(--ink-3);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
  }
  .mt {
    margin-top: 12px;
  }
  .mt-1 {
    margin-top: 4px;
  }
  .stack {
    display: grid;
    gap: 16px;
  }
  .zone {
    margin-top: 16px;
    padding-top: 16px;
    border-top: 1px solid var(--line-subtle);
    min-width: 0;
  }
  .zone.tight {
    margin-top: 8px;
    padding-top: 4px;
  }
  .row-between {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
  }
  .row-between > .note {
    flex: 1 1 320px;
    min-width: 0;
  }
  /* Accessibility: a name and its one-line hint on the left, the choice on the right. */
  .arow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 12px 0;
  }
  .arow + .arow {
    border-top: 1px solid var(--line-subtle);
  }
  .arow:first-of-type {
    padding-top: 0;
  }
  .atext {
    flex: 1 1 280px;
    min-width: 0;
  }
  /* A long button label wraps in a narrow column (large text on a phone) instead of pushing the page sideways. */
  .settings :global(.btn) {
    max-width: 100%;
    padding-block: 5px;
    white-space: normal;
    text-align: center;
  }
  .loadline {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
  }
  .warnline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-bottom: 12px;
    color: var(--warning-ink);
  }
  .inline {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .pin {
    width: 160px;
    max-width: 100%;
  }
  /* Providers & billing: a card per provider, with how it stands. */
  .provider-select {
    max-width: 260px;
  }
  .pcards {
    display: grid;
    gap: 12px;
    margin-top: 16px;
  }
  /* One column exactly as wide as the card: a wide field inside (the API key form) wraps or scrolls in it, never
     widens the card and pushes Remove sideways. */
  .pcard {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    min-width: 0;
    padding: 14px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  /* Name and Remove on one line, how it stands under the name; a wide card puts all three in one row. */
  .pcard {
    container-type: inline-size;
  }
  .pc-head {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: 'title remove' 'status status';
    align-items: center;
    gap: 2px 12px;
  }
  .pc-head .sub {
    grid-area: title;
    margin: 0;
  }
  .pc-head :global(.pc-remove) {
    grid-area: remove;
    justify-self: end;
    margin-right: -6px;
  }
  @container (min-width: 520px) {
    .pc-head {
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas: 'title status remove';
    }
    .pc-head .pc-status {
      justify-self: end;
    }
  }
  .pc-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-2);
  }
  .pc-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
  }
  .pc-head .pc-status {
    grid-area: status;
  }
  /* Narrow card: the status line spans under the name and Remove without sizing their columns (its text changes). */
  @container (max-width: 519.98px) {
    .pc-head .pc-status {
      contain: inline-size;
    }
  }
  /* Providers not added yet, each with its Add button. */
  .padd {
    display: grid;
    gap: 8px;
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
  }
  .padd-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-width: 0;
    padding: 10px 14px;
    border-radius: var(--r-md);
    border: 1px dashed var(--line);
  }
  .padd-text {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .padd-name {
    font-weight: 600;
  }
  .pc-api {
    padding-top: 10px;
    border-top: 1px solid var(--line-subtle);
  }
  /* Which provider's limits or models are open. */
  .ptabs {
    margin: 12px 0 4px;
  }
  .ptabs.first {
    margin-top: 10px;
    margin-bottom: 12px;
  }
  .sub {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 600;
    margin-bottom: 2px;
  }
  .fl {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .hours {
    display: grid;
    gap: 16px 32px;
    margin-top: 8px;
    transition: opacity var(--dur-3);
  }
  .clockbox {
    width: 220px;
    max-width: 100%;
    margin-inline: auto;
  }
  .times {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    align-content: center;
    min-width: 0;
  }
  @media (min-width: 560px) {
    .hours {
      grid-template-columns: 220px minmax(0, 1fr);
      align-items: center;
    }
    .clockbox {
      margin: 0;
    }
    .times {
      grid-template-columns: minmax(0, 180px);
    }
  }
  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    font-size: calc(14px * var(--fs, 1));
    font-weight: 550;
  }
  .spend {
    margin-top: 12px;
    font-size: calc(15px * var(--fs, 1));
    color: var(--ink-2);
  }
  .spend strong {
    color: var(--ink-1);
    font-weight: 650;
  }
  .calib {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 12px;
    margin-top: 16px;
    padding: 14px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .calib > :global(.field) {
    width: 136px;
  }
  .calib-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .toggles {
    display: grid;
  }
  .toggles > :global(* + *) {
    border-top: 1px solid var(--line-subtle);
  }
  .browser {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
  }
  .b-text {
    flex: 1 1 260px;
    min-width: 0;
  }
  .live-on {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .b-title {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 500;
  }
  /* ---- Privacy & data ---- */
  .retention,
  .lookahead {
    max-width: 260px;
  }
  .btnrow {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
  .crows {
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
  }
  .crow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 12px 0;
  }
  .crow:first-child {
    padding-top: 4px;
  }
  .crow + .crow {
    border-top: 1px solid var(--line-subtle);
  }
  /* the confirm dialog: what goes, what stays, and that it can't be taken back */
  .cd {
    display: grid;
    gap: 4px;
  }
  .cd-h {
    margin-top: 8px;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .cd-h:first-child {
    margin-top: 0;
  }
  .cd ul {
    margin: 0;
    padding-left: 1.2em;
    list-style: disc;
    font-size: calc(13.5px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
  }
  .cd li + li {
    margin-top: 2px;
  }
  .cd-warn,
  .cd-err {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .cd-warn {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  .cd-err {
    background: var(--critical-wash);
    color: var(--critical-ink);
  }
  .cd-warn :global(svg),
  .cd-err :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
  }
  /* ---- About ---- */
  .about-update {
    margin-top: 14px;
  }
  .about-beta {
    margin-top: 12px;
  }
  .about-head {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .alinks {
    margin: 16px 0 0;
    padding: 0;
    list-style: none;
  }
  .alinks li + li {
    border-top: 1px solid var(--line-subtle);
  }
  .alinks a {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 52px;
    padding: 8px 6px;
    border-radius: var(--r-sm);
    color: var(--ink-1);
  }
  .alinks a:hover {
    background: var(--hover);
  }
  .alinks a > :global(svg) {
    flex: none;
    color: var(--ink-3);
  }
  .al-t {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .al-n {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 550;
  }
  .al-d {
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  .addrs {
    display: grid;
    margin: 4px 0 0;
    padding: 0;
    list-style: none;
  }
  .addrs li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    padding: 6px 0;
    border-top: 1px solid var(--line-subtle);
  }
  .addrs li:first-child {
    border-top: 0;
  }
  .url {
    flex: 1 1 auto;
    min-width: 0;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: calc(13px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .addrs .tag {
    flex: none;
  }
  .svc {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 8px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .ok {
    display: inline-flex;
    margin-top: 1px;
    color: var(--good-ink);
  }
  .cmd {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
    padding: 6px 6px 6px 12px;
    border-radius: var(--r-sm, 10px);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .cmd code {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: calc(13px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
</style>
