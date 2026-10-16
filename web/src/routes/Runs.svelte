<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import { PROVIDERS, PROVIDER_NAMES, type RunSummary } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app } from '../lib/store.svelte.ts';
  import { persisted, PREF } from '../lib/prefs.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { a11y } from '../lib/a11y.svelte.ts';
  import { dur, fadeDur } from '../lib/motion.svelte.ts';
  import { plural } from '../lib/format.ts';
  import PageHeader from '../ui/PageHeader.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import RouteSkeleton from '../ui/RouteSkeleton.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import Select from '../ui/Select.svelte';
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

  // The server only takes a `limit` (newest first, at most 500), no cursor: "Load more" asks for a longer list.
  const PAGE = 50;
  const MAX = 500;
  let limit = $state(PAGE);

  let runs = $state<RunSummary[]>([]);
  let loading = $state(true);
  let loaded = $state(false);
  let more = $state(false); // a "Load more" request is in flight
  let error = $state('');
  let announce = $state('');
  let seq = 0;
  // While a whole list is swapped (a filter changed, a longer page arrived) rows don't animate one by one.
  let still = $state(false);

  async function load(bulk = false) {
    const my = ++seq;
    loading = true;
    error = '';
    try {
      const list = await api.get<RunSummary[]>(`/runs?limit=${limit}${kind ? `&kind=${kind}` : ''}${provider ? `&provider=${provider}` : ''}`);
      if (my !== seq) return;
      if (bulk) still = true;
      runs = list;
      loaded = true;
      if (bulk) {
        await tick();
        still = false;
      }
    } catch (e) {
      if (my !== seq) return;
      error = e instanceof Error ? e.message : 'Request failed';
    } finally {
      if (my === seq) {
        loading = false;
        more = false;
      }
    }
  }
  // A different filter starts again from the newest page.
  $effect(() => {
    void kind;
    void provider;
    untrack(() => {
      limit = PAGE;
      void load(true);
    });
  });

  async function loadMore() {
    const prev = limit;
    limit = Math.min(MAX, limit + PAGE);
    more = true;
    const before = runs.length;
    await load(true);
    if (error) {
      limit = prev; // the list on screen is still the old one: keep "Load more" for a retry
      announce = `Could not load more runs: ${error}`;
    } else announce = `Showing ${plural(runs.length, 'run')}${runs.length > before ? '' : '. No older runs.'}`;
  }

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
      void load();
    });
  });

  // Running rows first, each row showing the freshest copy of itself.
  const rows = $derived(
    runs
      .map((r) => app.finished[r.id] ?? r)
      .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt),
  );
  // The list ended short of what was asked for: there is nothing older to load. At the server's cap there is more, out of reach.
  const hasMore = $derived(runs.length >= limit && limit < MAX);
  const capped = $derived(runs.length >= MAX && limit >= MAX);
  const subtitle = 'Every prompt and task run, with its estimate and what it actually used.';
</script>

{#snippet footer()}
  <div class="more">
    <p class="more-note tabular">
      Showing {plural(rows.length, 'run')}{kind ? ` · ${kindLabel} only` : ''}{capped ? ` · the newest ${MAX} is as far back as the list goes` : ''}
    </p>
    {#if error}<p class="more-err" role="alert">Couldn't load more: {error}</p>{/if}
    {#if hasMore}
      <button type="button" class="btn btn-secondary" onclick={loadMore} disabled={more} aria-busy={more || undefined}>
        {#if more}<Spinner size={16} />{/if}Load more
      </button>
    {/if}
  </div>
{/snippet}

<PageHeader title="History" {subtitle} actionsOnPhone="fill">
  {#snippet actions()}
    <Select label="Run provider" inline bind:value={provider} options={[{value: '', label: 'All providers'}, ...PROVIDERS.map((p) => ({ value: p, label: PROVIDER_NAMES[p] }))]} />
    <Segmented label="Kind of run" options={kinds} bind:value={kind} onchange={(k) => (saved.value = { kind: k })} />
  {/snippet}
</PageHeader>

<p class="sr-only" role="status">{announce}</p>

<!-- The skeleton and the list share one grid cell: it fades out as they fade in. -->
<div class:refetch={loading && loaded && !more} class="wrap" aria-busy={loading}>
  {#if error && !loaded}
    <div class="cell"><ErrorState title="Couldn't load your runs" description={error} onretry={() => load()} retrying={loading} /></div>
  {:else if loading && !loaded}
    <div class="cell" out:fade={{ duration: fadeDur(140) }}><RouteSkeleton route="runs" /></div>
  {:else if !rows.length}
    <div class="cell panel panel-flush" in:fade={{ duration: fadeDur(200) }}>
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
  {:else}
    <div class="cell" in:fade={{ duration: fadeDur(200) }}>
      {#if media.lg && a11y.textSize <= 125}
        <div class="panel panel-flush clip"><RunsTable runs={rows} {still} /></div>
      {:else}
        <div class="panel panel-flush clip">
          {#each rows as r (r.id)}
            <div class="runitem" animate:flip={{ duration: still ? 0 : dur(240) }} in:fade={{ duration: still ? 0 : fadeDur(200) }} out:fade={{ duration: still ? 0 : fadeDur(140) }}>
              <RunRow run={r} />
            </div>
          {/each}
        </div>
      {/if}
      {@render footer()}
    </div>
  {/if}
</div>

<style>
  .wrap {
    display: grid;
    transition: opacity var(--dur-2);
  }
  .cell {
    grid-area: 1 / 1;
    min-width: 0;
  }
  .refetch {
    opacity: 0.72;
  }
  .clip {
    overflow: hidden;
  }
  /* each row sits in its own box (the list animates them), so the hairline goes between boxes, not above the first row */
  .runitem + .runitem :global(.row) {
    border-top: 1px solid var(--line-subtle);
  }
  .runitem :global(.row) {
    border-top: 0;
  }
  .more {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    margin-top: 12px;
  }
  .more-note {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .more-err {
    flex: 1 1 100%;
    font-size: calc(13px * var(--fs, 1));
    color: var(--critical-ink);
  }
</style>
