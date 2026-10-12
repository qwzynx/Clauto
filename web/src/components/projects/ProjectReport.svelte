<script lang="ts">
  import { untrack } from 'svelte';
  import type { ProjectReview } from '../../../../shared/types.ts';
  import { api } from '../../lib/api.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { plural } from '../../lib/format.ts';
  import Panel from '../../ui/Panel.svelte';
  import PanelHeader from '../../ui/PanelHeader.svelte';
  import ErrorState from '../../ui/ErrorState.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import ReviewSummary from './ReviewSummary.svelte';

  let { projectId }: { projectId: number } = $props();
  let reviews = $state<ProjectReview[] | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let request = 0;
  let loadedProject: number | null = null;
  let wasConnected = false;
  const commits = $derived(reviews?.reduce((n, r) => n + r.commits.length, 0) ?? 0);

  async function load(id: number) {
    const token = ++request;
    loading = true;
    error = null;
    try {
      const result = await api.get<ProjectReview[]>(`/projects/${id}/report`);
      if (token === request) reviews = result;
    } catch (e) {
      if (token === request) error = (e as Error).message;
    } finally {
      if (token === request) loading = false;
    }
  }

  // Refresh on every finished push and when the event stream reconnects.
  $effect(() => {
    const id = projectId;
    const job = app.ship[id];
    const connected = app.connected;
    untrack(() => {
      const changed = loadedProject !== id;
      const reconnected = connected && !wasConnected;
      wasConnected = connected;
      if (changed) { reviews = null; loadedProject = id; }
      if (changed || reconnected || !job || job.state !== 'running') void load(id);
    });
  });
</script>

<Panel labelledby="s-report">
  <PanelHeader title="Project report" id="s-report">
    {#snippet actions()}
      <button type="button" class="btn btn-ghost btn-sm" onclick={() => load(projectId)} disabled={loading}>Refresh</button>
    {/snippet}
  </PanelHeader>
  {#if error}
    <ErrorState compact title="Couldn't load the project report" description={error} onretry={() => load(projectId)} retrying={loading} />
  {/if}
  {#if reviews === null && !error}
    <div aria-busy="true" aria-label="Loading project report"><Skeleton h={70} r={8} /></div>
  {:else if reviews?.length}
    <p class="totals">{plural(reviews.length, 'push', 'pushes')} · {plural(commits, 'commit')}</p>
    <div class="reviews">
      {#each reviews as review, index (review.id)}
        <details open={index === 0}>
          <summary>{new Date(review.pushedAt).toLocaleDateString()} · {review.remote}/{review.base} · {plural(review.commits.length, 'commit')}</summary>
          <div class="body"><ReviewSummary items={review.items} limit={5} /></div>
        </details>
      {/each}
    </div>
  {:else if reviews}
    <p class="empty">Nothing pushed yet.</p>
  {/if}
</Panel>

<style>
  .empty, .totals { font-size: calc(13px * var(--fs, 1)); line-height: 1.5; color: var(--ink-3); margin: 0 0 10px; }
  .empty { margin-bottom: 0; }
  .reviews { display: flex; flex-direction: column; gap: 6px; }
  details { border: 1px solid var(--line); border-radius: var(--r-sm); }
  summary { padding: 8px 12px; cursor: pointer; font-size: calc(13px * var(--fs, 1)); color: var(--ink-2); overflow-wrap: anywhere; }
  .body { padding: 0 12px 10px; }
</style>
