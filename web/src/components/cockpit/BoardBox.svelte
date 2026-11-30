<script lang="ts">
  import { untrack } from 'svelte';
  import type { AppState, BoardView } from '../../../../shared/types.ts';
  import BoardLanes from '../projects/BoardLanes.svelte';
  import Icon from '../Icon.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import { api } from '../../lib/api.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';

  // One project's board as a box: the same lanes as on its page, cards that can be moved, added and run, read again
  // whenever the board changes.
  let { s, projectId }: { s: AppState; projectId: number | undefined } = $props();
  const p = $derived(projectId === undefined ? null : (s.projects.find((x) => x.id === projectId) ?? null));
  const summary = $derived(s.boards.find((b) => b.projectId === projectId));

  let board = $state<BoardView | null>(null);
  let error = $state('');
  let loading = $state(false);
  let seq = 0;
  function load() {
    if (!p?.kanbanPath) return;
    const mine = ++seq;
    loading = true;
    api
      .get<BoardView>(`/projects/${p.id}/board`)
      .then((v) => {
        if (mine !== seq) return;
        board = v;
        error = '';
      })
      .catch((e) => {
        if (mine === seq) error = (e as Error).message || 'The board could not be read';
      })
      .finally(() => {
        if (mine === seq) loading = false;
      });
  }
  // Another project chosen, or its board file changed in Settings: read it from the start.
  $effect(() => {
    void p?.id;
    void p?.kanbanPath;
    untrack(() => {
      board = null;
      error = '';
      load();
    });
  });
  $effect(() => {
    const e = app.lastBoardEvent;
    if (e && e.projectId === untrack(() => p?.id)) untrack(load);
  });
</script>

<section class="bb panel panel-flush" aria-labelledby="bb-h-{projectId ?? 'none'}">
  <header class="head">
    <h2 id="bb-h-{projectId ?? 'none'}" class="eyebrow">Board</h2>
    {#if p}<a class="name" href="#/projects/{p.id}" title={p.dir}>{p.name}</a>{/if}
    <span class="sp"></span>
    {#if p?.kanbanPath}
      <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Read the board again" use:tooltip={'Read the board again'} aria-busy={loading || undefined} disabled={loading} onclick={load}>
        {#if loading}<Spinner size={14} />{:else}<Icon name="refresh" size={15} />{/if}
      </button>
    {/if}
  </header>
  <div class="body">
    {#if !p}
      <EmptyState compact icon="board" title="This project was removed" description="Pick another project for this box, or remove it." />
    {:else if !p.kanbanPath}
      <EmptyState compact icon="board" title="{p.name} has no board yet">
        {#snippet action()}<a class="btn btn-sm" href="#/projects/{p.id}">Open {p.name}</a>{/snippet}
      </EmptyState>
    {:else if summary?.error || (error && !board)}
      <EmptyState compact icon="board" tone="critical" title="The board could not be read" description={summary?.error ?? error} />
    {:else if !board}
      <div class="wait"><Spinner size={18} /></div>
    {:else}
      <BoardLanes project={p} bind:board reload={load} />
    {/if}
  </div>
</section>

<style>
  .bb {
    height: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 50px;
    padding: 0 10px 0 20px;
  }
  .eyebrow {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13.5px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
    text-decoration: none;
  }
  .name:hover {
    text-decoration: underline;
  }
  .sp {
    flex: 1;
  }
  .head .btn {
    color: var(--ink-3);
  }
  /* The lanes fill the box and scroll inside it, both ways. */
  .body {
    --gutter: 14px;
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 0 14px 6px;
  }
  .body > :global(.lanes-scroll) {
    display: flex;
    flex-direction: column;
    min-height: 100%;
    box-sizing: border-box;
  }
  .body :global(.lanes) {
    flex: 1 1 auto;
  }
  .body :global(.lane) {
    min-height: 0;
  }
  .wait {
    display: grid;
    place-items: center;
    height: 100%;
    color: var(--ink-3);
  }
</style>
