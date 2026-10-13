<script lang="ts" module>
  export type HistoryFilters = { projectId: number | null; actor: 'all' | 'ai' | 'user'; lane: string };
</script>

<script lang="ts">
  import type { Project } from '../../../../shared/types.ts';
  import { media } from '../../lib/media.svelte.ts';
  import Segmented from '../Segmented.svelte';
  import Select from '../../ui/Select.svelte';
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

<!-- Clear is always there (greyed out with nothing to clear), so turning a filter on never squeezes the controls beside it. -->
{#snippet clear()}
  <button type="button" class="btn btn-ghost btn-sm clear" disabled={!active} onclick={onclear}><Icon name="close" size={14} />Clear</button>
{/snippet}

<div class="fb" role="group" aria-label="Filter card moves">
  <div class="fb-top">
    <div class="project"><Select
      label="Project"
      size="sm"
      value={filters.projectId ?? ''}
      options={[{value: '', label: 'All projects'}, ...projects.map((p) => ({value: p.id, label: p.name}))]}
      onchange={(v) => onchange({ ...filters, projectId: v === '' ? null : Number(v) })}
    /></div>
    {#if media.phone}{@render clear()}{/if}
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
  {#if !media.phone}<span class="spacer">{@render clear()}</span>{/if}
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
  /* One width whatever project is picked (a long name truncates), so the filters after it never move. */
  .project {
    flex: none;
    width: 200px;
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
    }
  }
</style>
