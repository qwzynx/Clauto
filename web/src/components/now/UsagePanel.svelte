<script lang="ts">
  import { PROVIDERS, type AppState, type Provider } from '../../../../shared/types.ts';
  import { persisted } from '../../lib/prefs.svelte.ts';
  import { refreshUsage, pending } from '../../lib/actions.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import Spinner from '../../ui/Spinner.svelte';
  import Icon from '../Icon.svelte';
  import UsageZone from './UsageZone.svelte';
  import UsageTable from './UsageTable.svelte';
  import Segmented from '../Segmented.svelte';

  // Every account in one compact table with their average ('both'), or one account at full size.
  let { s }: { s: AppState } = $props();
  const view = persisted<'both' | Provider>('clauto.usage-view', 'both');

  // An account that was never set up only fails again: it is checked from its own view.
  const checkable = $derived(PROVIDERS.filter((p) => s.providerUsage[p].source !== 'api' && !(s.providerErrors[p] && s.providerUsage[p].source === 'none')));
  async function refreshAll() {
    for (const p of checkable) await refreshUsage(p);
  }
</script>

<div class="usage-panel">
  <div class="up-head">
    <h2 class="t-section">Usage</h2>
    <div class="accounts"><Segmented size="sm" label="Usage accounts" options={[['both', 'All'], ['claude', 'Claude'], ['codex', 'Codex']] as const} bind:value={view.value} /></div>
    {#if view.value === 'both' && checkable.length}
      <button
        type="button"
        class="btn btn-ghost btn-icon btn-sm"
        aria-label="Refresh usage of every account"
        aria-busy={pending.usage || undefined}
        use:tooltip={'Update usage from every account'}
        onclick={refreshAll}
      >
        {#if pending.usage}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}
      </button>
    {/if}
  </div>
  {#if view.value === 'both'}
    <UsageTable {s} />
  {:else}
    <UsageZone {s} provider={view.value} />
  {/if}
</div>

<style>
  .usage-panel {
    display: grid;
    gap: 6px;
    min-width: 0;
  }
  .up-head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .up-head { min-height: 32px; }
  .accounts { margin-left: auto; }
</style>
