<script lang="ts">
  import type { Estimate, UsageState } from '../../../shared/types.ts';
  import { pct, range, usdRange } from '../lib/format.ts';
  import { app } from '../lib/store.svelte.ts';
  import Meter from '../ui/Meter.svelte';

  // What a prompt will cost of the 5-hour window: blue = used before, hatch = the estimate range
  // (solid blue = the actual cost after the run), orange tick = autopilot's window budget.
  let {
    estimate,
    usage,
    actual = null,
    budget = undefined,
    compact = false,
  }: {
    estimate: Estimate | null;
    usage: UsageState | undefined;
    actual?: number | null;
    /** Budget tick (% of the window). Defaults to settings.windowBudgetPct; null hides it. */
    budget?: number | null;
    /** Just the figure and the bar: the basis moves to a tooltip and the scale line goes. */
    compact?: boolean;
  } = $props();

  const usedRaw = $derived(usage?.window.usedPct ?? null);
  const used = $derived(Math.min(100, usedRaw ?? 0));
  const tick = $derived(budget === undefined ? (app.state?.settings.windowBudgetPct ?? null) : budget);
  // With API billing, cost units are the dollars the key is billed.
  const api = $derived(usage?.source === 'api');
  const inRange = $derived(actual !== null && estimate?.window ? actual >= estimate.window.lo && actual <= estimate.window.hi : null);
  const valueText = $derived(
    actual !== null
      ? `This prompt used ${pct(actual, 2)} of the 5-hour window, on top of ${pct(usedRaw)} used before`
      : estimate?.window
        ? `This prompt will use about ${range(estimate.window.lo, estimate.window.hi).replace('~', '')} of the 5-hour window, on top of ${pct(usedRaw)} used`
        : `${pct(usedRaw)} of the 5-hour window used`,
  );
</script>

<div class="eb" class:compact>
  <div class="eb-head">
    {#if actual !== null}
      <span class="eb-main">
        <span class="strong tabular">Used {pct(actual, 2)}</span>
        <span class="muted">of the 5h {api ? 'budget' : 'window'}</span>
        {#if estimate?.window}
          <span class="muted tabular">· est {range(estimate.window.lo, estimate.window.hi)}</span>
          <span class="verdict" class:ok={inRange}>{inRange ? '✓ in range' : actual > estimate.window.hi ? '↑ above estimate' : '↓ below estimate'}</span>
        {/if}
      </span>
    {:else if estimate?.window}
      <span class="eb-main">
        {#if api}<span class="strong tabular">{usdRange(estimate.units.lo, estimate.units.hi)}</span> <span class="muted">·</span>{/if}
        <span class="tabular" class:strong={!api} class:sub={api}>{range(estimate.window.lo, estimate.window.hi)}</span>
        <span class="muted">of 5h {api ? 'budget' : 'window'}</span>
        {#if estimate.week}<span class="muted tabular"> · {range(estimate.week.lo, estimate.week.hi)} of week</span>{/if}
      </span>
    {:else}
      <span class="eb-main muted">Type a prompt to see an estimate</span>
    {/if}
    {#if estimate && actual === null && !compact}
      <span class="basis" title="{estimate.samples} past runs · {estimate.basis === 'prior' ? 'starting guesses' : 'fitted to your runs'}">
        {estimate.basis === 'prior' ? 'rough: learns from each run' : `fitted on ${estimate.samples} runs`}{estimate.calibrated ? '' : ' · uncalibrated'}
      </span>
    {/if}
  </div>

  <Meter
    class="eb-bar"
    size="lg"
    label="5-hour window"
    value={used}
    estimate={actual === null && estimate?.window ? { lo: estimate.window.lo, hi: estimate.window.hi } : null}
    actual={actual}
    limit={tick}
    {valueText}
  />

  {#if !compact}<div class="eb-foot tabular">
    <span>{usedRaw !== null ? `${pct(usedRaw)} used before this` : 'window usage unknown'}</span>
    <span>
      {#if tick !== null}<span class="budget"><span class="bdot"></span>budget {pct(tick)}</span>{/if}
      100%
    </span>
  </div>{/if}
</div>

<style>
  .eb {
    width: 100%;
    min-width: 0;
  }
  .eb-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 2px 12px;
  }
  .compact .eb-main { font-size: calc(12px * var(--fs)); line-height: calc(17px * var(--fs)); }
  .compact :global(.eb-bar) { margin-top: 6px; }
  .eb-main {
    min-width: 0;
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
  }
  .strong {
    font-weight: 600;
    color: var(--ink-1);
  }
  .sub {
    color: var(--ink-2);
  }
  .muted {
    color: var(--ink-3);
  }
  .verdict {
    margin-left: 4px;
    font-size: calc(12px * var(--fs, 1));
    font-weight: 500;
    color: var(--ink-2);
  }
  .verdict.ok {
    color: var(--good-ink);
  }
  .basis {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
  .eb :global(.eb-bar) {
    margin-top: 10px;
  }
  .eb-foot {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin-top: 6px;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    color: var(--ink-3);
  }
  .budget {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-right: 10px;
  }
  .bdot {
    width: 2px;
    height: 9px;
    border-radius: 1px;
    background: var(--limit);
  }
</style>
