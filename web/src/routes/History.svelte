<script lang="ts">
  import { route, go } from '../lib/router.svelte.ts';
  import Tabs from '../ui/Tabs.svelte';
  import BoardHistory from './BoardHistory.svelte';
  import Runs from './Runs.svelte';
  const view = $derived(route.parts[0] === 'runs' || route.query.view === 'runs' ? 'runs' : 'board');
</script>

<div class="history-tabs">
  <Tabs id="history" label="History views" items={[{ id: 'board', label: 'Board activity' }, { id: 'runs', label: 'Runs' }]} value={view} onchange={(next) => go(next === 'runs' ? '/history?view=runs' : '/history')} />
</div>
<div role="tabpanel" id="history-panel-{view}" aria-labelledby="history-tab-{view}" tabindex="0">
  {#if view === 'runs'}
    <Runs />
  {:else}
    <BoardHistory />
  {/if}
</div>

<style>
  .history-tabs { margin-bottom: 20px; }
</style>
