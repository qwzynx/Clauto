<script lang="ts">
  import type { RunSummary } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app } from '../lib/store.svelte.ts';
  import { ago, pct, range } from '../lib/format.ts';

  let runs = $state<RunSummary[]>([]);
  let kind = $state<'' | 'prompt' | 'task' | 'ideas'>('');

  $effect(() => {
    void Object.keys(app.finished).length;
    api.get<RunSummary[]>(`/runs?limit=200${kind ? `&kind=${kind}` : ''}`).then((r) => (runs = r)).catch(() => {});
  });

  const statusColor = { running: 'var(--warning)', done: 'var(--good)', error: 'var(--critical)', killed: 'var(--neutral)' } as const;
</script>

<h1 class="page-title">Runs</h1>
<p class="mt-1 text-sm text-ink-2">Every prompt and task run, with its estimate and what it actually used.</p>

<div class="mt-4 flex gap-2">
  {#each [['', 'All'], ['prompt', 'Prompts'], ['task', 'Tasks'], ['ideas', 'Ideas']] as [k, l]}
    <button class="chip" aria-pressed={kind === k} onclick={() => (kind = k as typeof kind)}>{l}</button>
  {/each}
</div>

<div class="card rise mt-4 overflow-hidden">
  {#if !runs.length}
    <p class="p-8 text-center text-sm text-ink-3">No runs yet.</p>
  {/if}
  <ul class="divide-y divide-line">
    {#each runs as r (r.id)}
      <li>
        <a href="#/runs/{r.id}" class="group flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-surface-2/70">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]" style="background: color-mix(in srgb, {statusColor[r.status]} 14%, transparent)" title={r.status}>
            <span class="h-2 w-2 rounded-full {r.status === 'running' ? 'animate-pulse' : ''}" style="background: {statusColor[r.status]}; box-shadow: 0 0 8px {statusColor[r.status]}"></span>
          </span>
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm font-medium">{r.prompt.split('\n')[0]}</div>
            <div class="mt-0.5 flex flex-wrap gap-x-2 text-xs text-ink-3">
              <span>{r.model} · {r.effort}</span>
              <span>· {r.kind}</span>
              <span>· {ago(r.startedAt, app.now)}</span>
              {#if r.status !== 'done'}<span>· {r.status}</span>{/if}
            </div>
          </div>
          <div class="tabular text-right text-xs transition-transform group-hover:-translate-x-0.5">
            <div class="font-semibold text-ink">{pct(r.actualWindow, 2)}</div>
            {#if r.estimate?.window}<div class="text-ink-3">est {range(r.estimate.window.lo, r.estimate.window.hi)}</div>{/if}
          </div>
        </a>
      </li>
    {/each}
  </ul>
</div>
