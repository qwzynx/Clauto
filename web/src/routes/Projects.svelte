<script lang="ts">
  import type { Project } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { providerColor, providerName } from '../lib/format.ts';
  import Icon from '../components/Icon.svelte';
  import ShipDialog from '../components/ShipDialog.svelte';

  let list = $state<Project[]>([]);
  $effect(() => {
    list = [...(app.state?.projects ?? [])];
  });

  let reviewing = $state<Project | null>(null);
  const ready = (id: number) => app.state?.boards.find((b) => b.projectId === id)?.ready ?? 0;

  let dragIndex = $state<number | null>(null);
  let overIndex = $state<number | null>(null);

  async function saveOrder(next: Project[]) {
    list = next;
    try {
      await api.post('/projects/reorder', { ids: next.map((p) => p.id) });
    } catch (e) {
      toast('error', 'Could not reorder', (e as Error).message);
    }
  }
  function moveBy(i: number, d: number) {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    saveOrder(next);
  }
  function drop() {
    if (dragIndex === null || overIndex === null || dragIndex === overIndex) return reset();
    const next = [...list];
    const [item] = next.splice(dragIndex, 1);
    next.splice(overIndex, 0, item);
    reset();
    saveOrder(next);
  }
  function reset() {
    dragIndex = null;
    overIndex = null;
  }
  async function toggle(p: Project) {
    await api.put(`/projects/${p.id}`, { enabled: !p.enabled }).catch((e) => toast('error', 'Could not update', e.message));
  }
</script>

<div class="flex flex-wrap items-end gap-3">
  <div class="mr-auto">
    <h1 class="text-xl font-semibold tracking-tight">Projects</h1>
    <p class="mt-0.5 text-sm text-ink-2">Autopilot works through them top to bottom. Drag to change priority.</p>
  </div>
  <a href="#/projects/new" class="btn btn-primary"><Icon name="plus" size={16} /> Add project</a>
</div>

{#if !list.length}
  <div class="card mt-5 p-10 text-center">
    <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-surface-2"><Icon name="folder" size={22} /></div>
    <h2 class="mt-3 font-semibold">No projects yet</h2>
    <p class="mx-auto mt-1 max-w-sm text-sm text-ink-2">A project is a git repository plus the Obsidian Kanban board Clauto should work from.</p>
    <a href="#/projects/new" class="btn btn-primary mt-4">Add your first project</a>
  </div>
{:else}
  <ol class="mt-5 space-y-2" ondragover={(e) => e.preventDefault()}>
    {#each list as p, i (p.id)}
      <li
        class="card flex items-center gap-3 p-3 transition-all sm:p-4 {dragIndex === i ? 'opacity-40' : ''} {overIndex === i && dragIndex !== i ? 'ring-2 ring-ink/20' : ''}"
        draggable="true"
        ondragstart={(e) => {
          dragIndex = i;
          e.dataTransfer?.setData('text/plain', String(p.id));
        }}
        ondragenter={() => (overIndex = i)}
        ondragend={drop}
      >
        <span class="hidden cursor-grab text-ink-3 sm:block" title="Drag to reorder"><Icon name="grip" /></span>
        <span class="tabular w-6 text-center text-lg font-semibold text-ink-3">{i + 1}</span>
        <div class="min-w-0 flex-1">
          <a href="#/projects/{p.id}" class="flex items-center gap-2 font-medium hover:underline">
            <span class="h-2 w-2 shrink-0 rounded-full" style="background: {providerColor(p.provider)}"></span>
            <span class="truncate" class:line-through={!p.enabled}>{p.name}</span>
          </a>
          <div class="mt-0.5 truncate font-mono text-xs text-ink-3" title={p.dir}>{p.dir || 'no folder set'}</div>
          <div class="mt-1 flex flex-wrap gap-x-3 text-xs text-ink-3">
            <span>{providerName(p.provider)}{p.model ? ` · ${p.model}` : ''}</span>
            {#if p.testCommand}<span class="font-mono">{p.testCommand}</span>{/if}
            {#if p.allowPush}<span class="text-serious">push allowed</span>{/if}
            {#if p.autoDone}<span>auto-Done</span>{/if}
          </div>
        </div>
        <div class="flex flex-col gap-1 sm:hidden">
          <button class="btn h-7 px-1.5" onclick={() => moveBy(i, -1)} disabled={i === 0} aria-label="Move up"><Icon name="down" size={14} class="rotate-180" /></button>
          <button class="btn h-7 px-1.5" onclick={() => moveBy(i, 1)} disabled={i === list.length - 1} aria-label="Move down"><Icon name="down" size={14} /></button>
        </div>
        <button class="btn h-8 px-2.5 text-[13px]" onclick={() => (reviewing = p)} aria-label="Review and push {p.name}" title="Review and push finished cards">
          <Icon name="branch" size={15} /><span class="hidden sm:inline">Review &amp; push</span>
          {#if ready(p.id)}<span class="tabular rounded-full bg-ink px-1.5 text-[11px] leading-4 text-ink-inverse">{ready(p.id)}</span>{/if}
        </button>
        <button class="chip hidden sm:inline-flex" aria-pressed={p.enabled} onclick={() => toggle(p)}>{p.enabled ? 'Enabled' : 'Paused'}</button>
        <a href="#/projects/{p.id}" class="btn btn-ghost px-2" aria-label="Edit {p.name}"><Icon name="chevron" /></a>
      </li>
    {/each}
  </ol>
{/if}

{#if reviewing}<ShipDialog project={reviewing} onclose={() => (reviewing = null)} />{/if}
