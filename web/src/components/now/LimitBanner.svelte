<script lang="ts">
  import type { Settings, UsageState } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { countdown, resetAt } from '../../lib/format.ts';

  // Rate limited (critical) or weekly cap reached (warning), across the top of the Now panel.
  let { usage, settings, provider = 'Claude' }: { usage: UsageState; settings: Settings; provider?: string } = $props();
  const limited = $derived(!!usage.rateLimitedUntil);
  const capped = $derived(!limited && usage.weeklyCapHit);
</script>

{#if limited || capped}
  <div class="lb rise" class:crit={limited} class:warn={capped} role="status" style="--rise: -8px">
    <span class="lb-icon"><Icon name={limited ? 'block' : 'alert'} size={16} /></span>
    <p class="lb-text">
      {provider} ·
      {#if limited}
        Limit reached · resets <span class="tabular strong">{resetAt(usage.rateLimitedUntil, app.now, countdown)}</span>
      {:else if settings.resumeOnWeeklyReset && usage.week.resetsAt}
        Weekly cap reached · autopilot resumes <span class="tabular strong">{resetAt(usage.week.resetsAt, app.now, countdown)}</span>
      {:else}
        Weekly cap reached. Work using this account waits until you <a href="#/settings/limits" class="link">change the limits</a>.
      {/if}
    </p>
  </div>
{/if}

<style>
  .lb {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
    margin-bottom: 16px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
  }
  .lb.crit {
    background: var(--critical-wash);
    color: var(--critical-ink);
  }
  .lb.warn {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  .lb-icon {
    display: inline-flex;
    padding-top: 2px;
  }
  .lb-text {
    min-width: 0;
    color: var(--ink-1);
  }
  .strong {
    font-weight: 600;
  }
</style>
