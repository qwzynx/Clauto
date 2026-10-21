<script lang="ts">
  import type { AppState, Project } from '../../../../shared/types.ts';
  import Panel from '../../ui/Panel.svelte';
  import PanelHeader from '../../ui/PanelHeader.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import LaneTable from './LaneTable.svelte';
  import ShipDialog from '../ShipDialog.svelte';

  // The enabled projects in the order autopilot works through them, each with its lanes and the card it takes next.
  let { s, class: cls = '', style = undefined }: { s: AppState; class?: string; style?: string } = $props();
  const SHOWN = 5;
  const enabled = $derived(s.projects.filter((p) => p.enabled));
  const shown = $derived(enabled.slice(0, SHOWN));
  let shipFor = $state<Project | null>(null);
</script>

<Panel label="Up next" class="queue {cls}" {style}>
  <PanelHeader title="Up next" icon="board">
    {#snippet meta()}top to bottom{/snippet}
    {#snippet actions()}
      {#if s.projects.length > 0}<a href="#/projects" class="link link-nav qlink">Change the order</a>{/if}
    {/snippet}
  </PanelHeader>
  {#if shown.length}
    <LaneTable projects={shown} boards={s.boards} more={enabled.length - shown.length} onship={(p) => (shipFor = p)} />
  {:else}
    <EmptyState compact icon="board" title={s.projects.length ? 'No projects enabled' : 'No projects yet'}>
      {#snippet action()}<a href={s.projects.length ? '#/projects' : '#/projects/new'} class="btn btn-sm">{s.projects.length ? 'Open projects' : 'Connect a project'}</a>{/snippet}
    </EmptyState>
  {/if}
</Panel>
{#if shipFor}<ShipDialog project={shipFor} onclose={() => (shipFor = null)} />{/if}

<style>
  .qlink {
    font-size: calc(13px * var(--fs, 1));
  }
</style>
