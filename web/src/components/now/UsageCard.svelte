<script lang="ts">
  import { PROVIDER_SHORT, type AppState } from '../../../../shared/types.ts';
  import { limitsFor } from '../../../../shared/limits.ts';
  import ProviderPod from './ProviderPod.svelte';
  import AveragePod from './AveragePod.svelte';
  import { providers } from '../../lib/store.svelte.ts';

  // Every account's gauges, one above the other, with the limits they are measured against at the foot.
  // With more than one account their average leads at full size and each account's pod is a compact one.
  let { s }: { s: AppState } = $props();
  const list = $derived(providers());
  const lim = $derived(limitsFor(s.settings, list[0] ?? 'claude'));
</script>

<section class="usage panel panel-flush" aria-labelledby="usage-h">
  <header class="head">
    <h2 id="usage-h" class="eyebrow">Usage</h2>
    <a href="#/insights" class="link link-nav small">Trends</a>
  </header>
  {#if list.length > 1}<div class="acct"><AveragePod {list} /></div>{/if}
  {#each list as p (p)}
    <div class="acct" class:small={list.length > 1}><ProviderPod {s} provider={p} compact={list.length > 1} /></div>
  {/each}
  <footer class="foot">
    <span class="dot" aria-hidden="true"></span>
    <span class="ft">Autopilot stops at {lim.windowBudgetPct}% of a window{s.settings.perProviderLimits && list[0] ? ` (${PROVIDER_SHORT[list[0]]})` : ''}, {lim.weeklyCapPct}% of a week</span>
    <a href="#/settings/limits" class="link small">Limits</a>
  </footer>
</section>

<style>
  .usage {
    display: flex;
    flex-direction: column;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 52px;
    padding: 0 20px;
    border-bottom: 1px solid var(--line-subtle);
  }
  .eyebrow {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .small {
    font-size: calc(13px * var(--fs, 1));
  }
  .acct {
    padding: 14px 20px 18px;
    border-bottom: 1px solid var(--line-subtle);
  }
  .acct.small {
    padding: 10px 20px 14px;
  }
  .foot {
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 56px;
    padding: 10px 20px;
    box-sizing: border-box;
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-3);
  }
  .ft {
    flex: 1;
    min-width: 0;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--limit);
  }
</style>
