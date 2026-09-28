<script lang="ts">
  import type { BoardEvent } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app } from '../lib/store.svelte.ts';
  import EventRow from '../components/EventRow.svelte';

  let events = $state<BoardEvent[]>([]);
  let loading = $state(true);
  let projectId = $state<number | ''>('');
  let actor = $state<'all' | 'ai' | 'user'>('all');
  let lane = $state('');

  async function load() {
    loading = true;
    events = await api.get<BoardEvent[]>(`/history?limit=1000${projectId ? `&projectId=${projectId}` : ''}`).catch(() => []);
    loading = false;
  }
  $effect(() => {
    void projectId;
    void app.lastBoardEvent;
    load();
  });

  const shown = $derived(events.filter((e) => (actor === 'all' || e.actor === actor) && (!lane || e.toLane.toLowerCase() === lane)));
  const groups = $derived.by(() => {
    const out: { day: string; items: BoardEvent[] }[] = [];
    for (const e of shown) {
      const day = new Date(e.ts).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
      if (out.at(-1)?.day !== day) out.push({ day, items: [] });
      out.at(-1)!.items.push(e);
    }
    return out;
  });
</script>

<div class="flex flex-wrap items-end gap-3">
  <div class="mr-auto">
    <h1 class="page-title">Board history</h1>
    <p class="mt-1 text-sm text-ink-2">Every card move, by you or by Clauto.</p>
  </div>
</div>

<!-- filters, one row above the list -->
<div class="mt-4 flex flex-wrap items-center gap-2">
  <select class="input h-8 w-auto text-[13px]" bind:value={projectId} aria-label="Project">
    <option value="">All projects</option>
    {#each app.state?.projects ?? [] as p}<option value={p.id}>{p.name}</option>{/each}
  </select>
  {#each [['all', 'Everyone'], ['ai', 'Clauto'], ['user', 'You']] as [k, l]}
    <button class="chip" aria-pressed={actor === k} onclick={() => (actor = k as typeof actor)}>{l}</button>
  {/each}
  <span class="mx-1 h-5 w-px bg-line"></span>
  {#each ['doing', 'blocked', 'testing', 'done'] as l}
    <button class="chip capitalize" aria-pressed={lane === l} onclick={() => (lane = lane === l ? '' : l)}>→ {l}</button>
  {/each}
</div>

<div class="mt-5 space-y-6">
  {#if loading && !events.length}
    <div class="card h-32 animate-pulse"></div>
  {:else if !groups.length}
    <p class="card p-8 text-center text-sm text-ink-3">No card moves match.</p>
  {/if}
  {#each groups as g, gi}
    <section class="rise" style="--i: {Math.min(gi, 8)}">
      <div class="label mb-2 px-1">{g.day}</div>
      <div class="card divide-y divide-line overflow-hidden">
        {#each g.items as e (e.id)}
          <div class="p-4 transition-colors hover:bg-surface-2/50"><EventRow event={e} /></div>
        {/each}
      </div>
    </section>
  {/each}
</div>
