<script lang="ts">
  import type { Project } from '../../../shared/types.ts';
  import Icon from './Icon.svelte';
  import Popover from '../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../ui/Menu.svelte';
  import { app, simple } from '../lib/store.svelte.ts';
  import { go } from '../lib/router.svelte.ts';

  // Which project a prompt runs in (or a read-only scratch folder). Popover on ≥768, bottom sheet on phones.
  let { projects, value = $bindable(null) }: { projects: Project[]; value: number | null } = $props();

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();
  const current = $derived(projects.find((p) => p.id === value) ?? null);
  const busyIn = $derived(app.state?.autopilot.mode === 'working' ? (app.state.autopilot.current?.projectId ?? null) : null);

  const items = $derived<MenuItem[]>([
    { id: 'none', label: 'No project', meta: 'scratch folder, read-only', icon: 'folder', checked: value === null },
    ...projects.map((p, i) => ({
      id: String(p.id),
      label: p.name,
      meta: simple() ? (busyIn === p.id ? 'card running' : '') : `#${i + 1}${!p.enabled ? ' · paused' : busyIn === p.id ? ' · autopilot working' : ''}`,
      icon: 'folder',
      checked: value === p.id,
    })),
    { id: 'manage', label: 'Manage projects', icon: 'settings', separator: true },
  ]);

  function select(item: MenuItem) {
    open = false;
    if (item.id === 'manage') return go('/projects');
    value = item.id === 'none' ? null : Number(item.id);
    trigger?.focus({ preventScroll: true });
  }
</script>

<button
  bind:this={trigger}
  type="button"
  class="select-trigger select-sm select-inline pp"
  aria-haspopup="listbox"
  aria-expanded={open}
  aria-label="Project: {current?.name ?? 'No project'}"
  onclick={() => (open = !open)}
  onkeydown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open = true; } }}
>
  <Icon name="folder" size={15} />
  <span class="pp-name">{current?.name ?? 'No project'}</span>
  <span class="select-chevron" aria-hidden="true"><Icon name="chevron-down" size={14} /></span>
</button>

<Popover bind:open anchor={trigger} placement="bottom-end" width={300} sheetOnPhone title="Run in a project" label="Project">
  <Menu {items} onselect={select} role="listbox" label="Project" />
</Popover>

<style>
  .pp {
    max-width: min(14rem, 52vw);
    min-width: 0;
  }
  /* Beside the provider menu: one width whichever project is picked (long names truncate), so the menu doesn't move. */
  @media (min-width: 768px) {
    .pp {
      width: 11.5rem;
    }
  }
  .pp-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
