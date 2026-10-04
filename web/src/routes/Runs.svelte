<script lang="ts">
  import { untrack } from 'svelte';
  import type { RunSummary } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app } from '../lib/store.svelte.ts';
  import { persisted, PREF } from '../lib/prefs.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { a11y } from '../lib/a11y.svelte.ts';
  import PageHeader from '../ui/PageHeader.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import RouteSkeleton from '../ui/RouteSkeleton.svelte';
  import Segmented from '../components/Segmented.svelte';
  import RunRow from '../components/runs/RunRow.svelte';
  import RunsTable from '../components/runs/RunsTable.svelte';
  import { writePrompt } from '../components/runs/nav.ts';

  type Kind = '' | 'prompt' | 'task' | 'ideas';
  const kinds = [
    ['', 'All'],
    ['prompt', 'Prompts'],
    ['task', 'Tasks'],
    ['ideas', 'Ideas'],
  ] as const;
  const saved = persisted<{ kind?: Kind }>(PREF.runsFilters, { kind: '' });
  let kind = $state<Kind>(kinds.some(([k]) => k === saved.value?.kind) ? (saved.value.kind as Kind) : '');
  let provider = $state('');
  const kindLabel = $derived(kinds.find(([k]) => k === kind)?.[1].toLowerCase() ?? '');

  let runs = $state<RunSummary[]>([]);
  let loading = $state(true);
  let loaded = $state(false);
  let error = $state('');
  let seq = 0;

  async function load() {
    const my = ++seq;
    loading = true;
    error = '';
    try {
      const list = await api.get<RunSummary[]>(`/runs?limit=200${kind ? `&kind=${kind}` : ''}${provider ? `&provider=${provider}` : ''}`);
      if (my !== seq) return;
      runs = list;
      loaded = true;
    } catch (e) {
      if (my !== seq) return;
      error = e instanceof Error ? e.message : 'Request failed';
    } finally {
      if (my === seq) loading = false;
    }
  }
  $effect(() => {
    void kind;
    void provider;
    untrack(load);
  });

  // A run finishing updates its row in place (status, used, estimate); nothing is refetched for that.
  // Only a run this list has never seen (a new one started, or one from another page) triggers a refetch.
  const asked = new Set<number>();
  $effect(() => {
    const ids = [...Object.keys(app.logs), ...Object.keys(app.finished)].map(Number);
    if (!loaded) return;
    untrack(() => {
      const known = new Set(runs.map((r) => r.id));
      const fresh = ids.filter((id) => !known.has(id) && !asked.has(id));
      if (!fresh.length) return;
      fresh.forEach((id) => asked.add(id));
      load();
    });
  });

  // Running rows first, each row showing the freshest copy of itself.
  const rows = $derived(
    runs
      .map((r) => app.finished[r.id] ?? r)
      .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt),
  );
  const subtitle = 'Every prompt and task run, with its estimate and what it actually used.';
</script>

<PageHeader title="Runs" {subtitle}>
  {#snippet actions()}
    <select class="input" aria-label="Run provider" bind:value={provider}><option value="">Both providers</option><option value="claude">Claude</option><option value="codex">Codex (ChatGPT)</option></select>
    <Segmented label="Kind of run" options={kinds} bind:value={kind} onchange={(k) => (saved.value = { kind: k })} />
  {/snippet}
</PageHeader>

<div class:refetch={loading && loaded} class="wrap" aria-busy={loading}>
  {#if error && !loaded}
    <ErrorState title="Couldn't load your runs" description={error} onretry={load} retrying={loading} />
  {:else if loading && !loaded}
    <RouteSkeleton route="runs" />
  {:else if !rows.length}
    <div class="panel panel-flush">
      {#if kind}
        <EmptyState icon="search" title="No {kindLabel} runs yet.">
          {#snippet action()}<button type="button" class="btn btn-sm" onclick={() => ((kind = ''), (saved.value = { kind: '' }))}>Show all runs</button>{/snippet}
        </EmptyState>
      {:else}
        <EmptyState icon="brand" title="No runs yet." description="Prompts you send and tasks Clauto works on show up here, with what each one used.">
          {#snippet action()}<button type="button" class="btn btn-primary" onclick={writePrompt}>Write a prompt</button>{/snippet}
        </EmptyState>
      {/if}
    </div>
  {:else if media.lg && a11y.textSize <= 125}
    <div class="panel panel-flush clip"><RunsTable runs={rows} /></div>
  {:else}
    <div class="panel panel-flush clip">
      {#each rows as r (r.id)}<RunRow run={r} />{/each}
    </div>
  {/if}
</div>

<style>
  .wrap {
    transition: opacity var(--dur-2);
  }
  .refetch {
    opacity: 0.72;
  }
  .clip {
    overflow: hidden;
  }
</style>
