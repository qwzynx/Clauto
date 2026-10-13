<script lang="ts">
  import { PROVIDER_NAMES, PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
  import { persisted } from '../../lib/prefs.svelte.ts';
  import { refreshUsage, pending } from '../../lib/actions.ts';
  import { providers } from '../../lib/store.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import Spinner from '../../ui/Spinner.svelte';
  import Icon from '../Icon.svelte';
  import UsageZone from './UsageZone.svelte';
  import UsageTable from './UsageTable.svelte';
  import Segmented from '../Segmented.svelte';

  // Every account in one compact table with their average ('both'), or one account at full size.
  let { s }: { s: AppState } = $props();
  const view = persisted<'both' | Provider>('clauto.usage-view', 'both');
  // One account added: it shows at full size. More: the saved view, unless it is an account taken away since.
  const shown = $derived(providers().length === 1 ? providers()[0] : view.value === 'both' || providers().includes(view.value) ? view.value : 'both');

  // An account that was never set up only fails again: it is checked from its own view.
  const checkable = $derived(providers().filter((p) => s.providerUsage[p].source !== 'api' && !(s.providerErrors[p] && s.providerUsage[p].source === 'none')));
  // The one refresh button stays put whichever view is shown (so the switch beside it never moves): it reads every
  // account in the average view, or the account shown. An API-key account has nothing to read, so it is greyed out.
  const targets = $derived(shown === 'both' ? checkable : s.providerUsage[shown].source === 'api' ? [] : [shown]);
  const refreshTip = $derived(
    shown === 'both' ? 'Update usage from every account' : targets.length ? `Update usage from ${PROVIDER_NAMES[shown]}` : 'Billed to an API key: usage is your spending against the budgets in Settings',
  );
  async function refresh() {
    for (const p of targets) await refreshUsage(p);
  }
</script>

<div class="usage-panel">
  <div class="up-head">
    <h2 class="t-section">Usage</h2>
    {#if providers().length > 1}
      <div class="accounts"><Segmented size="sm" label="Usage accounts" options={[['both', 'All'] as const, ...providers().map((p) => [p, PROVIDER_SHORT[p]] as const)]} value={shown} onchange={(v) => (view.value = v)} /></div>
    {/if}
    <button
      type="button"
      class="btn btn-ghost btn-icon btn-sm refresh"
      aria-label={shown === 'both' ? 'Refresh usage of every account' : `Refresh ${PROVIDER_NAMES[shown]} usage`}
      aria-busy={pending.usage || undefined}
      disabled={!targets.length}
      use:tooltip={refreshTip}
      onclick={refresh}
    >
      {#if pending.usage}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}
    </button>
  </div>
  {#if shown === 'both'}
    <UsageTable {s} />
  {:else}
    <UsageZone {s} provider={shown} />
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
  /* Alone (one account), the button still sits at the end of the row. */
  .refresh { margin-left: auto; }
  .accounts + .refresh { margin-left: 0; }
</style>
