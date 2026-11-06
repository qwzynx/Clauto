<script lang="ts">
  import type { Project, RunBranches } from '../../../../shared/types.ts';
  import { api } from '../../lib/api.ts';
  import { openPreview, previewFor, stopPreview, tryCard } from '../../lib/preview.ts';
  import { go } from '../../lib/router.svelte.ts';
  import { toast } from '../../lib/store.svelte.ts';
  import Icon from '../Icon.svelte';
  import Popover from '../../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../../ui/Menu.svelte';
  import Spinner from '../../ui/Spinner.svelte';

  // Run the project: pick a branch from the menu and its version of the app starts with the project's run
  // commands, in a checkout of its own (see server/src/autopilot/preview.ts). Then open it, switch branch or stop it.
  // `compact`: a running app is a pill with its port (the Cockpit's project cards), the branch behind its menu button.
  let { project, small = true, compact = false }: { project: Project; small?: boolean; compact?: boolean } = $props();

  const preview = $derived(previewFor(project.id));
  const live = $derived(!!preview && (preview.state === 'preparing' || preview.state === 'running'));
  const port = $derived.by(() => {
    if (!preview?.url) return '';
    try {
      const u = new URL(preview.url);
      return u.port ? `:${u.port}` : u.host;
    } catch {
      return preview.url;
    }
  });
  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();
  let list = $state<RunBranches | null>(null);
  let loading = $state(false);
  let failed = $state('');
  let busy = $state(false);
  let whyOpen = $state(false);
  let whyBtn = $state<HTMLButtonElement>();

  function toggle() {
    if (!project.runCommands.length) {
      toast('info', 'Add a run command first', `Tell Clauto how to start ${project.name} under “Run” in its settings.`);
      go(`/projects/${project.id}`);
      return;
    }
    open = !open;
    if (open) void load();
  }
  // Read each time the menu opens: branches come and go. What was read before shows meanwhile.
  async function load() {
    loading = !list;
    failed = '';
    try {
      list = await api.get<RunBranches>(`/projects/${project.id}/run-branches`);
    } catch (e) {
      failed = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  const items = $derived.by((): MenuItem[] => {
    if (!list) return [];
    const running = live ? preview!.branch : null;
    const notes = (b: string) =>
      [b === list!.base && 'base', b === list!.current && 'checked out', list!.remote.includes(b) && 'remote'].filter(Boolean).join(' · ') || undefined;
    return [
      ...list.branches.map((b) => ({ id: b, label: b, icon: 'branch', group: 'Branches', meta: notes(b), checked: running === b })),
      ...list.cards.map((c) => ({ id: c.branch, label: c.title, description: c.title === c.branch ? undefined : c.branch, icon: 'sparkle', group: 'Card branches', checked: running === c.branch })),
    ];
  });

  async function run(item: MenuItem) {
    open = false;
    busy = true;
    await tryCard(project, { branch: item.id }, item.label);
    busy = false;
    trigger?.focus({ preventScroll: true });
  }
  async function stop() {
    busy = true;
    await stopPreview(project.id);
    busy = false;
  }
</script>

<span class="run">
  {#if live && preview}
    {#if preview.url && compact}
      <button type="button" class="live" onclick={() => openPreview(preview)} title="Open {preview.url} · running {preview.branch}" aria-label="Open {project.name} ({preview.branch}) at {preview.url}">
        <span class="ld" aria-hidden="true"></span>{port}
      </button>
    {:else if preview.url}
      <button type="button" class="btn btn-secondary" class:btn-sm={small} onclick={() => openPreview(preview)} title="Open {preview.url}" aria-label="Open {project.name} ({preview.branch})">
        <Icon name="external" size={15} />Open
      </button>
    {:else if preview.mode === 'desktop' && preview.state === 'running'}
      <span class="status" title="The app runs on the computer running Clauto"><Icon name="play" size={14} />Running on desktop</span>
    {:else}
      <span class="status" title={preview.state === 'preparing' ? `Checking out ${preview.branch}` : `Running in ${preview.dir}`}>
        <Spinner size={13} label={preview.state === 'preparing' ? 'Checking out' : 'Starting'} /><span aria-hidden="true">{preview.state === 'preparing' ? 'Checking out…' : 'Starting…'}</span>
      </span>
    {/if}
    <button
      bind:this={trigger}
      type="button"
      class="btn btn-ghost branch"
      class:btn-sm={small}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label="Running {preview.branch}. Choose a branch to run"
      title="Running {preview.branch}{preview.commands > 1 ? ` with ${preview.commands} commands` : ''}. Choose another branch"
      onclick={toggle}
    >
      <Icon name="branch" size={14} />{#if !compact}<span class="bname">{preview.branch}</span>{/if}<Icon name="chevron-down" size={13} />
    </button>
    <button type="button" class="btn btn-ghost btn-icon" class:btn-sm={small} onclick={stop} disabled={busy} aria-label="Stop {project.name}" title="Stop the app">
      <Icon name="stop" size={14} />
    </button>
  {:else}
    <button
      bind:this={trigger}
      type="button"
      class="btn btn-secondary"
      class:btn-sm={small}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-busy={busy || undefined}
      disabled={busy}
      title="Run the app from a branch"
      onclick={toggle}
      onkeydown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!open) toggle();
        }
      }}
    >
      {#if busy}<Spinner size={14} />{:else}<Icon name="play" size={14} />{/if}Run<Icon name="chevron-down" size={13} />
    </button>
    {#if preview?.error}
      <button bind:this={whyBtn} type="button" class="btn btn-ghost why" class:btn-sm={small} aria-haspopup="dialog" aria-expanded={whyOpen} aria-label="Why {project.name} stopped" onclick={() => (whyOpen = !whyOpen)}>
        <Icon name="alert" size={15} />Why?
      </button>
      <Popover bind:open={whyOpen} anchor={whyBtn} placement="bottom-end" width={360} sheetOnPhone title="Why it stopped" label="Why it stopped">
        <pre class="why-text">{preview.branch}: {preview.error}</pre>
      </Popover>
    {/if}
  {/if}
</span>

<Popover bind:open anchor={trigger} placement="bottom-end" width={320} sheetOnPhone title="Run {project.name}" label="Choose a branch to run">
  <div class="pick">
    {#if loading}
      <p class="note"><Spinner size={14} />Reading branches…</p>
    {:else if failed}
      <p class="note warn"><Icon name="alert" size={14} />{failed}</p>
    {:else if !items.length}
      <p class="note">No branches here. Check the project folder in its settings.</p>
    {:else}
      <Menu {items} onselect={run} label="Branches of {project.name}" />
    {/if}
    <p class="foot">
      {project.runCommands.length > 1 ? `Starts ${project.runCommands.length} run commands side by side` : 'Starts the run command'} in a separate checkout. Your project folder isn’t touched.
    </p>
  </div>
</Popover>

<style>
  .run {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
  }
  .run .btn {
    gap: 6px;
  }
  .branch {
    min-width: 0;
    font-family: var(--font-mono);
    font-size: calc(12.5px * var(--fs, 1));
  }
  .bname {
    max-width: 16ch;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 0 6px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
    white-space: nowrap;
  }
  .why {
    color: var(--warning-ink);
  }
  .live {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: var(--ctl-sm);
    padding: 0 10px 0 8px;
    border-radius: var(--r-sm);
    background: var(--good-wash);
    color: var(--good-ink);
    font-family: var(--font-mono);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 600;
    white-space: nowrap;
  }
  .live:hover {
    background: color-mix(in srgb, var(--good) 22%, transparent);
  }
  .ld {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 3px var(--good-wash);
  }
  .why-text {
    margin: 0;
    padding: 12px;
    max-height: 40dvh;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
  }
  .pick {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px;
  }
  .pick :global(.menu) {
    max-height: min(360px, 50dvh);
    overflow-y: auto;
  }
  .note {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 10px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .note.warn {
    color: var(--warning-ink);
  }
  .foot {
    margin: 0;
    padding: 8px 10px 4px;
    border-top: 1px solid var(--line-subtle);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
  }
</style>
