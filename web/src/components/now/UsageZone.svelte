<script lang="ts">
  import { PROVIDER_NAMES, type AppState, type Provider } from '../../../../shared/types.ts';
  import { limitsFor, weekCapToday } from '../../../../shared/limits.ts';
  import Gauge from '../../ui/Gauge.svelte';
  import PanelHeader from '../../ui/PanelHeader.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import Icon from '../Icon.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { refreshUsage, pending } from '../../lib/actions.ts';
  import { media } from '../../lib/media.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { ago, countdown, clockTime } from '../../lib/format.ts';
  import { composerState } from '../composer/state.svelte.ts';

  let { s, provider = 'claude', compact = false }: { s: AppState; provider?: Provider; compact?: boolean } = $props();
  const gaugeSize = $derived(!compact && media.lg ? 'lg' : 'md');
  const usage = $derived(s.providerUsage[provider]);
  const settings = $derived(s.settings);
  // The account's own limits, when Codex is limited apart from Claude.
  const limits = $derived(limitsFor(settings, provider));

  // The planned days count from the weekly reset, so the cap in force today needs its time.
  const weekLimit = $derived(weekCapToday(limits, new Date(app.now), usage.week.resetsAt));
  const weekLimitLabel = $derived(limits.weeklyRamp ? "Today's share of the weekly cap" : 'Weekly cap');

  const usd = (n: number, of: number) => `$${n.toFixed(2)} of $${of}`;
  const weekday = (t: number) => `${new Date(t).toLocaleDateString([], { weekday: 'short' })} ${clockTime(t)}`;
  // The countdown is the report; the clock time is on hover.
  const windowReset = $derived(usage.window.resetsAt ? `resets in ${countdown(usage.window.resetsAt, app.now)}` : '–');
  const weekReset = $derived(usage.week.resetsAt ? `resets in ${countdown(usage.week.resetsAt, app.now)}` : '–');

  // Where use is heading, from the readings Clauto keeps (see usage/forecast.ts): the window budget running out comes first, else the week.
  const fc = $derived(s.forecast?.[provider]);
  const windowLine = $derived(fc?.window.budgetAt ? `At this pace the budget runs out at ${clockTime(fc.window.budgetAt)}` : '');
  const weekLine = $derived.by(() => {
    const w = fc?.week;
    if (!w || w.projectedPct === null || !usage.week.resetsAt) return '';
    if (w.capAt) return `At this pace the weekly cap is reached ${weekday(w.capAt)}`;
    return `On pace for ~${Math.round(w.projectedPct)}% by ${weekday(usage.week.resetsAt)} (cap ${limits.weeklyCapPct}%)`;
  });
  const step = $derived(fc?.pace.step ?? 0);
</script>

<div class="uz">
  <PanelHeader title={PROVIDER_NAMES[provider]} eyebrow>
    {#snippet actions()}
      <div class="uz-tools">
        {#if usage.source === 'api'}
          <a href="#/settings/account" class="src link" use:tooltip={`Billed to ${provider === 'claude' ? 'an Anthropic' : 'an OpenAI'} API key; % of the spending budgets set in Settings`}>API key · budgets</a>
        {:else if usage.source === 'server'}
          <span class="src" use:tooltip={'Account usage reported by the provider, including use outside Clauto'}>
            <StatusDot tone="good" size="sm" ping={usage.updatedAt} />
            <span class="tabular">{ago(usage.updatedAt, app.now)}</span>
          </span>
        {:else if usage.source === 'local'}
          <a href="#/settings/usage-data" class="src link" use:tooltip={`${PROVIDER_NAMES[provider]} hasn't reported its limits yet, so Clauto counts usage itself`}>
            estimated
          </a>
        {/if}
        {#if usage.source !== 'api'}
          <button
            type="button"
            class="btn btn-ghost btn-icon btn-sm"
            aria-label={`Refresh ${PROVIDER_NAMES[provider]} usage`}
            aria-busy={pending.usage || undefined}
            use:tooltip={`Update usage from ${PROVIDER_NAMES[provider]}`}
            onclick={() => refreshUsage(provider)}
          >
            {#if pending.usage}<Spinner size={16} />{:else}<Icon name="refresh" size={16} />{/if}
          </button>
        {/if}
      </div>
    {/snippet}
  </PanelHeader>
  {#if s.providerErrors[provider]}<p class="usage-error" role="status">{s.providerErrors[provider]}</p>{/if}
  {#if usage.source === 'none' && !s.providerErrors[provider]}<p class="usage-error">Usage not reported yet. Refresh to check this account.</p>{/if}

  <div class="uz-gauges">
    <div class="uz-g">
      <div use:tooltip={provider === 'codex' ? 'Autopilot budget per Codex usage window' : 'Autopilot budget per 5h window'}>
        <Gauge
          size={gaugeSize}
          label={provider === 'codex' ? 'Usage window' : '5-hour window'}
          value={usage.window.usedPct}
          limit={limits.windowBudgetPct}
          limitLabel="autopilot budget"
          estimate={composerState.estimate?.provider === provider ? composerState.estimate : null}
        />
      </div>
      <div class="uz-name">{provider === 'codex' ? 'Usage window' : '5-hour window'}</div>
      {#if usage.spentUsd}<div class="uz-usd tabular">{usd(usage.spentUsd.window, settings.apiWindowUsd)}</div>{/if}
      <div class="uz-sub tabular" use:tooltip={usage.window.resetsAt ? clockTime(usage.window.resetsAt) : 'No active window'}>{windowReset}</div>
    </div>
    <div class="uz-g">
      <div use:tooltip={weekLimitLabel}>
        <Gauge size={gaugeSize} label="This week" value={usage.week.usedPct} limit={weekLimit} limitLabel={weekLimitLabel.toLowerCase()} />
      </div>
      <div class="uz-name">This week</div>
      {#if usage.spentUsd}<div class="uz-usd tabular">{usd(usage.spentUsd.week, settings.apiWeekUsd)}</div>{/if}
      <div class="uz-sub tabular" use:tooltip={usage.week.resetsAt ? weekday(usage.week.resetsAt) : 'No reset yet'}>{weekReset}</div>
    </div>
  </div>
  {#if windowLine || weekLine || step}
    <div class="uz-fc">
      {#if windowLine}<p class="uz-line tabular">{windowLine}</p>{/if}
      {#if weekLine}<p class="uz-line tabular" class:warn={fc?.week.state === 'ahead'}>{weekLine}</p>{/if}
      {#if step}
        <span class="uz-pace" class:down={step < 0} use:tooltip={fc?.pace.why ?? ''}>
          <Icon name={step > 0 ? 'chevron-up' : 'chevron-down'} size={12} />leaning {step > 0 ? 'up' : 'down'} one step
        </span>
      {/if}
    </div>
  {/if}
</div>

<style>
  .usage-error { font-size: calc(12px * var(--fs, 1)); color: var(--ink-3); margin: 4px 0 10px; overflow-wrap: anywhere; }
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
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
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
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
  }
  .uz-usd {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-2);
  }
  .uz-sub {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
  .uz-fc {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    margin-top: 12px;
    text-align: center;
  }
  .uz-line {
    margin: 0;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  .uz-line.warn {
    color: var(--warning-ink);
  }
  /* A small chip: pacing is only leaning each card's effort one step. */
  .uz-pace {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 8px;
    border-radius: var(--r-full);
    border: 1px solid var(--line);
    background: var(--surface-1);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-2);
    white-space: nowrap;
  }
  .uz-pace.down {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
</style>
