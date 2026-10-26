<script lang="ts">
  import { PROVIDER_NAMES, PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
  import { limitsFor, weekCapToday } from '../../../../shared/limits.ts';
  import Gauge from '../../ui/Gauge.svelte';
  import Meter from '../../ui/Meter.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import Icon from '../Icon.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { refreshUsage } from '../../lib/actions.ts';
  import { ago, clockTime, countdown, pct, resetAt } from '../../lib/format.ts';
  import { composerState } from '../composer/state.svelte.ts';

  // One account in the instrument cluster: its 5-hour window as the big gauge, its week beside it, and under each the
  // reset and where use is heading. `mirror` puts the big gauge on the outside edge for the pod on the right.
  // Every instrument keeps the same three lines under it, so a reading changing never changes the pod's height.
  // `compact` swaps the gauges for two short bars, for a stack of accounts under their average.
  let { s, provider, mirror = false, compact = false }: { s: AppState; provider: Provider; mirror?: boolean; compact?: boolean } = $props();

  const usage = $derived(s.providerUsage[provider]);
  const settings = $derived(s.settings);
  const limits = $derived(limitsFor(settings, provider));
  const weekLimit = $derived(weekCapToday(limits, new Date(app.now), usage.week.resetsAt));
  const weekLimitLabel = $derived(limits.weeklyRamp ? "Today's share of the weekly cap" : 'Weekly cap');
  const weekday = (t: number) => `${new Date(t).toLocaleDateString([], { weekday: 'short' })} ${clockTime(t)}`;
  const windowReset = $derived(usage.window.resetsAt ? resetAt(usage.window.resetsAt, app.now, countdown) : 'No active window');
  const weekReset = $derived(usage.week.resetsAt ? resetAt(usage.week.resetsAt, app.now, countdown) : 'No reset yet');

  const fc = $derived(s.forecast?.[provider]);
  const windowPace = $derived(
    fc?.window.budgetAt ? { short: `budget out ${clockTime(fc.window.budgetAt)}`, long: `At this pace the budget runs out at ${clockTime(fc.window.budgetAt)}`, warn: true } : null,
  );
  const weekPace = $derived.by(() => {
    const w = fc?.week;
    if (!w || w.projectedPct === null || !usage.week.resetsAt) return null;
    if (w.capAt) return { short: `cap ${weekday(w.capAt)}`, long: `At this pace the weekly cap is reached ${weekday(w.capAt)}`, warn: true };
    return { short: `~${Math.round(w.projectedPct)}% by reset`, long: `On pace for ~${Math.round(w.projectedPct)}% by ${weekday(usage.week.resetsAt)} (cap ${limits.weeklyCapPct}%)`, warn: w.state === 'ahead' };
  });
  const step = $derived(fc?.pace.step ?? 0);
  const usd = (n: number, of: number) => `$${n.toFixed(2)} of $${of}`;

  const source = $derived.by(() => {
    if (s.providerErrors[provider] && (usage.source === 'none' || usage.source === 'api')) return { tone: 'off' as const, text: 'not set up', tip: s.providerErrors[provider]! };
    if (usage.source === 'api') return { tone: 'idle' as const, text: 'API key', tip: `Billed to ${provider === 'claude' ? 'an Anthropic' : provider === 'codex' ? 'an OpenAI' : 'a Gemini'} API key; % of the spending budgets set in Settings` };
    if (usage.source === 'server') return { tone: 'good' as const, text: ago(usage.updatedAt, app.now), tip: `Reported by ${PROVIDER_NAMES[provider]}, including use outside Clauto` };
    if (usage.source === 'local') return { tone: 'warning' as const, text: 'estimated', tip: `${PROVIDER_NAMES[provider]} hasn't reported its limits yet, so Clauto counts usage itself` };
    return { tone: 'off' as const, text: 'no data', tip: 'Usage not reported yet. Refresh to check this account.' };
  });

  // An API-key account has nothing to read; the button stays (disabled) so the header never changes shape.
  const canRefresh = $derived(usage.source !== 'api');
  let busy = $state(false);
  async function refresh() {
    busy = true;
    try {
      await refreshUsage(provider);
    } finally {
      busy = false;
    }
  }

  const windowSpent = $derived(usage.spentUsd ? usd(usage.spentUsd.window, provider === 'codex' ? settings.codexApiWindowUsd : provider === 'antigravity' ? settings.antigravityApiWindowUsd : settings.apiWindowUsd) : null);
  const weekSpent = $derived(usage.spentUsd ? usd(usage.spentUsd.week, provider === 'codex' ? settings.codexApiWeekUsd : provider === 'antigravity' ? settings.antigravityApiWeekUsd : settings.apiWeekUsd) : null);
  const estimate = $derived(composerState.estimate?.provider === provider ? composerState.estimate : null);

  const error = $derived(s.providerErrors[provider] ?? (usage.source === 'none' ? 'Usage not reported yet. Refresh to check this account.' : null));
  const windowName = $derived(provider === 'codex' ? 'Usage window' : '5-hour window');
</script>

{#snippet lines(reset: string, pace: { short: string; long: string; warn?: boolean } | null, spent: string | null)}
  {@const [at, left] = reset.split(' · ')}
  <span class="meta tabular" use:tooltip={reset}>{#if left}↻ {at} · {left}{:else}{reset}{/if}</span>
  <span class="meta tabular" class:warn={pace?.warn} use:tooltip={pace?.long ?? null}>{spent ?? pace?.short ?? 'on track'}</span>
{/snippet}

<!-- One bar: what it measures, the bar with its limit notch, the reading; under it the countdown and the pace. -->
{#snippet bar(name: string, label: string, w: { usedPct: number | null; resetsAt: number | null }, limit: number, reset: string, pace: { short: string; long: string; warn?: boolean } | null, spent: string | null, est: { lo: number; hi: number } | null)}
  <span class="bl" use:tooltip={label}>{name}</span>
  <Meter size="md" {label} value={w.usedPct} {limit} estimate={est} />
  <span class="bv tabular" class:over={w.usedPct !== null && w.usedPct > limit} use:tooltip={`${w.usedPct === null ? 'Unknown' : pct(w.usedPct)} of a ${pct(limit)} limit`}>{w.usedPct === null ? '–' : pct(w.usedPct)}</span>
  <span class="bm tabular">
    <span class="left" use:tooltip={reset}>{w.resetsAt && w.resetsAt > app.now ? `↻ ${countdown(w.resetsAt, app.now)}` : reset}</span>
    <span class="pc" class:warn={pace?.warn} use:tooltip={pace?.long ?? null}>{spent ?? pace?.short ?? 'on track'}</span>
  </span>
{/snippet}

<section class="pod" class:mirror aria-label="{PROVIDER_NAMES[provider]} usage">
  <header class="pod-head">
    <h2 class="pod-name"><span class="mark {provider}" aria-hidden="true"></span>{PROVIDER_SHORT[provider]}</h2>
    <span class="src" use:tooltip={source.tip}><StatusDot tone={source.tone} size="sm" ping={usage.updatedAt} /><span class="tabular">{source.text}</span></span>
    {#if step}
      <span class="pace" class:down={step < 0} use:tooltip={fc?.pace.why ?? ''}>
        <Icon name={step > 0 ? 'chevron-up' : 'chevron-down'} size={12} />{step > 0 ? 'more' : 'less'} effort
      </span>
    {/if}
    <button
      type="button"
      class="btn btn-ghost btn-icon btn-sm refresh"
      aria-label="Refresh {PROVIDER_NAMES[provider]} usage"
      aria-busy={busy || undefined}
      disabled={!canRefresh}
      use:tooltip={canRefresh ? `Update usage from ${PROVIDER_NAMES[provider]}` : source.tip}
      onclick={refresh}
    >
      {#if busy}<Spinner size={15} />{:else}<Icon name="refresh" size={15} />{/if}
    </button>
  </header>

  {#if compact}
    <div class="bars">
      {@render bar(provider === 'codex' ? 'Window' : '5h', windowName, usage.window, limits.windowBudgetPct, windowReset, windowPace, windowSpent, estimate)}
      {@render bar('Week', weekLimitLabel, usage.week, weekLimit, weekReset, weekPace, weekSpent, null)}
    </div>
  {:else}
    <div class="gauges">
      <div class="inst big">
        <Gauge size="xl" label={windowName} value={usage.window.usedPct} limit={limits.windowBudgetPct} limitLabel="autopilot budget" {estimate} />
        <span class="cap">{windowName}</span>
        {@render lines(windowReset, windowPace, windowSpent)}
      </div>
      <div class="inst">
        <Gauge size="lg" label="This week" value={usage.week.usedPct} limit={weekLimit} limitLabel={weekLimitLabel.toLowerCase()} />
        <span class="cap" use:tooltip={weekLimitLabel}>Week</span>
        {@render lines(weekReset, weekPace, weekSpent)}
      </div>
    </div>
  {/if}

  {#if error}<p class="err" role="status"><Icon name="alert" size={13} /><span>{error}</span></p>{/if}
</section>

<style>
  .pod {
    display: flex;
    flex-direction: column;
    min-width: 0;
    container-type: inline-size;
  }
  .pod-head {
    display: flex;
    align-items: center;
    gap: 6px 10px;
    min-height: 30px;
    min-width: 0;
  }
  .pod-name {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-2);
  }
  .mark {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--limit);
  }
  .mark.codex {
    background: var(--series-aqua);
  }
  .mark.antigravity { background: var(--series-violet); }
  .src {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    color: var(--ink-3);
    font-size: calc(12px * var(--fs, 1));
    white-space: nowrap;
  }
  .pace {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 0 7px 0 4px;
    border-radius: var(--r-full);
    background: var(--usage-wash);
    color: var(--usage-ink);
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    white-space: nowrap;
  }
  .pace.down {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  .refresh {
    margin-left: auto;
    color: var(--ink-3);
  }
  /* Centered in the room the pod has (autopilot beside it is often taller); captions line up along the bottom. */
  .gauges {
    margin-block: auto;
    padding-top: 12px;
    display: flex;
    align-items: flex-end;
    justify-content: space-evenly;
    gap: 16px;
    min-width: 0;
  }
  /* Compact: label | bar | reading, with the countdown and pace under the bar. */
  .bars {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 0 10px;
    padding-top: 6px;
  }
  /* Wide enough for "Window", so every account's bars start at the same x. */
  .bl {
    min-width: 4.2em;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-2);
  }
  .bv {
    min-width: 3.4em;
    text-align: right;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 650;
    color: var(--ink-1);
  }
  .bv.over {
    color: var(--critical-ink);
  }
  .bm {
    grid-column: 2 / 4;
    display: flex;
    justify-content: space-between;
    gap: 10px;
    min-width: 0;
    margin-bottom: 4px;
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
    white-space: nowrap;
  }
  .bm > span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bm .left {
    flex: 0 1 auto;
  }
  .bm .pc {
    flex: 0 1 auto;
  }
  .bm .warn {
    color: var(--warning-ink);
  }
  .mirror .gauges {
    flex-direction: row-reverse;
  }
  .inst {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    text-align: center;
  }
  .inst :global(.gauge) {
    margin-bottom: 6px;
  }
  .cap {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .meta {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
  }
  .meta.warn {
    color: var(--warning-ink);
  }
  .err {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin-top: 12px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  .err :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--warning-ink);
  }
  /* A narrow pod (a small phone, larger text) scales both gauges down rather than spill out of it. */
  @container (max-width: 330px) {
    .big :global(.gauge) {
      --gauge-size: 132px;
    }
    .inst:not(.big) :global(.gauge) {
      --gauge-size: 96px;
    }
    .gauges {
      gap: 8px;
    }
  }
</style>
