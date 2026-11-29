<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { monogram } from '../lib/monogram.ts';
  import { projectIcon } from '../lib/projectIcon.ts';
  import { PROVIDERS, PROVIDER_NAMES, PROVIDER_SHORT, type BoardView, type Effort, type Project, type ProjectConfig, type Provider, type ProviderMode } from '../../../shared/types.ts';
  import { api, ApiError } from '../lib/api.ts';
  import { app, providers, simple, toast } from '../lib/store.svelte.ts';
  import { plural } from '../lib/format.ts';
  import { go, guardNavigation, route } from '../lib/router.svelte.ts';
  import Icon from '../components/Icon.svelte';
  import Toggle from '../components/Toggle.svelte';
  import Segmented from '../components/Segmented.svelte';
  import ChipInput from '../components/ChipInput.svelte';
  import UsageDial from '../components/UsageDial.svelte';
  import LaneChip from '../components/LaneChip.svelte';
  import ShipDialog from '../components/ShipDialog.svelte';
  import TryButton from '../components/TryButton.svelte';
  import FolderPicker from '../components/FolderPicker.svelte';
  import FormBar from '../components/projects/FormBar.svelte';
  import RunMenu from '../components/projects/RunMenu.svelte';
  import TerminalButton from '../components/projects/TerminalButton.svelte';
  import ProjectReport from '../components/projects/ProjectReport.svelte';
  import BoardEditor from '../components/projects/BoardEditor.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import PageHeader from '../ui/PageHeader.svelte';
  import Panel from '../ui/Panel.svelte';
  import PanelHeader from '../ui/PanelHeader.svelte';
  import Field from '../ui/Field.svelte';
  import Select from '../ui/Select.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import EmptyState from '../ui/EmptyState.svelte';

  // `embedded`: the Settings tab of a project's page, which has the header, the report and the board already.
  let { id, embedded = false }: { id: number | null; embedded?: boolean } = $props();

  const blank: ProjectConfig = {
    provider: app.state?.settings.defaultProvider ?? 'claude',
    leadProvider: app.state?.settings.defaultProvider ?? 'claude',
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

  let form = $state<ProjectConfig>({ ...blank });
  let pinModel = $state(false);
  let saving = $state(false);
  let check = $state<{ ok: boolean; problems: string[]; board: string | null; missingLanes: string[] } | null>(null);
  let board = $state<BoardView | null>(null);
  let boardLoading = $state(false);
  let defaults = $state<string[]>([]);
  let models = $state<string[]>([]);
  let branches = $state<string[]>([]);
  let confirmDelete = $state(false);
  let removing = $state(false);
  // "Also delete its runs, tasks and history": off unless chosen.
  let purge = $state(false);
  let removeError = $state('');
  let reviewing = $state(false);
  let browsing = $state<'dir' | 'kanbanPath' | null>(null);
  let touched = $state<Record<string, boolean>>({});
  let submitted = $state(false);
  let initing = $state<'kanban' | 'list' | null>(null);
  let editing = $state(false);
  // A Markdown file dropped on the page. A new project saves it in its folder and uses it as the board once added;
  // an existing one asks first (dropAsk), then switches its board to it.
  let pending = $state<{ name: string; text: string } | null>(null);
  let dropAsk = $state(false);
  let dropped = $state<{ name: string; text: string } | null>(null);
  let dropConflict = $state<string | null>(null);
  let importing = $state(false);
  let dragDepth = $state(0);
  // A new board in Clauto's own folder: made at once for a project, or once a new project is added (fresh).
  let newAsk = $state(false);
  let creating = $state<'kanban' | 'list' | null>(null);
  let fresh = $state<'kanban' | 'list' | null>(null);
  let dataDir = $state('');
  // Deleting the board file leaves the project without a board, which autopilot skips.
  let deleteAsk = $state(false);
  let deleting = $state(false);
  let deleteError = $state('');
  // What the form says when a save is refused, shown at the top of the form (and focused) as well as in the toast.
  let saveError = $state('');
  // Defaults, models and branch names are only suggestions; the form works without them.
  let suggestFailed = $state(false);
  // The environment as typed, one NAME=value per line; form.env follows it while every line is valid.
  let envText = $state('');
  // A new project started from another one's settings (#/projects/new?from=<id>), and what the form started as.
  let startedFrom = $state('');
  let startForm = $state.raw<ProjectConfig>({ ...blank });
  // What the live checks of the folder and board paths found, while typing.
  let pathNotes = $state<{ dir: { ok: boolean; text: string } | null; kanbanPath: { ok: boolean; text: string } | null }>({ dir: null, kanbanPath: null });
  // Bumped after a save so the icon beside the Icon field is read again.
  let iconRev = $state(0);

  const project = $derived(id === null ? undefined : app.state?.projects.find((p) => p.id === id));
  const fromId = $derived(id === null && route.query.from ? Number(route.query.from) : null);
  const fromProject = $derived(fromId ? app.state?.projects.find((p) => p.id === fromId) : undefined);
  const ready = $derived(app.state?.boards.find((b) => b.projectId === id)?.ready ?? 0);

  // ---- load the form once per project (the store may still be loading on a direct visit) ----
  let loadedFor: number | null | undefined = undefined;
  let baseline = $state.raw<ProjectConfig>({ ...blank });
  $effect(() => {
    const p = project;
    const want = id;
    const from = fromProject;
    const wantFrom = fromId;
    untrack(() => {
      if (want === loadedFor && !(want === null && wantFrom && from && !startedFrom)) return;
      if (want === null) {
        // Waiting for the store to know the project whose settings are copied.
        if (wantFrom && !from && !app.state) return;
        loadedFor = null;
        pending = null;
        fresh = null;
        if (from) {
          // Everything but who and where the project is.
          const { id: _i, priority: _p, ...cfg } = from;
          form = { ...blank, ...cfg, name: '', dir: '', kanbanPath: '', iconFile: '' };
          startedFrom = from.name;
        } else {
          form = { ...blank };
          startedFrom = '';
        }
        pinModel = !!(form.model || form.effort);
        baseline = norm(form, pinModel);
        startForm = baseline;
        setEnvText(form.env);
        check = board = null;
        return;
      }
      if (!p) return;
      loadedFor = want;
      const { id: _i, priority: _p, ...cfg } = p as Project;
      form = { ...blank, ...cfg };
      pinModel = !!(p.model || p.effort);
      baseline = norm(form, pinModel);
      setEnvText(form.env);
      refresh();
      api.get<string[]>(`/projects/${want}/branches`).then((b) => (branches = b)).catch(() => (suggestFailed = true));
    });
  });

  onMount(() => {
    api.get<{ defaultTools: string[]; dataDir: string }>('/system').then((s) => ((defaults = s.defaultTools), (dataDir = s.dataDir))).catch(() => (suggestFailed = true));
    api.get<string[]>('/models').then((m) => (models = m)).catch(() => (suggestFailed = true));
  });

  // Autopilot can be switched from the project page header while this form is open. An unedited switch follows it; an edited
  // one is left alone, and saving sends only the keys that were edited, so the other never writes a stale value back.
  $effect(() => {
    const on = project?.enabled;
    if (on === undefined) return;
    untrack(() => {
      if (id !== null && loadedFor === id && form.enabled === baseline.enabled && baseline.enabled !== on) {
        form.enabled = on;
        baseline = { ...baseline, enabled: on };
      }
    });
  });

  // ---- the environment, as NAME=value lines ----
  const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
  function parseEnv(text: string): { env: Record<string, string>; error: string } {
    const env: Record<string, string> = {};
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/\r$/, '');
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 0) return { env, error: `Line ${i + 1} needs a NAME=value.` };
      const name = line.slice(0, eq).trim();
      if (!ENV_NAME.test(name)) return { env, error: `Line ${i + 1}: a name uses letters, digits and _, and does not start with a digit.` };
      env[name] = line.slice(eq + 1);
    }
    return { env, error: '' };
  }
  const envError = $derived(parseEnv(envText).error);
  function setEnvText(env: Record<string, string>) {
    envText = Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
  }
  function onenv(v: string) {
    envText = v;
    const r = parseEnv(v);
    if (!r.error) form.env = r.env;
  }

  function norm(f: ProjectConfig, pin: boolean): ProjectConfig {
    // Empty rows of the run command list are only room to type in; the server drops them too.
    const b: ProjectConfig = { ...f, allowedTools: [...f.allowedTools], runCommands: f.runCommands.map((c) => c.trim()).filter(Boolean) };
    if (!pin) {
      delete b.model;
      delete b.effort;
    }
    return b;
  }
  const current = $derived(norm(form, pinModel));
  const changed = $derived(
    id === null
      ? []
      : (Object.keys({ ...baseline, ...current }) as (keyof ProjectConfig)[]).filter((k) => JSON.stringify(baseline[k]) !== JSON.stringify(current[k])),
  );

  // ---- unsaved changes: closing the tab or opening another page asks first ----
  const dirty = $derived(id === null ? !!pending || !!fresh || JSON.stringify(current) !== JSON.stringify(startForm) : changed.length > 0);
  let leaving = false; // saved, added or removed: the navigation that follows is ours, not a loss
  $effect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (leaving) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });
  // The tabs of a project's page change only ?tab=, which also unmounts this form: that counts as leaving too.
  $effect(() => guardNavigation((to) => dirty && !leaving && (to.path !== route.path || (embedded && to.query.tab !== route.query.tab))));

  // ---- validation: inline, on blur and on submit ----
  const isAbs = (s: string) => /^(\/|~|[A-Za-z]:[\\/]|\\\\)/.test(s.trim());
  const errors = $derived({
    name: form.name.trim() ? '' : 'Give the project a name.',
    dir: !form.dir.trim() ? 'Enter the path to the git repository.' : !isAbs(form.dir) ? 'Use an absolute path, like /home/you/code/my-app.' : '',
    // An existing project may be left without a board (its file deleted): the check below warns that autopilot skips it.
    kanbanPath:
      pending || fresh
        ? ''
        : !form.kanbanPath.trim()
          ? id === null
            ? 'Enter the Kanban board file or the folder it is in, drop a .md file on this page, or create a new board.'
            : ''
          : !isAbs(form.kanbanPath)
            ? 'Use an absolute path, like /home/you/Vault/Board.md.'
            : '',
  });
  const inRange = (n: unknown, lo: number, hi: number) => typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi;
  const numErrors = $derived({
    chatMaxCards: form.chat === 'never' || inRange(form.chatMaxCards, 2, 20) ? '' : 'Enter a whole number from 2 to 20.',
    testTimeoutMin: inRange(form.testTimeoutMin, 1, 240) ? '' : 'Enter a whole number of minutes from 1 to 240.',
    testAttempts: inRange(form.testAttempts, 1, 6) ? '' : 'Enter a whole number from 1 to 6.',
    dailyCardLimit: inRange(form.dailyCardLimit, 0, 500) ? '' : 'Enter a whole number from 0 to 500 (0 is no limit).',
  });
  const shownNum = (k: keyof typeof numErrors) => (touched[k] || submitted ? numErrors[k] : '');
  const valid = $derived(!errors.name && !errors.dir && !errors.kanbanPath && !envError && !Object.values(numErrors).some(Boolean));
  const shown = (k: keyof typeof errors) => (touched[k] || submitted ? errors[k] : '');
  const blur = (k: string) => () => (touched[k] = true);

  // Open the device's own file dialog; fall back to the in-app browser when the server can't show one
  // (e.g. Clauto is opened from a phone, or the server has no display).
  async function browse(field: 'dir' | 'kanbanPath') {
    const title = field === 'dir' ? 'Choose the project folder' : 'Choose the Kanban board file';
    try {
      const r = await api.post<{ path?: string; cancelled?: boolean; unsupported?: boolean }>('/pick-path', {
        kind: field === 'dir' ? 'dir' : 'file',
        title,
        start: form[field],
      });
      if (r.path) {
        form[field] = r.path;
        touched[field] = true;
      }
      if (r.path || r.cancelled) return;
    } catch {
      // fall through to the in-app browser
    }
    browsing = field;
  }

  async function refresh() {
    if (id === null) return;
    boardLoading = true;
    try {
      check = await api.get<typeof check>(`/projects/${id}/check`).catch(() => null);
      board = check?.board ? await api.get<BoardView>(`/projects/${id}/board`).catch(() => null) : null;
    } finally {
      boardLoading = false;
    }
  }

  // Keep the board's lanes current as cards move (Testing lists the cards you can try).
  $effect(() => {
    const e = app.lastBoardEvent;
    if (e && e.projectId === id) untrack(() => api.get<BoardView>(`/projects/${e.projectId}/board`).then((b) => (board = b)).catch(() => {}));
  });

  async function save() {
    submitted = true;
    saveError = '';
    if (!valid) {
      await tick();
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving = true;
    const body = norm(form, pinModel);
    try {
      if (id === null) {
        // A dropped file goes into the project folder: the project starts out pointing there and the import makes it the board.
        // A new board starts in Clauto's folder once the project exists, named after it.
        const p = await api.post<Project>('/projects', pending ? { ...body, kanbanPath: body.dir } : fresh ? { ...body, kanbanPath: '' } : body);
        if (pending) {
          try {
            await api.post<Project>(`/projects/${p.id}/board/import`, pending);
          } catch (e) {
            toast('error', `${pending.name} isn't the board yet`, `${(e as Error).message} Drop the file on the project again to choose what to do.`);
          }
        } else if (fresh) {
          try {
            await api.post<Project>(`/projects/${p.id}/board/create`, { format: fresh });
          } catch (e) {
            toast('error', "The board wasn't created", `${(e as Error).message} Create it from the project's settings.`);
          }
        }
        toast('info', 'Project added', p.name);
        leaving = true;
        go(`/projects/${p.id}`);
      } else {
        // Only what was edited here: the rest may have changed elsewhere since the form was loaded (the autopilot switch
        // in the page header), and must not be written back. Unpinning clears the model and effort with empty text.
        const patch: Record<string, unknown> = {};
        for (const k of changed) patch[k] = body[k] ?? (k === 'model' || k === 'effort' ? '' : body[k]);
        const saved = await api.put<Project>(`/projects/${id}`, patch);
        // The server's answer is the new baseline; what was not edited follows it.
        const { id: _i, priority: _p, ...cfg } = saved;
        const next = { ...blank, ...cfg };
        const edited = new Set<string>(changed);
        for (const k of Object.keys(next) as (keyof ProjectConfig)[]) if (!edited.has(k) && JSON.stringify(form[k]) !== JSON.stringify(next[k])) (form as unknown as Record<string, unknown>)[k] = next[k];
        pinModel = !!(next.model || next.effort);
        baseline = norm(next, pinModel);
        setEnvText(next.env);
        iconRev++;
        toast('info', 'Saved', form.name);
        refresh();
      }
    } catch (e) {
      const m = (e as Error).message;
      toast('error', 'Could not save', m);
      saveError = m;
      await tick();
      document.getElementById('save-error')?.focus();
    } finally {
      saving = false;
    }
  }
  function discard() {
    const before = { form: $state.snapshot(form) as ProjectConfig, pin: pinModel };
    form = { ...blank, ...baseline };
    pinModel = !!(baseline.model || baseline.effort);
    setEnvText(form.env);
    touched = {};
    submitted = false;
    saveError = '';
    // The edits are kept for a moment so a slip of the finger can be taken back.
    toast('info', 'Changes discarded', form.name, {
      action: {
        label: 'Undo',
        run: () => {
          form = before.form;
          pinModel = before.pin;
          setEnvText(before.form.env);
        },
      },
    });
  }

  // ---- does the path exist? Asked a moment after typing stops, through the folder browser's own listing ----
  type Listing = { path: string; home: string; root: string; isRepo: boolean; entries: { name: string; path: string; dir: boolean }[] };
  const trimEnd = (p: string) => (p.length > 1 ? p.replace(/[\\/]+$/, '') || p.slice(0, 1) : p);
  async function probe(field: 'dir' | 'kanbanPath', raw: string): Promise<{ ok: boolean; text: string } | null> {
    const typed = raw.trim();
    // Paths with dot segments are resolved by the server and would not compare; leave those to the check after saving.
    if (!typed || !isAbs(typed) || /(^|[\\/])\.\.?([\\/]|$)/.test(typed)) return null;
    const q = new URLSearchParams({ path: typed, hidden: '1' });
    if (field === 'kanbanPath') q.set('files', '1');
    const r = await api.get<Listing>(`/fs?${q}`);
    const win = /^[A-Za-z]:/.test(r.root);
    const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
    const want = trimEnd(typed.replace(/^~(?=[\\/]|$)/, r.home));
    if (same(trimEnd(r.path), want)) {
      if (field === 'dir') return r.isRepo ? { ok: true, text: 'Folder found, and it is a git repository.' } : { ok: false, text: 'Folder found, but it has no .git: it is not a git repository.' };
      const md = r.entries.filter((e) => !e.dir).length;
      return { ok: true, text: md ? 'Folder found. Clauto uses the Markdown file in it.' : 'Folder found, with no Markdown file in it yet.' };
    }
    if (field === 'kanbanPath' && r.entries.some((e) => !e.dir && same(e.path, want))) return { ok: true, text: 'File found.' };
    return { ok: false, text: field === 'dir' ? 'No folder at this path.' : 'Nothing at this path yet.' };
  }
  for (const field of ['dir', 'kanbanPath'] as const) {
    $effect(() => {
      const value = form[field];
      const skip = field === 'kanbanPath' && (pending || fresh);
      // An unchanged saved path is covered by the check under the form.
      if (skip || (id !== null && value === baseline[field])) {
        untrack(() => (pathNotes[field] = null));
        return;
      }
      let stale = false;
      const t = setTimeout(async () => {
        try {
          const note = await probe(field, value);
          if (!stale) pathNotes[field] = note;
        } catch {
          if (!stale) pathNotes[field] = null;
        }
      }, 500);
      return () => {
        stale = true;
        clearTimeout(t);
      };
    });
  }

  async function initBoard(format: 'kanban' | 'list' = 'kanban') {
    initing = format;
    try {
      board = await api.post<BoardView>(`/projects/${id}/board/init`, { format });
      // A project without a board gets one in Clauto's folder, which is now its kanban path.
      if (!baseline.kanbanPath) {
        form.kanbanPath = board.path;
        baseline = { ...baseline, kanbanPath: board.path };
      }
      toast('info', 'Board ready', board.format === 'list' ? 'A plain task list: add tasks under its sections.' : 'The standard lanes are on the board.');
      refresh();
    } catch (e) {
      toast('error', 'Could not set up the board', (e as Error).message);
    } finally {
      initing = null;
    }
  }

  // ---- a new board in Clauto's own folder ----
  const sep = $derived(dataDir.includes('\\') ? '\\' : '/');
  const appFolder = $derived(dataDir ? `${dataDir}${sep}boards` : "Clauto's data folder");
  const inApp = (path: string | null | undefined) => !!path && !!dataDir && path.toLowerCase().startsWith(`${appFolder}${sep}`.toLowerCase());
  async function newBoard(format: 'kanban' | 'list') {
    if (id === null) {
      fresh = format;
      pending = null;
      touched.kanbanPath = true;
      newAsk = false;
      return;
    }
    creating = format;
    try {
      const p = await api.post<Project>(`/projects/${id}/board/create`, { format });
      form.kanbanPath = p.kanbanPath;
      baseline = { ...baseline, kanbanPath: p.kanbanPath };
      toast('info', 'Board created', p.kanbanPath);
      newAsk = false;
      refresh();
    } catch (e) {
      toast('error', 'Could not create the board', (e as Error).message);
    } finally {
      creating = null;
    }
  }

  // ---- deleting the board file ----
  const cardCount = $derived(board?.lanes.reduce((n, l) => n + l.cards.length, 0) ?? 0);
  async function deleteBoard() {
    deleting = true;
    deleteError = '';
    try {
      const r = await api.del<{ deleted: string }>(`/projects/${id}/board`);
      form.kanbanPath = '';
      baseline = { ...baseline, kanbanPath: '' };
      toast('info', 'Board file deleted', `${r.deleted}. Autopilot skips ${form.name || 'this project'} until it has a board again.`);
      deleteAsk = false;
      refresh();
    } catch (e) {
      // 409: autopilot or a push is working on one of its cards. The server's text says what to do.
      deleteError = (e as Error).message;
    } finally {
      deleting = false;
    }
  }

  // ---- a Markdown file dropped anywhere on the page becomes the board ----
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  // Not while a dialog is up: the board editor takes its own drops, and the others have nothing to do with a file.
  const dropReady = $derived(!editing && !dropAsk && !newAsk && !deleteAsk && !reviewing && !browsing && !(id !== null && !project));
  function ondragenter(e: DragEvent) {
    if (!hasFiles(e) || !dropReady) return;
    e.preventDefault();
    dragDepth++;
  }
  function ondragover(e: DragEvent) {
    if (!hasFiles(e) || !dropReady) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }
  function ondragleave(e: DragEvent) {
    if (!hasFiles(e) || !dragDepth) return;
    dragDepth--;
  }
  async function ondrop(e: DragEvent) {
    if (!hasFiles(e)) return;
    // A file let go anywhere on the page would otherwise open in the tab, losing the form.
    e.preventDefault();
    dragDepth = 0;
    const f = e.dataTransfer?.files[0];
    if (!f || !dropReady) return;
    if (!/\.(md|markdown)$/i.test(f.name)) return toast('error', 'Not a Markdown file', `${f.name}: drop a .md file to use it as the board.`);
    if (f.size > 2_000_000) return toast('error', 'File too big', `${f.name} is over 2 MB, too big for a board.`);
    const file = { name: f.name, text: await f.text() };
    if (id === null) {
      pending = file;
      fresh = null;
      touched.kanbanPath = true;
      return;
    }
    dropped = file;
    dropConflict = null;
    dropAsk = true;
  }
  // Where the server saves a dropped file: the board's folder when the kanban path is one, else the project folder.
  const dropFolder = $derived(project && !/\.(md|markdown)$/i.test(project.kanbanPath) ? project.kanbanPath : (project?.dir ?? ''));
  async function importDropped(replace = false) {
    if (!dropped || id === null) return;
    importing = true;
    try {
      const p = await api.post<Project>(`/projects/${id}/board/import`, { ...dropped, replace });
      form.kanbanPath = p.kanbanPath;
      baseline = { ...baseline, kanbanPath: p.kanbanPath };
      toast('info', 'Board switched', p.kanbanPath);
      dropAsk = false;
      refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) dropConflict = e.message;
      else toast('error', `Could not use ${dropped.name}`, (e as Error).message);
    } finally {
      importing = false;
    }
  }

  async function remove() {
    removing = true;
    removeError = '';
    try {
      const r = await api.del<{ ok: boolean; purged: { runs: number; tasks: number; boardEvents: number } | null }>(`/projects/${id}${purge ? '?purge=1' : ''}`);
      const p = r.purged;
      // A purge can't be undone, and neither can a plain removal (the project is only a list entry here, its history stays), so there is no Undo.
      toast('info', 'Project removed', p ? `${form.name}: ${plural(p.runs, 'run')}, ${plural(p.tasks, 'task')} and ${plural(p.boardEvents, 'card move')} deleted too.` : form.name);
      leaving = true;
      go('/projects');
    } catch (e) {
      // 409: autopilot, a push or a prompt is working in this project right now. The server's text says what to do.
      removeError = (e as Error).message;
      removing = false;
    }
  }

  const effortOptions = [
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'High'],
    ['xhigh', 'XHigh'],
    ['max', 'Max'],
  ] as const satisfies readonly (readonly [Effort, string])[];
  // The models a pin may name: the implementing provider's, or on Auto both providers', where the pinned model also picks the provider.
  const added = $derived(providers());
  const lead = $derived(form.provider === 'both' ? form.leadProvider : form.provider);
  const claudeModels = $derived([...new Set([...(app.state?.settings.ladder.map((r) => r.model) ?? []), ...models])]);
  const codexModels = $derived([...new Set(['default', ...(app.state?.settings.codexLadder.map((r) => r.model) ?? [])])]);
  const antigravityModels = $derived([...new Set(['default', ...(app.state?.settings.antigravityLadder.map((r) => r.model) ?? [])])]);
  const modelGroups = $derived<[string, string[]][]>([
    ...(lead === 'claude' || (lead === 'auto' && added.includes('claude')) ? [['Claude', claudeModels] as [string, string[]]] : []),
    ...(lead === 'codex' || (lead === 'auto' && added.includes('codex')) ? [['Codex', codexModels] as [string, string[]]] : []),
    ...(lead === 'antigravity' || (lead === 'auto' && added.includes('antigravity')) ? [['Antigravity', antigravityModels] as [string, string[]]] : []),
  ]);
  // Codex takes no "max".
  const pinEfforts = $derived(lead === 'codex' ? effortOptions.filter(([e]) => e !== 'max') : effortOptions);
  // What a project can run on: the providers you added, and Auto and a pair once there are two. A project saved on one
  // since taken away keeps showing it, marked, so it can be changed.
  const PROVIDER_CHOICES: { value: ProviderMode; label: string; description?: string }[] = [
    { value: 'auto', label: 'Auto', description: 'Whichever account has more room' },
    ...PROVIDERS.map((p) => ({ value: p as ProviderMode, label: PROVIDER_NAMES[p] })),
    { value: 'both', label: 'Both', description: 'Implement, then review' },
  ];
  // Auto runs on one provider too, but is only worth choosing with two; a pair needs two.
  const offered = (m: ProviderMode) => (m === 'auto' || m === 'both' ? added.length > 1 : added.includes(m));
  const available = (m: ProviderMode) => (m === 'auto' ? true : offered(m));
  const providerOptions = $derived(
    PROVIDER_CHOICES.filter((o) => offered(o.value) || o.value === form.provider).map((o) => (available(o.value) ? o : { ...o, label: `${o.label} (not added)`, description: undefined })),
  );
  // Autopilot's own provider setting, when it overrides every project's.
  const override = $derived(app.state?.autopilot.provider ?? 'project');
  const OVERRIDE: Record<string, string> = { auto: 'Auto', claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
  const leadChoices = $derived((added.length >= 2 ? added : (['claude', 'codex'] as Provider[])).map((p) => { const rev = added.find((x) => x !== p) ?? (p === 'claude' ? 'codex' : 'claude'); return { value: p, label: `${PROVIDER_SHORT[p]} implements → ${PROVIDER_SHORT[rev]} reviews` }; }));
  const chatOptions = [
    ['auto', 'Auto'],
    ['always', 'Always'],
    ['never', 'Never'],
  ] as const;
  const selfOptions = [
    ['inherit', 'As in Settings'],
    ['on', 'Always'],
    ['off', 'Never'],
  ] as const;
  // The run commands as rows to type in: always at least one, empty to start with.
  const runRows = $derived(form.runCommands.length ? form.runCommands : ['']);
  function setRun(i: number, v: string) {
    const next = [...runRows];
    next[i] = v;
    form.runCommands = next;
  }
  async function addRun() {
    form.runCommands = [...runRows, ''];
    await tick();
    document.getElementById(`f-run-${runRows.length - 1}`)?.focus();
  }
  function removeRun(i: number) {
    form.runCommands = runRows.filter((_, j) => j !== i);
    document.getElementById(`f-run-${Math.max(0, i - 1)}`)?.focus();
  }
  const lockedTools = $derived(form.testCommand.trim() ? [...defaults, `Bash(${form.testCommand.trim()}:*)`] : defaults);
  const suggestions = ['Bash(npm run lint:*)', 'Bash(npm run build:*)', 'Bash(npm install:*)', 'Bash(pnpm *)', 'Bash(cargo build:*)', 'Bash(cargo test:*)', 'Bash(python -m pytest:*)', 'Bash(make:*)', 'WebFetch', 'WebSearch'];
  const heading = $derived(id === null ? 'New project' : project?.name || form.name.trim() || 'Project');
  const notFound = $derived(id !== null && !project && !!app.state && loadedFor === undefined);
</script>

{#if !embedded}
<PageHeader title={heading} back={{ href: '#/projects', label: 'Projects' }}>
  {#snippet actions()}
    {#if project}
      <TerminalButton {project} small={false} />
      <RunMenu {project} small={false} />
      <button type="button" class="btn btn-secondary" onclick={() => (reviewing = true)}>
        <Icon name="git-merge" size={16} />Review &amp; push{#if ready}<span class="badge" aria-label="{ready} ready">{ready}</span>{/if}
      </button>
    {/if}
  {/snippet}
</PageHeader>
{/if}

{#if notFound}
  <Panel><EmptyState icon="folder" title="Project not found" description="It may have been removed.">{#snippet action()}<a href="#/projects" class="btn btn-secondary">Back to projects</a>{/snippet}</EmptyState></Panel>
{:else if id !== null && !project && !app.state}
  <div class="stack" aria-busy="true"><Skeleton h={220} r={16} /><Skeleton h={260} r={16} /></div>
{:else}
  <form
    class="layout"
    class:single={id === null}
    novalidate
    onsubmit={(e) => {
      e.preventDefault();
      save();
    }}
  >
    <div class="stack">
      {#if saveError}
        <div class="callout warn top-err" id="save-error" role="alert" tabindex="-1"><Icon name="alert" size={16} /><span><strong>Not saved.</strong> {saveError}</span></div>
      {/if}
      {#if startedFrom}<p class="soft"><Icon name="copy" size={14} />Started from the settings of {startedFrom}. Add a name, a folder and a board.</p>{/if}
      {#if suggestFailed}<p class="soft"><Icon name="alert" size={14} />Suggestions (default permissions, models, branch names) could not be loaded. Everything can still be typed by hand.</p>{/if}
      {#if project && !embedded}<ProjectReport projectId={project.id} />{/if}
      <Panel labelledby="s-where">
        <PanelHeader title="Where" id="s-where" />
        <div class="fields">
          <Field label="Name" for="f-name" layout="row" error={shown('name')}>
            <input id="f-name" class="input" bind:value={form.name} onblur={blur('name')} placeholder="My app" autocomplete="off" required />
          </Field>
          <Field label="Project folder" for="f-dir" layout="row" hint="Absolute path to the git repository. The AI works only here." error={shown('dir')}>
            <div class="pathrow">
              <input id="f-dir" class="input input-mono" bind:value={form.dir} onblur={blur('dir')} placeholder="/home/you/code/my-app" spellcheck="false" autocapitalize="off" autocomplete="off" required />
              <button type="button" class="btn btn-secondary" onclick={() => browse('dir')}><Icon name="folder" size={16} />Browse</button>
            </div>
            {#if pathNotes.dir && !shown('dir')}<p class="pnote" class:ok={pathNotes.dir.ok} role="status"><Icon name={pathNotes.dir.ok ? 'circle-check' : 'alert'} size={14} />{pathNotes.dir.text}</p>{/if}
          </Field>
          <Field
            label="Kanban board"
            for="f-kanban"
            layout="row"
            hint={pending
              ? 'Saved in the project folder when you add the project, and used as its board. Clauto reads and writes only this file.'
              : fresh
                ? `Created in ${appFolder} when you add the project, and used as its board.`
                : "An Obsidian Kanban board, or any Markdown task list (## sections with - bullets, like a TODO.md), or the folder it's in. Or drop a .md file on this page, or press New to start one in Clauto's folder. Clauto reads and writes only this file."}
            error={shown('kanbanPath')}
          >
            {#if pending}
              <div class="pathrow">
                <div class="input dropped" id="f-kanban" role="status"><Icon name="file-text" size={16} /><span class="dn" title={pending.name}>{pending.name}</span><span class="dl">dropped</span></div>
                <button type="button" class="btn btn-secondary" onclick={() => (pending = null)}><Icon name="close" size={16} />Remove</button>
              </div>
            {:else if fresh}
              <div class="pathrow">
                <div class="input dropped" id="f-kanban" role="status"><Icon name={fresh === 'list' ? 'file-text' : 'board'} size={16} /><span class="dn plain">{fresh === 'list' ? 'New task list' : 'New Kanban board'}</span><span class="dl">in Clauto's folder</span></div>
                <button type="button" class="btn btn-secondary" onclick={() => (fresh = null)}><Icon name="close" size={16} />Remove</button>
              </div>
            {:else}
            <div class="pathrow">
              <input id="f-kanban" class="input input-mono" bind:value={form.kanbanPath} onblur={blur('kanbanPath')} placeholder={id === null ? '/home/you/Vault/Projects/My app/Board.md' : 'No board'} spellcheck="false" autocapitalize="off" autocomplete="off" required={id === null} />
              <button type="button" class="btn btn-secondary" onclick={() => browse('kanbanPath')}><Icon name="folder" size={16} />Browse</button>
              <button type="button" class="btn btn-secondary" onclick={() => (newAsk = true)} title="Start a new board in Clauto's folder"><Icon name="plus" size={16} />New</button>
            </div>
            {#if pathNotes.kanbanPath && !shown('kanbanPath')}<p class="pnote" class:ok={pathNotes.kanbanPath.ok} role="status"><Icon name={pathNotes.kanbanPath.ok ? 'circle-check' : 'alert'} size={14} />{pathNotes.kanbanPath.text}</p>{/if}
            {/if}
          </Field>
        </div>
        {#if check}
          <div class="callout" class:ok={check.ok} class:warn={!check.ok} role="status">
            {#if check.ok}
              <Icon name="circle-check" size={16} /><span>Repository and board look good.</span>
            {:else}
              <Icon name="alert" size={16} />
              <div class="probs">
                {#each check.problems as p (p)}<p>{p}</p>{/each}
                {#if !check.board}
                  <div class="create">
                    <button type="button" class="btn btn-secondary btn-sm" onclick={() => initBoard('kanban')} disabled={!!initing} aria-busy={initing === 'kanban' || undefined}>
                      {#if initing === 'kanban'}<Spinner size={16} />{:else}<Icon name="board" size={16} />{/if}Create Kanban board
                    </button>
                    <button type="button" class="btn btn-secondary btn-sm" onclick={() => initBoard('list')} disabled={!!initing} aria-busy={initing === 'list' || undefined}>
                      {#if initing === 'list'}<Spinner size={16} />{:else}<Icon name="file-text" size={16} />{/if}Create task list
                    </button>
                  </div>
                  <p class="create-note">A Kanban board is for Obsidian's Kanban plugin; a task list is plain Markdown with no plugin settings.{baseline.kanbanPath ? '' : ` Clauto keeps it in ${appFolder}.`} Or drop a .md file on this page.</p>
                {:else if check.missingLanes.length}
                  <button type="button" class="btn btn-secondary btn-sm" onclick={() => initBoard()} disabled={!!initing} aria-busy={!!initing || undefined}>
                    {#if initing}<Spinner size={16} />{:else}<Icon name="board" size={16} />{/if}Add missing lanes
                  </button>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </Panel>

      <!-- Simple mode: you pick the model for each card when you run it, so the project has none of autopilot's own. -->
      {#if !simple()}
      <Panel labelledby="s-model">
        <PanelHeader title="Model & effort" id="s-model" />
        <div class="fields">
          <Field label="Autopilot provider" for="f-provider">
            <Select id="f-provider" label="Autopilot provider" bind:value={form.provider}
              options={providerOptions}
              onchange={() => { form.model = undefined; form.effort = undefined; pinModel = false; }} />
            {#if !available(form.provider)}
              <p class="hint override"><Icon name="alert" size={13} />{form.provider === 'both' ? 'A pair needs two providers' : `${PROVIDER_NAMES[form.provider as Provider]} isn't added`}, so autopilot holds this project's cards. <a class="link" href="#/settings/account">Add a provider</a> or choose another one.</p>
            {:else if form.provider === 'auto'}
              <p class="hint">Each card runs on the account with more room left under its own limits, and on the default provider when they're about even. A card's #model tag, or a pinned model, picks its provider instead.</p>
            {/if}
            {#if override !== 'project' && override !== form.provider}
              <p class="hint override"><Icon name="alert" size={13} />Autopilot runs every project on {OVERRIDE[override]} for now, so this applies once the Autopilot panel is back on Per project.</p>
            {/if}
          </Field>
          {#if form.provider === 'both'}
            <Field label="Who implements first?" for="f-lead">
              <Select id="f-lead" label="Who implements first?" bind:value={form.leadProvider} options={leadChoices} onchange={() => { form.model = undefined; form.effort = undefined; pinModel = false; }} />
              <p class="hint">The second provider checks the card against the changes and fixes concrete issues. Tests run after review. Each provider uses its own account and budget.</p>
            </Field>
          {/if}
          {#if form.provider !== 'claude'}<p class="hint">{form.provider === 'antigravity' ? 'Antigravity runs with full workspace access via agy.' : 'Codex uses your ChatGPT login and a workspace sandbox with network access off.'} Claude permission rules below apply to Claude only.</p>{/if}
        </div>
        <div class="model">
          <div class="dial" class:dim={pinModel}>
            <UsageDial bind:value={form.dial} size={160} labels={{ balanced: 'Auto' }} caption={pinModel ? 'pinned' : form.dial < 0.34 ? 'leaner' : form.dial < 0.67 ? 'auto' : 'stronger'} sub="per card" />
          </div>
          <div class="pin">
            <Toggle
              bind:checked={pinModel}
              label="Pin a model and effort"
              hint="Otherwise, on Auto the autopilot sizes up each card and picks the model and effort that do it best, from the middle of its provider's ladder in Settings up to the strongest. Low and Max lean cheaper or stronger. A card can always choose its own with a tag like #opus max (any Claude model) or a model on Codex's ladder."
            />
            {#if pinModel}
              <div class="pinned">
                <Field label="Model" for="f-model">
                  <Select id="f-model" label="Model" value={form.model ?? ''} onchange={(v) => (form.model = v || undefined)}
                    options={[{value: '', label: 'Choose model…'}, ...modelGroups.flatMap(([group, models]) => models.map((m) => ({value: m, label: m, group: modelGroups.length > 1 ? group : undefined})))]} />
                </Field>
                <div class="effort">
                  <span class="lbl" id="f-effort-l">Effort</span>
                  <Segmented options={pinEfforts} value={form.effort as Effort} label="Effort" onchange={(v) => (form.effort = v)} />
                </div>
              </div>
            {/if}
          </div>
        </div>
      </Panel>

      {/if}

      <Panel labelledby="s-git">
        <PanelHeader title="Git" id="s-git" />
        <div class="fields">
          <Field label="Test command" for="f-test" layout="row" hint="Runs after each card. When the attempts below are used up, the card goes to Blocked.">
            <input id="f-test" class="input input-mono" bind:value={form.testCommand} placeholder="npm test" spellcheck="false" autocapitalize="off" autocomplete="off" />
          </Field>
          <Field label="Test timeout" for="f-ttm" layout="row" hint="Minutes the test command may run before it is stopped." error={shownNum('testTimeoutMin')}>
            <div class="numrow"><input id="f-ttm" class="input num" type="number" min="1" max="240" step="1" inputmode="numeric" bind:value={form.testTimeoutMin} onblur={() => (touched.testTimeoutMin = true)} /><span class="unit">minutes</span></div>
          </Field>
          <Field label="Test attempts" for="f-tat" layout="row" hint="How often the tests run on one card: the first run, then repairs after a failure." error={shownNum('testAttempts')}>
            <div class="numrow"><input id="f-tat" class="input num" type="number" min="1" max="6" step="1" inputmode="numeric" bind:value={form.testAttempts} onblur={() => (touched.testAttempts = true)} /><span class="unit">{form.testAttempts === 1 ? 'run, no repairs' : 'runs in all'}</span></div>
          </Field>
          <Field label="Base branch" for="f-base" layout="row" hint="Each new card gets its own branch starting here.">
            <input id="f-base" class="input input-mono" bind:value={form.baseBranch} placeholder="main" spellcheck="false" autocapitalize="off" autocomplete="off" list="branch-names" />
          </Field>
          <Field label="Push branch" for="f-push" layout="row" hint="Where Review & push merges finished cards and pushes them. Leave empty to use the base branch.">
            {#snippet extra()}
              <details class="why">
                <summary><Icon name="chevron" size={12} />Why a push branch?</summary>
                <p>
                  Sharing the repo with others? Pick a branch of your own, e.g. <code>you/autopilot</code>, to collect and push finished cards. New cards still start from the base branch.
                </p>
              </details>
            {/snippet}
            <input id="f-push" class="input input-mono" bind:value={form.pushBranch} placeholder={form.baseBranch || 'main'} spellcheck="false" autocapitalize="off" autocomplete="off" list="branch-names" />
          </Field>
        </div>
        <datalist id="branch-names">{#each branches as b (b)}<option value={b}></option>{/each}</datalist>
      </Panel>

      <Panel labelledby="s-try">
        <PanelHeader title="Run" id="s-try" />
        <p class="desc">
          Press <em>Run</em> on the project to start the app from any of its branches, or <em>Try it</em> on a card in Testing, here or in Review &amp; push, to start that version. The branch is checked out on its own, outside your project folder, so autopilot and your own changes are left alone. Only one runs at a time.
        </p>
        <div class="fields">
          <Field label="App type" for="f-run-mode" layout="row" hint="Auto detects Tauri and Electron. Desktop apps open on the computer running Clauto, including when you start them from a phone.">
            <Select id="f-run-mode" label="App type" bind:value={form.runMode} options={[{ value: 'auto', label: 'Auto' }, { value: 'web', label: 'Web' }, { value: 'desktop', label: 'Desktop' }]} />
          </Field>
          <Field label="Run commands" for="f-run-0" layout="row" hint="Start the app. Several run side by side, such as a backend and a frontend. Dependencies aren't shared with your project folder, so install them here too.">
            <div class="cmds">
              {#each runRows as cmd, i (i)}
                <div class="pathrow">
                  <input
                    id="f-run-{i}"
                    class="input input-mono"
                    value={cmd}
                    oninput={(e) => setRun(i, e.currentTarget.value)}
                    placeholder={i === 0 ? 'npm install && npm run dev' : 'cd frontend && npm install && npm run dev'}
                    aria-label={runRows.length > 1 ? `Run command ${i + 1}` : undefined}
                    spellcheck="false"
                    autocapitalize="off"
                    autocomplete="off"
                  />
                  {#if runRows.length > 1}
                    <button type="button" class="btn btn-ghost btn-icon" aria-label="Remove run command {i + 1}" title="Remove" onclick={() => removeRun(i)}><Icon name="trash" size={16} /></button>
                  {/if}
                </div>
              {/each}
              <button type="button" class="btn btn-ghost btn-sm add-cmd" onclick={addRun}><Icon name="plus" size={15} />Add a command</button>
            </div>
          </Field>
          <Field
            label="App address"
            for="f-run-url"
            layout="row"
            hint={form.runMode === 'desktop' ? 'Not used for desktop apps.' : 'An address selects Web in Auto mode. Leave empty to detect the app type and use the first web address printed.'}
          >
            <input id="f-run-url" class="input input-mono" type="url" bind:value={form.runUrl} placeholder="http://localhost:5173" spellcheck="false" autocapitalize="off" autocomplete="off" />
          </Field>
        </div>
      </Panel>

      <Panel labelledby="s-auto">
        <PanelHeader title={simple() ? 'Card runs' : 'Autopilot'} id="s-auto" />
        <div class="trows">
          {#if !simple()}<Toggle bind:checked={form.enabled} label="Autopilot uses this project" hint="Turn off to pause it without removing anything." />{/if}
          <Toggle bind:checked={form.autoDone} label="Auto-Done when tests pass" hint="Otherwise cards stop in Testing for you to review." />
          <Toggle bind:checked={form.allowPush} label="Allow pushing task branches" hint="Pushes only clauto/* branches, never with force." />
        </div>
        <div class="subs">
          <section class="sub" aria-labelledby="sub-chat">
            <h3 class="sub-h" id="sub-chat">Chats</h3>
            <Field label="Continue the chat of the card before" for="f-chat" hint="Auto asks a small, cheap AI check whether the card is related to the one before; Always continues it; Never gives every card its own chat and branch. A card's #same-chat or #new-chat tag decides for itself.">
              <div class="numrow" id="f-chat">
                <Segmented options={chatOptions} bind:value={form.chat} label="Continue the chat of the card before" />
              </div>
            </Field>
            {#if form.chat !== 'never'}
              <Field label="Cards per chat" for="f-chatmax" hint="The most cards one chat holds before the next card starts a new one." error={shownNum('chatMaxCards')}>
                <div class="numrow"><input id="f-chatmax" class="input num" type="number" min="2" max="20" step="1" inputmode="numeric" bind:value={form.chatMaxCards} onblur={() => (touched.chatMaxCards = true)} /><span class="unit">cards at most</span></div>
              </Field>
            {/if}
          </section>
          <section class="sub" aria-labelledby="sub-self">
            <h3 class="sub-h" id="sub-self">Checking its work</h3>
            <Field label="Check each finished card" for="f-self" hint="Whether a finished card's own chat looks over its work. As in Settings follows the setting there; Always and Never decide for this project.">
              <div class="numrow" id="f-self"><Segmented options={selfOptions} bind:value={form.selfCheck} label="Check each finished card" /></div>
            </Field>
          </section>
          {#if !simple()}
          <section class="sub" aria-labelledby="sub-ideas">
            <h3 class="sub-h" id="sub-ideas">Icebox ideas</h3>
            <Toggle bind:checked={form.ideas} label="Keep autopilot's ideas in the Icebox" hint="Autopilot adds ideas it has for this project to its Icebox lane. Off: it adds none." />
          </section>
          <section class="sub" aria-labelledby="sub-daily">
            <h3 class="sub-h" id="sub-daily">Cards per day</h3>
            <Field label="Most cards autopilot starts per day" for="f-daily" hint="Counted for this project alone. 0 means no limit." error={shownNum('dailyCardLimit')}>
              <div class="numrow"><input id="f-daily" class="input num" type="number" min="0" max="500" step="1" inputmode="numeric" bind:value={form.dailyCardLimit} onblur={() => (touched.dailyCardLimit = true)} /><span class="unit">{form.dailyCardLimit === 0 ? 'No limit' : 'cards a day'}</span></div>
            </Field>
          </section>
          {/if}
          <section class="sub" aria-labelledby="sub-env">
            <h3 class="sub-h" id="sub-env">Environment</h3>
            <Field label="Extra environment variables" for="f-env" hint="One NAME=value per line; lines starting with # are skipped. Set for the AI, the test command and the run commands. Names starting with CLAUTO_ are not allowed." error={envError}>
              <textarea id="f-env" class="input input-mono env" rows="4" value={envText} oninput={(e) => onenv(e.currentTarget.value)} spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="NODE_ENV=development"></textarea>
            </Field>
          </section>
          <section class="sub" aria-labelledby="sub-icon">
            <h3 class="sub-h" id="sub-icon">Icon</h3>
            <Field label="Icon file" for="f-icon" hint="A picture inside the project folder, as a path from it, such as assets/logo.png. Leave empty to let Clauto find one.">
              <div class="pathrow">
                {#if id !== null}{#key iconRev}<span class="iprev" style="--c: {monogram(form.name || 'P').color}" aria-hidden="true" use:projectIcon={id}>{monogram(form.name || 'P').letters}</span>{/key}{/if}
                <input id="f-icon" class="input input-mono" bind:value={form.iconFile} placeholder="assets/logo.png" spellcheck="false" autocapitalize="off" autocomplete="off" />
              </div>
            </Field>
          </section>
        </div>
      </Panel>

      <Panel labelledby="s-perm">
        <PanelHeader title="Permissions" id="s-perm" />
        <div class="trows">
          <Toggle bind:checked={form.autoPermissions} label="Auto permissions" hint="Claude's safety check approves actions outside the list and refuses risky ones. Off: only listed rules are allowed." />
        </div>
        <p class="desc">
          {#if form.autoPermissions}
            Listed rules are allowed without a check; anything else goes through Claude's safety check. A card that gets refused goes to Blocked with the reason. Locked rules are always on. Pushing is always denied.
          {:else}
            Runs are unattended, so anything not listed is denied, and a card that needs it goes to Blocked with the reason. Locked rules are always on. Pushing is never on this list.
          {/if}
        </p>
        <ChipInput id="f-tools" bind:value={form.allowedTools} locked={lockedTools} {suggestions} label="Add a permission rule" placeholder="Add a rule, e.g. Bash(npm run lint:*)" />
      </Panel>

      <Panel labelledby="s-extra">
        <PanelHeader title="Extra instructions" id="s-extra" />
        <p class="desc">Added after the card text on every {simple() ? 'card run' : 'autopilot run'}, e.g. coding conventions. Leave empty to add nothing.</p>
        <textarea class="input extra" bind:value={form.extraInstructions} aria-labelledby="s-extra" placeholder="Use pnpm. Keep components small."></textarea>
      </Panel>
    </div>

    {#if id !== null}
      <aside class="aside" aria-label="Board and danger zone">
        {#if !embedded}
        <Panel labelledby="s-board">
          <PanelHeader title="Board" id="s-board">
            {#snippet actions()}
              <button type="button" class="btn btn-ghost btn-icon btn-sm" onclick={() => (editing = true)} aria-label="Edit board file" title="Edit the Markdown file" disabled={!board}>
                <Icon name="pencil" size={16} />
              </button>
              <button type="button" class="btn btn-ghost btn-icon btn-sm" onclick={refresh} aria-label="Refresh board" aria-busy={boardLoading || undefined} disabled={boardLoading}>
                {#if boardLoading}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}
              </button>
            {/snippet}
          </PanelHeader>
          {#if board}
            <ul class="lanes">
              {#each board.lanes as l (l.name)}
                <li class="lane">
                  <LaneChip lane={l.name} />
                  <span class="cnt tabular">{l.cards.length}</span>
                </li>
                {#if l.name.toLowerCase() === 'this week' && l.cards.length}
                  <li class="next">
                    {#each l.cards.slice(0, 5) as c, i (c.id ?? `${i}:${c.title}`)}<div class="nx" class:first={i === 0} title={c.section ? `${c.title} (${c.section})` : c.title}>{#if i === 0}<span class="nl">next</span>{/if}{c.title}{#if c.section}<span class="sec"> · {c.section}</span>{/if}</div>{/each}
                  </li>
                {/if}
                {#if l.name.toLowerCase() === 'testing' && l.cards.length && project}
                  <li class="next">
                    {#each l.cards.filter((c) => c.id) as c (c.id)}
                      <div class="tc">
                        <span class="nx first" title={c.title}>{c.title}</span>
                        <TryButton {project} cardId={c.id} title={c.title} />
                      </div>
                    {/each}
                  </li>
                {/if}
              {/each}
            </ul>
            <p class="desc list-note">Edit the file with <Icon name="pencil" size={12} />, or drop a .md file on this page to use it as the board.</p>
            {#if board.format === 'list'}
              <p class="desc list-note">A plain task list: every section's open tasks count as This week, top to bottom. Clauto adds Doing, Testing and Done sections at the end of the file as tasks get there, and moved tasks you had already ticked into Done when the list was connected.</p>
            {/if}
          {:else if boardLoading}
            <div class="stack-s"><Skeleton h={22} w="60%" /><Skeleton h={22} w="45%" /><Skeleton h={22} w="55%" /></div>
          {:else}
            <EmptyState compact icon="board" title="No board yet" description="Fix the board path above, create one, or drop a .md file on this page to see its lanes here." />
          {/if}
        </Panel>
        {/if}

        <!-- Not in the danger zone: it changes nothing here. -->
        <Panel labelledby="s-reuse">
          <PanelHeader title="Another project like this" id="s-reuse" eyebrow />
          <p class="confirm">Start a new project with these settings filled in. Its name, folder, board and icon are yours to set.</p>
          <div class="danger-acts">
            <button type="button" class="btn btn-secondary" onclick={() => go(`/projects/new?from=${id}`)}><Icon name="copy" size={16} />Copy these settings to a new project</button>
          </div>
        </Panel>

        <Panel labelledby="s-danger">
          <PanelHeader title="Danger zone" id="s-danger" eyebrow />
          {#if confirmDelete}
            <p class="confirm">Remove {form.name || 'this project'} from Clauto? Your repo and board aren't touched.</p>
            <div class="purge">
              <Toggle
                bind:checked={purge}
                label="Also delete this project's runs, tasks and history"
                hint={purge ? "Its runs, autopilot tasks and board history are erased from Clauto. This can't be undone." : 'Off: they stay in your Runs and Board history.'}
                disabled={removing}
              />
            </div>
            {#if removeError}<p class="remove-err" role="alert"><Icon name="circle-x" size={16} /><span>{removeError}</span></p>{/if}
            <div class="confirm-acts">
              <button type="button" class="btn btn-danger-solid" onclick={remove} disabled={removing} aria-busy={removing || undefined}>{#if removing}<Spinner size={16} />{/if}{purge ? 'Remove and delete data' : 'Remove'}</button>
              <button type="button" class="btn btn-ghost" onclick={() => ((confirmDelete = false), (purge = false), (removeError = ''))} disabled={removing}>Cancel</button>
            </div>
          {:else}
            <div class="danger-acts">
              <button type="button" class="btn btn-danger" onclick={() => (confirmDelete = true)}><Icon name="trash" size={16} />Remove project</button>
              <!-- Always here, so nothing moves when the board check comes back. -->
              <button type="button" class="btn btn-danger" onclick={() => ((deleteError = ''), (deleteAsk = true))} disabled={!check?.board} title={check?.board ? undefined : 'There is no board file to delete'}><Icon name="trash" size={16} />Delete board file</button>
            </div>
          {/if}
        </Panel>
      </aside>
    {/if}
  </form>

  {#if id === null}
    <!-- As wide as the single column of the new-project form above it. -->
    <FormBar mode="new" maxWidth="860px" {valid} {saving} onsave={save} onback={() => go('/projects')} />
  {:else}
    <FormBar mode="edit" visible={changed.length > 0} count={changed.length} {saving} onsave={save} onback={discard} />
  {/if}
{/if}

{#if reviewing && project}<ShipDialog {project} onclose={() => (reviewing = false)} />{/if}

{#if editing && project}<BoardEditor {project} onsaved={refresh} onclose={() => (editing = false)} />{/if}

<svelte:window {ondragenter} {ondragover} {ondragleave} {ondrop} />

{#if dragDepth > 0 && dropReady}
  <div class="dropzone" aria-hidden="true">
    <div class="dz-card"><Icon name="file-text" size={22} /><span>Drop a Markdown file to make it {id === null ? 'the new project' : (project?.name ?? 'this project')}'s board</span></div>
  </div>
{/if}

<Dialog bind:open={dropAsk} title={dropConflict ? 'Replace the file?' : `Use ${dropped?.name ?? 'this file'} as the board?`} size="sm" dismissible={!importing} onclose={() => ((dropped = null), (dropConflict = null))}>
  {#if dropConflict}
    <p class="note">{dropConflict} Replace it with the dropped {dropped?.name}? Clauto then uses it as the board.</p>
  {:else}
    <p class="note">Clauto saves it in <code>{dropFolder}</code> and reads and writes that file from now on. The current board file isn't changed or deleted.</p>
  {/if}
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (dropAsk = false)} disabled={importing}>Cancel</button>
    {#if dropConflict}
      <button type="button" class="btn btn-danger-solid" onclick={() => importDropped(true)} disabled={importing} aria-busy={importing || undefined}>{#if importing}<Spinner size={16} />{/if}Replace</button>
    {:else}
      <button type="button" class="btn btn-primary" onclick={() => importDropped()} disabled={importing} aria-busy={importing || undefined}>{#if importing}<Spinner size={16} />{/if}Use as board</button>
    {/if}
  {/snippet}
</Dialog>

<Dialog bind:open={newAsk} title="New board" size="sm" dismissible={!creating}>
  <p class="note">Clauto creates it in its own folder, <code>{appFolder}</code>, and uses it as {form.name.trim() || 'this project'}'s board.{id !== null && form.kanbanPath ? " The current board file isn't changed or deleted." : ''}</p>
  <p class="note sub">A Kanban board is for Obsidian's Kanban plugin; a task list is plain Markdown. You can edit either one here.</p>
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (newAsk = false)} disabled={!!creating}>Cancel</button>
    <button type="button" class="btn btn-secondary" onclick={() => newBoard('list')} disabled={!!creating} aria-busy={creating === 'list' || undefined}>{#if creating === 'list'}<Spinner size={16} />{:else}<Icon name="file-text" size={16} />{/if}Task list</button>
    <button type="button" class="btn btn-primary" onclick={() => newBoard('kanban')} disabled={!!creating} aria-busy={creating === 'kanban' || undefined}>{#if creating === 'kanban'}<Spinner size={16} />{:else}<Icon name="board" size={16} />{/if}Kanban board</button>
  {/snippet}
</Dialog>

<Dialog bind:open={deleteAsk} title="Delete the board file?" size="sm" dismissible={!deleting}>
  <p class="note">
    Clauto deletes <code>{check?.board}</code> from disk{cardCount ? `, with its ${plural(cardCount, 'card')}` : ''}. This can't be undone{inApp(check?.board) ? '' : ', and Obsidian and any synced copies lose the file too'}.
  </p>
  <div class="callout warn" role="note">
    <Icon name="alert" size={16} /><span><strong>Autopilot stops taking cards from {form.name || 'this project'}.</strong> It is left without a board and skipped until you create or choose a new one.</span>
  </div>
  {#if deleteError}<p class="remove-err" role="alert"><Icon name="circle-x" size={16} /><span>{deleteError}</span></p>{/if}
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (deleteAsk = false)} disabled={deleting}>Cancel</button>
    <button type="button" class="btn btn-danger-solid" onclick={deleteBoard} disabled={deleting} aria-busy={deleting || undefined}>{#if deleting}<Spinner size={16} />{/if}Delete board file</button>
  {/snippet}
</Dialog>

{#if browsing}
  <FolderPicker
    files={browsing === 'kanbanPath'}
    title={browsing === 'dir' ? 'Choose the project folder' : 'Choose the board file or its folder'}
    start={form[browsing]}
    onpick={(p) => {
      if (browsing) {
        form[browsing] = p;
        touched[browsing] = true;
      }
    }}
    onclose={() => (browsing = null)}
  />
{/if}

<style>
  .dropzone {
    position: fixed;
    inset: 12px;
    z-index: 55;
    display: grid;
    place-items: center;
    border: 2px dashed var(--usage);
    border-radius: var(--r-2xl);
    background: color-mix(in srgb, var(--usage-wash) 85%, transparent);
    backdrop-filter: var(--glass-blur-sm, blur(2px));
    pointer-events: none;
    animation: fade-in 120ms var(--ease-out);
  }
  .dz-card {
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: calc(100% - 32px);
    padding: 14px 18px;
    border-radius: var(--r-xl);
    background: var(--surface-raised);
    box-shadow: var(--e2);
    color: var(--usage-ink);
    font-weight: 600;
    text-align: center;
  }
  .dz-card :global(svg) {
    flex: none;
  }
  .note {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(21px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .note code {
    font-family: var(--font-mono);
    font-size: 0.9em;
    color: var(--ink-2);
  }
  .note.sub {
    margin-top: 8px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-3);
  }
  .danger-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .dropped {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    color: var(--ink-1);
  }
  .dropped :global(svg) {
    flex: none;
    color: var(--usage-ink);
  }
  .dn {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
  }
  .dn.plain {
    font-family: inherit;
  }
  .dl {
    margin-left: auto;
    flex: none;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .create {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 6px;
  }
  .create .btn {
    color: var(--ink-1);
  }
  .create-note {
    margin-top: 2px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
  }
  .list-note :global(svg) {
    display: inline;
    vertical-align: -1px;
  }
  .hint.override {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    color: var(--warning-ink);
  }
  .hint.override :global(svg) {
    flex: none;
    margin-top: 3px;
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }
  .layout.single {
    max-width: 860px;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  .stack-s {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .aside {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  @media (min-width: 1024px) {
    .layout:not(.single) {
      grid-template-columns: minmax(0, 1fr) 320px;
      gap: 20px;
    }
    .aside {
      position: sticky;
      top: calc(var(--topbar-h, 56px) + 16px);
    }
  }
  .fields {
    display: flex;
    flex-direction: column;
  }
  .fields > :global(.field:not(.field-row)) + :global(.field) {
    margin-top: 16px;
  }
  @media (max-width: 767.98px) {
    .fields {
      gap: 16px;
    }
  }
  /* Too narrow for the path and its buttons side by side (a project's Settings tab): the buttons go under the path. */
  .pathrow {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    min-width: 0;
  }
  .pathrow .input {
    flex: 1 1 220px;
    min-width: 0;
  }
  .pathrow .btn {
    flex-shrink: 0;
  }
  .cmds {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .add-cmd {
    align-self: flex-start;
    gap: 6px;
  }
  .top-err {
    margin-top: 0;
  }
  .soft {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .pnote {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--warning-ink);
  }
  .pnote.ok {
    color: var(--good-ink);
  }
  .pnote :global(svg) {
    flex: none;
  }
  .subs {
    display: flex;
    flex-direction: column;
    gap: 20px;
    margin-top: 18px;
    padding-top: 18px;
    border-top: 1px solid var(--line-subtle);
  }
  .sub {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .sub-h {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 650;
  }
  .numrow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
    min-width: 0;
  }
  .num {
    width: 96px;
  }
  .unit {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .env {
    display: block;
    width: 100%;
    min-height: 96px;
    padding: 10px 12px;
    resize: vertical;
    white-space: pre;
    overflow: auto;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
  }
  @media (pointer: coarse) {
    .env,
    .num {
      font-size: max(16px, calc(13px * var(--fs, 1)));
    }
  }
  .iprev {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 14px;
    font-weight: 700;
  }
  .callout {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 14px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
  }
  .callout :global(svg) {
    flex-shrink: 0;
    margin-top: 1.5px;
  }
  .callout.ok {
    background: var(--good-wash);
    color: var(--good-ink);
  }
  .callout.warn {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  .probs {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .probs .btn {
    margin-top: 6px;
    color: var(--ink-1);
  }
  .model {
    display: flex;
    flex-wrap: wrap;
    gap: 16px 32px;
    align-items: flex-start;
    /* the dial's names sit above its arc and reach out of its box: keep them clear of the field above */
    margin-top: 16px;
  }
  .dial {
    flex: 0 0 auto;
    margin-inline: auto;
    padding-inline: 28px;
    transition: opacity var(--dur-3);
  }
  .dial.dim {
    opacity: 0.4;
  }
  .pin {
    flex: 1 1 280px;
    min-width: 0;
  }
  .pin :global(.toggle-row) {
    padding-top: 0;
  }
  .pinned {
    display: grid;
    gap: 14px;
    margin-top: 6px;
    padding-top: 14px;
    border-top: 1px solid var(--line-subtle);
  }
  .effort {
    min-width: 0;
  }
  .effort .lbl {
    display: block;
    margin-bottom: 6px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    font-weight: 550;
  }
  .why {
    margin-top: 6px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
  }
  .why summary {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 24px;
    cursor: pointer;
    list-style: none;
    color: var(--usage-ink);
    border-radius: var(--r-xs);
  }
  .why summary::-webkit-details-marker {
    display: none;
  }
  .why summary :global(svg) {
    transition: transform var(--dur-2) var(--ease-out);
  }
  .why[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .why p {
    max-width: 64ch;
    margin-top: 4px;
  }
  .why code {
    font-family: var(--font-mono);
    color: var(--ink-2);
  }
  .trows > :global(.toggle-row) {
    padding: 14px 0;
  }
  .trows > :global(.toggle-row:first-child) {
    padding-top: 0;
  }
  .trows > :global(.toggle-row:last-child) {
    padding-bottom: 0;
  }
  .trows > :global(.toggle-row + .toggle-row) {
    border-top: 1px solid var(--line-subtle);
  }
  .desc {
    max-width: 72ch;
    margin: -4px 0 12px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-3);
  }
  .extra {
    display: block;
    width: 100%;
    min-height: 112px;
    padding: 10px 12px;
    resize: vertical;
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(22px * var(--fs, 1));
  }
  @media (pointer: coarse) {
    .extra {
      font-size: max(16px, calc(14px * var(--fs, 1))); /* iOS zooms the page on focus below 16px */
    }
  }
  .lanes {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .lane {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .cnt {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .next {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: -2px 0 2px 6px;
    padding-left: 12px;
    border-left: 1px solid var(--line);
  }
  .nx {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    color: var(--ink-3);
  }
  .tc {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    min-height: 36px;
  }
  .tc .nx {
    flex: 1;
    min-width: 0;
  }
  .nx.first {
    color: var(--ink-1);
    font-weight: 500;
  }
  .sec {
    color: var(--ink-4);
  }
  .list-note {
    margin: 12px 0 0;
  }
  .nl {
    margin-right: 6px;
    font-size: calc(11px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--usage-ink);
  }
  .confirm {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .confirm-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
  .purge {
    margin-top: 8px;
    padding-top: 4px;
    border-top: 1px solid var(--line-subtle);
  }
  .remove-err {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 8px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--critical-wash);
    color: var(--critical-ink);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .remove-err :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
  }
</style>
