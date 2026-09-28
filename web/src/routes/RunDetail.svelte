<script lang="ts">
  import type { RunSummary } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app } from '../lib/store.svelte.ts';
  import { dateTime, pct, range, providerName } from '../lib/format.ts';
  import Icon from '../components/Icon.svelte';

  let { id }: { id: number } = $props();
  type Detail = RunSummary & { log: string; tokens: Record<string, number> | null; appended: string };
  let run = $state<Detail | null>(null);
  let error = $state('');

  $effect(() => {
    void app.finished[id];
    api.get<Detail>(`/runs/${id}`).then((r) => (run = r)).catch((e) => (error = e.message));
  });

  const live = $derived(app.logs[id] ?? []);
</script>

<a href="#/runs" class="inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink"><Icon name="chevron" size={14} class="rotate-180" /> Runs</a>

{#if error}
  <p class="mt-4 text-critical">{error}</p>
{:else if run}
  <h1 class="mt-2 text-xl font-semibold tracking-tight">Run #{run.id}</h1>
  <div class="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
    {#each [['Model', `${run.model} · ${run.effort}`], ['Provider', providerName(run.provider)], ['Used', `${pct(run.actualWindow, 2)} of 5h`], ['Estimated', run.estimate?.window ? range(run.estimate.window.lo, run.estimate.window.hi) : '–']] as [k, v]}
      <div class="card p-3"><div class="label">{k}</div><div class="tabular mt-1 text-sm font-medium">{v}</div></div>
    {/each}
  </div>
  <div class="mt-3 text-xs text-ink-3">
    {run.kind} · {run.status} · started {dateTime(run.startedAt)}{run.endedAt ? ` · took ${Math.round((run.endedAt - run.startedAt) / 1000)}s` : ''}{run.costUnits ? ` · ${run.costUnits.toFixed(3)} cost units` : ''}
    {#if run.tokens}· {Object.entries(run.tokens).filter(([, v]) => v).map(([k, v]) => `${v.toLocaleString()} ${k}`).join(', ')}{/if}
  </div>

  <h2 class="label mt-6 mb-2">Prompt (sent unchanged)</h2>
  <pre class="card p-4 font-mono text-[13px] whitespace-pre-wrap">{run.prompt}</pre>
  {#if run.appended}
    <h2 class="label mt-4 mb-2">Appended instructions</h2>
    <pre class="card p-4 font-mono text-[12.5px] whitespace-pre-wrap text-ink-2">{run.appended}</pre>
  {/if}
  {#if run.resultText}
    <h2 class="label mt-4 mb-2">Result</h2>
    <div class="card p-4 text-[14px] whitespace-pre-wrap">{run.resultText}</div>
  {/if}
  {#if run.error}
    <h2 class="label mt-4 mb-2">Error</h2>
    <div class="card p-4 text-[13px] text-critical">{run.error}</div>
  {/if}
  <h2 class="label mt-4 mb-2">Log</h2>
  <pre class="card max-h-[480px] overflow-auto p-4 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-ink-2">{run.status === 'running' ? live.map((l) => (l.kind === 'text' ? l.line : `[${l.kind}] ${l.line}`)).join('\n') : run.log || '(empty)'}</pre>
{:else}
  <div class="card mt-4 h-40 animate-pulse"></div>
{/if}
