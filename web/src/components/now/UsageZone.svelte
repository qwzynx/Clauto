<script lang="ts">
  import { PROVIDER_NAMES, PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
  import { limitsFor, weekCapToday } from '../../../../shared/limits.ts';
  import Gauge from '../../ui/Gauge.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import Icon from '../Icon.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { ago, clockTime, countdown, resetAt } from '../../lib/format.ts';
  import { composerState } from '../composer/state.svelte.ts';

  // One account in the dashboard's Usage panel. It has the same shape as the average view beside it (UsageTable):
  // a card with the name and two gauges, then rows lined up under them, so switching between the views changes
  // the numbers and never the panel's size. The panel above it has the refresh button.
  let { s, provider = 'claude' }: { s: AppState; provider?: Provider } = $props();
  const usage = $derived(s.providerUsage[provider]);
  const settings = $derived(s.settings);
  // The account's own limits, when Codex is limited apart from Claude.
  const limits = $derived(limitsFor(settings, provider));

  // The planned days count from the weekly reset, so the cap in force today needs its time.
  const weekLimit = $derived(weekCapToday(limits, new Date(app.now), usage.week.resetsAt));
  const weekLimitLabel = $derived(limits.weeklyRamp ? "Today's share of the weekly cap" : 'Weekly cap');

  const weekday = (t: number) => `${new Date(t).toLocaleDateString([], { weekday: 'short' })} ${clockTime(t)}`;
  const windowReset = $derived(usage.window.resetsAt ? resetAt(usage.window.resetsAt, app.now, countdown) : 'No active window');
  const weekReset = $derived(usage.week.resetsAt ? resetAt(usage.week.resetsAt, app.now, countdown) : 'No reset yet');

  // Where use is heading, from the readings Clauto keeps (see usage/forecast.ts). Short in the row, whole in the tooltip.
  const fc = $derived(s.forecast?.[provider]);
  const windowPace = $derived(
    fc?.window.budgetAt ? { short: `budget out ${clockTime(fc.window.budgetAt)}`, long: `At this pace the budget runs out at ${clockTime(fc.window.budgetAt)}` } : null,
  );
  const weekPace = $derived.by(() => {
    const w = fc?.week;
    if (!w || w.projectedPct === null || !usage.week.resetsAt) return null;
    if (w.capAt) return { short: `cap reached ${weekday(w.capAt)}`, long: `At this pace the weekly cap is reached ${weekday(w.capAt)}` };
    return { short: `~${Math.round(w.projectedPct)}% by reset`, extra: ` · cap ${limits.weeklyCapPct}%`, long: `On pace for ~${Math.round(w.projectedPct)}% by ${weekday(usage.week.resetsAt)} (cap ${limits.weeklyCapPct}%)` };
  });
  const step = $derived(fc?.pace.step ?? 0);

  const usd = (n: number, of: number) => `$${n.toFixed(2)} of $${of}`;
  /** Where the reading comes from, in a word or two. */
  const source = $derived.by(() => {
    if (usage.source === 'api') return { tone: 'idle' as const, text: 'API key', tip: `Billed to ${provider === 'claude' ? 'an Anthropic' : 'an OpenAI'} API key; % of the spending budgets set in Settings` };
    if (usage.source === 'server') return { tone: 'good' as const, text: ago(usage.updatedAt, app.now), tip: `Reported by ${PROVIDER_NAMES[provider]}, including use outside Clauto` };
    if (usage.source === 'local') return { tone: 'warning' as const, text: 'estimated', tip: `${PROVIDER_NAMES[provider]} hasn't reported its limits yet, so Clauto counts usage itself` };
    return { tone: 'off' as const, text: 'no data', tip: 'Usage not reported yet. Refresh to check this account.' };
  });
</script>

<section class="hero" aria-label="{PROVIDER_NAMES[provider]} usage">
  <div class="heading">
    <h3>{PROVIDER_SHORT[provider]}</h3>
    <span class="src" use:tooltip={source.tip}><StatusDot tone={source.tone} size="sm" ping={usage.updatedAt} /><span class="tabular">{source.text}</span></span>
    {#if step}
      <span class="pace" class:down={step < 0} use:tooltip={fc?.pace.why ?? ''}>
        <Icon name={step > 0 ? 'chevron-up' : 'chevron-down'} size={12} />{step > 0 ? 'more' : 'less'} effort
      </span>
    {/if}
  </div>
  <div class="instrument" use:tooltip={provider === 'codex' ? 'Autopilot budget per Codex usage window' : 'Autopilot budget per 5h window'}>
    <span class="instrument-label">{provider === 'codex' ? 'Window' : '5-hour'}</span>
    <Gauge
      size="md"
      label={provider === 'codex' ? 'Usage window' : '5-hour window'}
      value={usage.window.usedPct}
      limit={limits.windowBudgetPct}
      limitLabel="autopilot budget"
      estimate={composerState.estimate?.provider === provider ? composerState.estimate : null}
    />
  </div>
  <div class="instrument" use:tooltip={weekLimitLabel}>
    <span class="instrument-label">Week</span>
    <Gauge size="md" label="This week" value={usage.week.usedPct} limit={weekLimit} limitLabel={weekLimitLabel.toLowerCase()} />
  </div>
</section>

{#if s.providerErrors[provider]}
  <p class="usage-error" role="status">{s.providerErrors[provider]}</p>
{:else if usage.source === 'none'}
  <p class="usage-error">Usage not reported yet. Refresh to check this account.</p>
{/if}

<div class="facts">
  {#if usage.spentUsd}
    <div class="fact">
      <span class="fl">Spent</span>
      <span class="fv tabular">{usd(usage.spentUsd.window, settings.apiWindowUsd)}</span>
      <span class="fv tabular">{usd(usage.spentUsd.week, settings.apiWeekUsd)}</span>
    </div>
  {/if}
  <!-- A narrow panel keeps what matters most in each cell (the countdown, the projection); the rest is in the tooltip. -->
  <div class="fact">
    <span class="fl">Resets</span>
    {#each [windowReset, weekReset] as r}
      {@const [at, left] = r.split(' · ')}
      <span class="fv tabular" use:tooltip={r}>{#if left}↻ <span class="more">{at} · </span>{left}{:else}{r}{/if}</span>
    {/each}
  </div>
  <div class="fact">
    <span class="fl">Pace</span>
    <span class="fv tabular" use:tooltip={windowPace?.long ?? null}>{windowPace?.short ?? 'on track'}</span>
    <span class="fv tabular" class:warn={fc?.week.state === 'ahead'} use:tooltip={weekPace?.long ?? null}>{weekPace?.short ?? 'on track'}{#if weekPace && 'extra' in weekPace}<span class="more">{weekPace.extra}</span>{/if}</span>
  </div>
</div>

<style>
  /* The same grid as the average view: a name column, then the window and the week. */
  .hero,
  .fact {
    display: grid;
    grid-template-columns: 82px repeat(2, minmax(0, 1fr));
    align-items: center;
    column-gap: 14px;
    min-width: 0;
  }
  .hero {
    padding: 6px 8px;
    border: 1px solid var(--line-subtle);
    border-radius: var(--r-md);
    background: linear-gradient(125deg, var(--usage-wash), var(--surface-2));
  }
  .heading {
    display: grid;
    justify-items: start;
    gap: 2px;
    min-width: 0;
  }
  .heading h3 {
    font-size: calc(14px * var(--fs));
    line-height: calc(19px * var(--fs));
    font-weight: 650;
    letter-spacing: -0.025em;
  }
  .src {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--ink-3);
    font-size: calc(11px * var(--fs));
    line-height: calc(15px * var(--fs));
    white-space: nowrap;
  }
  /* Pacing only leans each card's effort one step. */
  .pace {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    margin-top: 2px;
    padding: 0 6px 0 3px;
    border-radius: var(--r-full);
    background: var(--usage-wash);
    color: var(--usage-ink);
    font-size: calc(10.5px * var(--fs));
    line-height: calc(16px * var(--fs));
    white-space: nowrap;
  }
  .pace.down {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  .instrument {
    display: flex;
    min-width: 0;
    flex-direction: column;
    align-items: center;
    gap: 1px;
  }
  .instrument-label {
    font-size: calc(10px * var(--fs));
    line-height: 13px;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.07em;
    font-weight: 550;
  }
  .instrument :global(.gauge) {
    max-width: 100%;
  }
  .usage-error {
    margin: 6px 9px 0;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  .fact {
    min-height: 43px;
    padding: 6px 9px;
  }
  .fact + .fact {
    border-top: 1px solid var(--line-subtle);
  }
  .fl {
    font-size: calc(12px * var(--fs));
    font-weight: 600;
    color: var(--ink-1);
  }
  .fv {
    min-width: 0;
    overflow: hidden;
    font-size: calc(11.5px * var(--fs));
    color: var(--ink-2);
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fv.warn {
    color: var(--warning-ink);
  }
  .facts {
    container-type: inline-size;
  }
  @container (max-width: 420px) {
    .more {
      display: none;
    }
  }
  @media (max-width: 390px) {
    .hero,
    .fact {
      grid-template-columns: 72px repeat(2, minmax(0, 1fr));
      column-gap: 8px;
    }
  }
</style>
