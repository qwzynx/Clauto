<script lang="ts" module>
  export type HistoryFilters = { projectId: number | null; actor: 'all' | 'ai' | 'user'; lane: string };
</script>

<script lang="ts">
  import type { Project } from '../../../../shared/types.ts';
  import { media } from '../../lib/media.svelte.ts';
  import Segmented from '../Segmented.svelte';
  import Icon from '../Icon.svelte';

  // Project select, who moved it, and which lane it moved to. Sticky under the top bar on tablet and up.
  let {
    filters,
    projects,
    active,
    onchange,
    onclear,
  }: {
    filters: HistoryFilters;
    projects: Pick<Project, 'id' | 'name'>[];
    active: boolean;
    onchange: (next: HistoryFilters) => void;
    onclear: () => void;
  } = $props();

  const actors = [
    ['all', 'Everyone'],
    ['ai', 'Clauto'],
    ['user', 'You'],
  ] as const;
  const lanes = ['doing', 'blocked', 'testing', 'done'] as const;
</script>

{#snippet clear()}
  <button type="button" class="btn btn-ghost btn-sm clear" onclick={onclear}><Icon name="close" size={14} />Clear</button>
{/snippet}

<div class="fb" role="group" aria-label="Filter card moves">
  <div class="fb-top">
    <select
      class="input project"
      aria-label="Project"
      value={filters.projectId ?? ''}
      onchange={(e) => onchange({ ...filters, projectId: e.currentTarget.value ? Number(e.currentTarget.value) : null })}
    >
      <option value="">All projects</option>
      {#each projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
    </select>
    {#if media.phone && active}{@render clear()}{/if}
  </div>
  <div class="fb-row scroll-fade-x">
    <Segmented size="sm" label="Moved by" options={actors} value={filters.actor} onchange={(v) => onchange({ ...filters, actor: v })} />
    <span class="sep" aria-hidden="true"></span>
    {#each lanes as l (l)}
      <button type="button" class="chip" aria-pressed={filters.lane === l} onclick={() => onchange({ ...filters, lane: filters.lane === l ? '' : l })}>
        <Icon name="arrow" size={12} /><span class="cap">{l}</span>
      </button>
    {/each}
  </div>
  {#if !media.phone && active}<span class="spacer">{@render clear()}</span>{/if}
</div>

<style>
  .fb {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    min-width: 0;
  }
  .fb-top {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .project {
    width: auto;
    min-width: 160px;
    max-width: 260px;
    min-height: 32px;
    font-size: calc(13px * var(--fs, 1));
  }
  .fb-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 2px 0;
  }
  .fb-row > :global(*) {
    flex: none;
  }
  .sep {
    flex: none;
    width: 1px;
    height: 20px;
    background: var(--line);
  }
  .cap {
    text-transform: capitalize;
  }
  .spacer {
    margin-left: auto;
  }
  .clear {
    flex: none;
  }
  @media (min-width: 768px) {
    .fb-row {
      overflow: visible;
      mask-image: none;
    }
  }
  @media (max-width: 767.98px) {
    .fb {
      display: grid;
      gap: 8px;
    }
    .fb-top .project {
      flex: 1;
      width: auto;
      max-width: none;
      min-height: 40px;
      font-size: calc(14px * var(--fs, 1));
    }
  }
  @media (pointer: coarse) {
    .project {
      min-height: 44px;
    }
  }
</style>
