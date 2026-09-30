<script lang="ts">
  import { onMount } from 'svelte';
  import type { BoardView, Effort, Project, ProjectConfig } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { go } from '../lib/router.svelte.ts';
  import Icon from '../components/Icon.svelte';
  import Toggle from '../components/Toggle.svelte';
  import ChipInput from '../components/ChipInput.svelte';
  import UsageDial from '../components/UsageDial.svelte';
  import LaneChip from '../components/LaneChip.svelte';
  import ShipDialog from '../components/ShipDialog.svelte';
  import FolderPicker from '../components/FolderPicker.svelte';

  let { id }: { id: number | null } = $props();

  const blank: ProjectConfig = {
    name: '',
    dir: '',
    kanbanPath: '',
    testCommand: '',
    dial: 0.5,
    allowedTools: [],
    extraInstructions: '',
    baseBranch: 'main',
    pushBranch: '',
    allowPush: false,
    autoDone: false,
    enabled: true,
  };

  let form = $state<ProjectConfig>({ ...blank });
  let pinModel = $state(false);
  let saving = $state(false);
  let check = $state<{ ok: boolean; problems: string[]; board: string | null; missingLanes: string[] } | null>(null);
  let board = $state<BoardView | null>(null);
  let defaults = $state<string[]>([]);
  let models = $state<string[]>([]);
  let branches = $state<string[]>([]);
  let confirmDelete = $state(false);
  let reviewing = $state(false);
  let browsing = $state<'dir' | 'kanbanPath' | null>(null);

  // Open the device's own file dialog; fall back to the in-app browser when the server can't show one
  // (e.g. Clauto is opened from a phone, or the server has no display).
  async function browse(field: 'dir' | 'kanbanPath') {
    const title = field === 'dir' ? 'Choose the project folder' : 'Choose the Kanban board file';
    try {
      const r = await api.post<{ path?: string; cancelled?: boolean; unsupported?: boolean }>('/api/pick-path', {
        kind: field === 'dir' ? 'dir' : 'file',
        title,
        start: form[field],
      });
      if (r.path) form[field] = r.path;
      if (r.path || r.cancelled) return;
    } catch {
      // fall through to the in-app browser
    }
    browsing = field;
  }
  const project = $derived(id === null ? undefined : app.state?.projects.find((p) => p.id === id));
  const ready = $derived(app.state?.boards.find((b) => b.projectId === id)?.ready ?? 0);

  onMount(async () => {
    api.get<{ defaultTools: string[] }>('/system').then((s) => (defaults = s.defaultTools)).catch(() => {});
    api.get<string[]>('/models').then((m) => (models = m)).catch(() => {});
    if (id !== null) {
      const p = app.state?.projects.find((x) => x.id === id);
      if (p) {
        const { id: _i, priority: _p, ...cfg } = p as Project;
        form = { ...blank, ...cfg };
        pinModel = !!(p.model || p.effort);
      }
      refresh();
      api.get<string[]>(`/projects/${id}/branches`).then((b) => (branches = b)).catch(() => {});
    }
  });

  async function refresh() {
    if (id === null) return;
    check = await api.get<typeof check>(`/projects/${id}/check`).catch(() => null);
    board = check?.board ? await api.get<BoardView>(`/projects/${id}/board`).catch(() => null) : null;
  }

  async function save() {
    saving = true;
    const body: ProjectConfig = { ...form };
    if (!pinModel) {
      delete body.model;
      delete body.effort;
    }
    try {
      if (id === null) {
        const p = await api.post<Project>('/projects', body);
        toast('info', 'Project added', p.name);
        go(`/projects/${p.id}`);
      } else {
        await api.put(`/projects/${id}`, body);
        toast('info', 'Saved', form.name);
        refresh();
      }
    } catch (e) {
      toast('error', 'Could not save', (e as Error).message);
    } finally {
      saving = false;
    }
  }

  async function initBoard() {
    try {
      board = await api.post<BoardView>(`/projects/${id}/board/init`);
      toast('info', 'Board ready', 'The standard lanes are on the board.');
      refresh();
    } catch (e) {
      toast('error', 'Could not set up the board', (e as Error).message);
    }
  }

  async function remove() {
    await api.del(`/projects/${id}`);
    toast('info', 'Project removed', form.name);
    go('/projects');
  }

  const efforts: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
  const modelOptions = $derived([...new Set([...(app.state?.settings.ladder.map((r) => r.model) ?? []), ...models])]);
  const lockedTools = $derived(form.testCommand.trim() ? [...defaults, `Bash(${form.testCommand.trim()}:*)`] : defaults);
  const suggestions = ['Bash(npm run lint:*)', 'Bash(npm run build:*)', 'Bash(npm install:*)', 'Bash(pnpm *)', 'Bash(cargo build:*)', 'Bash(cargo test:*)', 'Bash(python -m pytest:*)', 'Bash(make:*)', 'WebFetch', 'WebSearch'];
</script>

<a href="#/projects" class="inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink"><Icon name="chevron" size={14} class="rotate-180" /> Projects</a>
<div class="mt-2 flex flex-wrap items-center gap-3">
  <h1 class="mr-auto page-title">{id === null ? 'New project' : form.name || 'Project'}</h1>
  {#if project}
    <button type="button" class="btn" onclick={() => (reviewing = true)}>
      <Icon name="branch" size={16} /> Review &amp; push
      {#if ready}<span class="tabular rounded-full bg-ink px-1.5 text-[11px] leading-4 text-ink-inverse">{ready}</span>{/if}
    </button>
  {/if}
</div>

<form
  class="mt-5 grid gap-4 lg:grid-cols-3"
  onsubmit={(e) => {
    e.preventDefault();
    save();
  }}
>
  <div class="space-y-4 lg:col-span-2">
    <section class="card p-5">
      <h2 class="font-semibold">Where</h2>
      <div class="mt-4 grid gap-4">
        <label class="block">
          <span class="text-sm font-medium">Name</span>
          <input class="input mt-1.5" bind:value={form.name} placeholder="My app" required />
        </label>
        <label class="block">
          <span class="text-sm font-medium">Project folder</span>
          <span class="block text-[13px] text-ink-3">Absolute path to the git repository. The AI works only here.</span>
          <div class="mt-1.5 flex gap-2">
            <input class="input mono flex-1" bind:value={form.dir} placeholder="/home/you/code/my-app" required spellcheck="false" />
            <button type="button" class="btn" onclick={() => browse('dir')}><Icon name="folder" size={16} /> Browse</button>
          </div>
        </label>
        <label class="block">
          <span class="text-sm font-medium">Kanban board</span>
          <span class="block text-[13px] text-ink-3">The Obsidian Kanban .md file, or the folder it's in. Clauto reads and writes only this file in your vault.</span>
          <div class="mt-1.5 flex gap-2">
            <input class="input mono flex-1" bind:value={form.kanbanPath} placeholder="/home/you/Vault/Projects/My app/Board.md" required spellcheck="false" />
            <button type="button" class="btn" onclick={() => browse('kanbanPath')}><Icon name="folder" size={16} /> Browse</button>
          </div>
        </label>
      </div>
      {#if check}
        <div class="mt-4 rounded-xl border border-line bg-surface-2 p-3 text-sm">
          {#if check.ok}
            <div class="flex items-center gap-2"><span class="text-good"><Icon name="check" size={16} /></span> Repository and board look good.</div>
          {:else}
            {#each check.problems as p}<div class="flex items-start gap-2 py-0.5"><span class="mt-0.5 text-serious"><Icon name="alert" size={15} /></span>{p}</div>{/each}
            {#if check.missingLanes.length || !check.board}
              <button type="button" class="btn mt-2 h-8 text-[13px]" onclick={initBoard}><Icon name="board" size={15} /> {check.board ? 'Add missing lanes' : 'Create board'}</button>
            {/if}
          {/if}
        </div>
      {/if}
    </section>

    <section class="card p-5">
      <h2 class="font-semibold">How the AI works on cards</h2>
      <div class="mt-4 grid items-start gap-6 sm:grid-cols-[auto_1fr]">
        <div class="flex flex-col items-center" class:opacity-40={pinModel}>
          <UsageDial
            bind:value={form.dial}
            size={190}
            labels={{ balanced: 'Auto' }}
            caption={pinModel ? 'pinned' : form.dial < 0.34 ? 'leaner' : form.dial < 0.67 ? 'auto' : 'stronger'}
            sub="per card"
          />
        </div>
        <div>
          <Toggle bind:checked={pinModel} label="Pin a model and effort" hint="Otherwise, on Auto the autopilot sizes up each card and picks the model and effort it needs, anywhere from the cheapest to the strongest in Settings. Low and Max lean cheaper or stronger. A card can always choose its own with a tag like #opus max." />
          {#if pinModel}
            <div class="mt-2 grid gap-3 sm:grid-cols-2">
              <select class="input h-9 text-sm" bind:value={form.model} aria-label="Model">
                <option value={undefined}>Choose model…</option>
                {#each modelOptions as m}<option value={m}>{m}</option>{/each}
              </select>
              <div class="flex flex-wrap gap-1.5">
                {#each efforts as e}<button type="button" class="chip" aria-pressed={form.effort === e} onclick={() => (form.effort = e)}>{e}</button>{/each}
              </div>
            </div>
          {/if}
          <label class="mt-4 block">
            <span class="text-sm font-medium">Test command</span>
            <span class="block text-[13px] text-ink-3">Runs after each card. A second failure sends the card to Blocked.</span>
            <input class="input mono mt-1.5" bind:value={form.testCommand} placeholder="npm test" spellcheck="false" />
          </label>
          <label class="mt-4 block">
            <span class="text-sm font-medium">Base branch</span>
            <input class="input mono mt-1.5" bind:value={form.baseBranch} placeholder="main" spellcheck="false" list="branch-names" />
          </label>
          <label class="mt-4 block">
            <span class="text-sm font-medium">Push branch</span>
            <span class="block text-[13px] text-ink-3">
              Where <em>Review &amp; push</em> merges finished cards and pushes them, and where new cards start. Sharing the repo with others? Pick a branch of your own, e.g.
              <code class="font-mono">you/autopilot</code>; it's created from the base branch if it doesn't exist yet. Leave empty to use the base branch.
            </span>
            <input class="input mono mt-1.5" bind:value={form.pushBranch} placeholder={form.baseBranch || 'main'} spellcheck="false" list="branch-names" />
          </label>
          <datalist id="branch-names">{#each branches as b}<option value={b}></option>{/each}</datalist>
        </div>
      </div>
    </section>

    <section class="card p-5">
      <h2 class="font-semibold">Allowed permissions</h2>
      <p class="mt-1 text-[13px] text-ink-3">
        Runs are unattended, so anything not listed is denied, and a card that needs it goes to Blocked with the reason. Locked rules are always on. Pushing is never on this list.
      </p>
      <div class="mt-3">
        <ChipInput bind:value={form.allowedTools} locked={lockedTools} {suggestions} placeholder="Add a rule, e.g. Bash(npm run lint:*)" />
      </div>
    </section>

    <section class="card p-5">
      <h2 class="font-semibold">Extra instructions</h2>
      <p class="mt-1 text-[13px] text-ink-3">Added after the card text on every autopilot run, e.g. coding conventions. Leave empty to add nothing.</p>
      <textarea class="input mt-3 h-28 py-2.5 text-sm" bind:value={form.extraInstructions} placeholder="Use pnpm. Keep components small."></textarea>
    </section>
  </div>

  <div class="space-y-4">
    <section class="card p-5">
      <h2 class="font-semibold">Flow</h2>
      <div class="mt-2 divide-y divide-line">
        <Toggle bind:checked={form.enabled} label="Autopilot uses this project" />
        <Toggle bind:checked={form.autoDone} label="Auto-Done when tests pass" hint="Otherwise cards stop in Testing for you to review." />
        <Toggle bind:checked={form.allowPush} label="Allow pushing task branches" hint="Pushes only clauto/* branches, never with force." />
      </div>
      <button class="btn btn-primary mt-4 w-full" type="submit" disabled={saving}>{id === null ? 'Add project' : 'Save changes'}</button>
    </section>

    {#if board}
      <section class="card p-5">
        <h2 class="flex items-center justify-between font-semibold">Board <button type="button" class="text-ink-3 hover:text-ink" onclick={refresh} aria-label="Refresh board"><Icon name="refresh" size={15} /></button></h2>
        <ul class="mt-3 space-y-2">
          {#each board.lanes as l}
            <li class="flex items-start gap-2">
              <LaneChip lane={l.name} />
              <span class="tabular ml-auto text-sm text-ink-2">{l.cards.length}</span>
            </li>
            {#if l.name.toLowerCase() === 'this week' && l.cards.length}
              <li class="ml-2 space-y-1 border-l border-line pl-3">
                {#each l.cards.slice(0, 5) as c, i}<div class="truncate text-[13px] {i === 0 ? 'font-medium' : 'text-ink-3'}">{i === 0 ? 'next: ' : ''}{c.title}</div>{/each}
              </li>
            {/if}
          {/each}
        </ul>
      </section>
    {/if}

    {#if id !== null}
      <section class="card p-5">
        {#if confirmDelete}
          <p class="text-sm">Remove this project from Clauto? Your repo and board aren't touched.</p>
          <div class="mt-3 flex gap-2"><button type="button" class="btn btn-danger" onclick={remove}>Remove</button><button type="button" class="btn btn-ghost" onclick={() => (confirmDelete = false)}>Cancel</button></div>
        {:else}
          <button type="button" class="btn btn-ghost btn-danger -ml-2" onclick={() => (confirmDelete = true)}><Icon name="trash" size={15} /> Remove project</button>
        {/if}
      </section>
    {/if}
  </div>
</form>

{#if reviewing && project}<ShipDialog {project} onclose={() => (reviewing = false)} />{/if}

{#if browsing}
  <FolderPicker
    files={browsing === 'kanbanPath'}
    title={browsing === 'dir' ? 'Choose the project folder' : 'Choose the board file or its folder'}
    start={form[browsing]}
    onpick={(p) => {
      if (browsing) form[browsing] = p;
    }}
    onclose={() => (browsing = null)}
  />
{/if}
