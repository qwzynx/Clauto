<script lang="ts">
  import type { AppState } from '../../../../shared/types.ts';
  import { weekCapToday } from '../../../../shared/limits.ts';
  import Gauge from '../../ui/Gauge.svelte';
  import PanelHeader from '../../ui/PanelHeader.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import Icon from '../Icon.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { refreshUsage, pending } from '../../lib/actions.ts';
  import { media } from '../../lib/media.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { ago, countdown, clockTime, pct } from '../../lib/format.ts';
  import { composerState } from '../composer/state.svelte.ts';

  let { s }: { s: AppState } = $props();
  const usage = $derived(s.usage);
  const settings = $derived(s.settings);

  const weekLimit = $derived(weekCapToday(settings, new Date(app.now)));
  const weekOver = $derived(usage.week.usedPct !== null && usage.week.usedPct > weekLimit);
  const weekSub = $derived(`${weekOver ? 'over' : 'of'} ${pct(weekLimit)}${media.lg ? (settings.weeklyRamp ? ' today' : ' cap') : ''}`);
  const weekLimitLabel = $derived(settings.weeklyRamp ? "Today's share of the weekly cap" : 'Weekly cap');

  const usd = (n: number, of: number) => `$${n.toFixed(2)} of $${of}`;
  const weekday = (t: number) => `${new Date(t).toLocaleDateString([], { weekday: 'short' })} ${clockTime(t)}`;
  const windowReset = $derived(usage.window.resetsAt ? `resets in ${countdown(usage.window.resetsAt, app.now)} · ${clockTime(usage.window.resetsAt)}` : 'no active window');
  const weekReset = $derived(usage.week.resetsAt ? `resets in ${countdown(usage.week.resetsAt, app.now)} · ${weekday(usage.week.resetsAt)}` : 'no reset yet');
</script>

<div class="uz">
  <PanelHeader title="Claude usage" eyebrow>
    {#snippet actions()}
      <div class="uz-tools">
        {#if usage.source === 'api'}
          <a href="#/settings/account" class="src link" use:tooltip={'Billed to an Anthropic API key; % of the spending budgets set in Settings'}>API key · budgets</a>
        {:else if usage.source === 'server'}
          <span class="src" use:tooltip={'Percentages reported by Claude, updated every few minutes and after every run'}>
            <StatusDot tone="good" size="sm" ping={usage.updatedAt} />
            <span class="tabular">live · {ago(usage.updatedAt, app.now)}</span>
          </span>
        {:else if usage.source === 'local'}
          <a href="#/settings/usage-data" class="src link" use:tooltip={"Claude hasn't reported its limits yet, so Clauto counts usage itself"}>
            estimated{usage.calibrated ? '' : ' · calibrate'}
          </a>
        {:else}
          <span class="src">no runs yet</span>
        {/if}
        {#if usage.source !== 'api'}
          <button
            type="button"
            class="btn btn-ghost btn-icon btn-sm"
            aria-label="Refresh usage"
            aria-busy={pending.usage || undefined}
            use:tooltip={'Update usage from Claude'}
            onclick={() => refreshUsage()}
          >
            {#if pending.usage}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}
          </button>
        {/if}
      </div>
    {/snippet}
  </PanelHeader>

  <div class="uz-gauges">
    <div class="uz-g">
      <div use:tooltip={'Autopilot budget per 5h window'}>
        <Gauge
          size={media.lg ? 'lg' : 'md'}
          label="5-hour window"
          value={usage.window.usedPct}
          limit={settings.windowBudgetPct}
          limitLabel="autopilot budget"
          estimate={composerState.estimate}
        />
      </div>
      <div class="uz-name">5-hour window</div>
      {#if usage.spentUsd}<div class="uz-usd tabular">{usd(usage.spentUsd.window, settings.apiWindowUsd)}</div>{/if}
      <div class="uz-sub tabular">{windowReset}</div>
    </div>
    <div class="uz-g">
      <div use:tooltip={weekLimitLabel}>
        <Gauge size={media.lg ? 'lg' : 'md'} label="This week" value={usage.week.usedPct} limit={weekLimit} limitLabel={weekLimitLabel.toLowerCase()} sub={weekSub} />
      </div>
      <div class="uz-name">This week</div>
      {#if usage.spentUsd}<div class="uz-usd tabular">{usd(usage.spentUsd.week, settings.apiWeekUsd)}</div>{/if}
      <div class="uz-sub tabular">{weekReset}</div>
    </div>
  </div>
</div>

<style>
  .uz {
    min-width: 0;
  }
  .uz-tools {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
  }
  .src {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 12px;
    line-height: 16px;
    color: var(--ink-3);
    white-space: nowrap;
  }
  a.src {
    color: var(--ink-3);
    text-decoration: underline dotted;
    text-underline-offset: 3px;
  }
  .uz-gauges {
    display: flex;
    justify-content: space-around;
    gap: 8px;
    padding-top: 4px;
  }
  .uz-g {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    flex: 1 1 0;
    text-align: center;
  }
  .uz-name {
    margin-top: 8px;
    font-size: 13px;
    line-height: 18px;
    font-weight: 600;
    color: var(--ink-1);
  }
  .uz-usd {
    font-size: 12px;
    line-height: 16px;
    color: var(--ink-2);
  }
  .uz-sub {
    max-width: 14ch;
    font-size: 12px;
    line-height: 16px;
    color: var(--ink-3);
  }
  @media (min-width: 400px) {
    .uz-sub {
      max-width: none;
    }
  }
</style>
