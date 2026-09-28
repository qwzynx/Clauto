<script lang="ts">
  import type { Project } from '../../../shared/types.ts';
  import Icon from './Icon.svelte';
  import { providerColor } from '../lib/format.ts';

  let { projects, value = $bindable(null) }: { projects: Project[]; value: number | null } = $props();
  let open = $state(false);
  const current = $derived(projects.find((p) => p.id === value) ?? null);

  function pick(id: number | null) {
    value = id;
    open = false;
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && (open = false)} />

<div class="relative">
  <button type="button" class="btn h-8 max-w-[14rem] gap-2 px-2.5 text-[13px]" onclick={() => (open = !open)} aria-haspopup="listbox" aria-expanded={open}>
    <Icon name="folder" size={15} />
    <span class="truncate">{current?.name ?? 'No project'}</span>
    <Icon name="down" size={14} class="text-ink-3" />
  </button>
  {#if open}
    <button class="fixed inset-0 z-30 cursor-default" aria-label="Close" onclick={() => (open = false)}></button>
    <div class="card absolute top-10 left-0 z-40 w-72 p-1.5" role="listbox">
      <button class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-surface-2" onclick={() => pick(null)} role="option" aria-selected={value === null}>
        <span class="h-2 w-2 rounded-full bg-neutral"></span>
        <span class="flex-1">No project <span class="text-ink-3">· scratch folder, read-only</span></span>
        {#if value === null}<Icon name="check" size={15} />{/if}
      </button>
      {#each projects as p, i}
        <button class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-surface-2" onclick={() => pick(p.id)} role="option" aria-selected={value === p.id}>
          <span class="h-2 w-2 rounded-full" style="background: {providerColor(p.provider)}"></span>
          <span class="flex-1 truncate">{p.name}</span>
          <span class="tabular text-xs text-ink-3">#{i + 1}</span>
          {#if value === p.id}<Icon name="check" size={15} />{/if}
        </button>
      {/each}
      <div class="my-1 border-t border-line"></div>
      <a href="#/projects" class="flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-ink-2 hover:bg-surface-2"><Icon name="settings" size={15} /> Manage projects</a>
    </div>
  {/if}
</div>
