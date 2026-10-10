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
  <p class="description">A record of work pushed through review. Updated after every successful push.</p>
  {#if error}
    <ErrorState compact title="Couldn't load the project report" description={error} onretry={() => load(projectId)} retrying={loading} />
  {/if}
  {#if reviews === null && !error}
    <div aria-busy="true" aria-label="Loading project report"><Skeleton h={70} r={8} /></div>
  {:else if reviews?.length}
    <p class="totals">{plural(reviews.length, 'pushed review')} · {plural(commits, 'commit')} · Last updated {new Date(reviews[0].pushedAt).toLocaleString()}</p>
    <div class="reviews">
      {#each reviews as review, index (review.id)}
        <details open={index === 0}>
          <summary>
            <span>{new Date(review.pushedAt).toLocaleString()}</span>
            <span class="destination">{review.remote}/{review.base} · {plural(review.commits.length, 'commit')}</span>
          </summary>
          <div class="body"><ReviewSummary items={review.items} /></div>
        </details>
      {/each}
    </div>
  {:else if reviews}
    <p class="empty">No pushed reviews yet. Your first successful review push will appear here.</p>
  {/if}
</Panel>

<style>
  .description, .empty, .totals { font-size: calc(13px * var(--fs, 1)); line-height: 1.5; color: var(--ink-2); margin: 0 0 14px; }
  .empty { margin-bottom: 0; }
  .totals { color: var(--ink-3); }
  .reviews { display: flex; flex-direction: column; gap: 8px; }
  details { border: 1px solid var(--line); border-radius: var(--r-sm); }
  summary { padding: 12px; cursor: pointer; font-size: calc(13px * var(--fs, 1)); overflow-wrap: anywhere; }
  .destination { color: var(--ink-3); display: block; margin-top: 4px; }
  .body { padding: 0 14px 14px; }
</style>
