<script lang="ts">
  import type { Estimate, UsageState } from '../../../shared/types.ts';
  import { pct, range, usdRange } from '../lib/format.ts';

  let { estimate, usage, actual = null }: { estimate: Estimate | null; usage: UsageState | undefined; actual?: number | null } = $props();

  const used = $derived(Math.min(100, usage?.window.usedPct ?? 0));
  const lo = $derived(estimate?.window ? Math.min(100 - used, estimate.window.lo) : 0);
  const hi = $derived(estimate?.window ? Math.min(100 - used, estimate.window.hi) : 0);
  const color = 'var(--series-1)';
  // With API billing, cost units are the dollars the key is billed.
  const api = $derived(usage?.source === 'api');
  const inRange = $derived(actual !== null && estimate?.window ? actual >= estimate.window.lo && actual <= estimate.window.hi : null);
</script>

<div class="w-full">
  <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
    {#if actual !== null}
      <span class="text-sm">
        <span class="font-semibold">Used {pct(actual, 2)}</span>
        <span class="text-ink-3">of the 5h {api ? 'budget' : 'window'}</span>
        {#if estimate?.window}
          <span class="text-ink-3">· est {range(estimate.window.lo, estimate.window.hi)}</span>
          <span class="ml-1 text-xs font-medium {inRange ? 'text-good-ink' : 'text-ink-2'}">{inRange ? '✓ in range' : actual > estimate.window.hi ? '↑ above estimate' : '↓ below estimate'}</span>
        {/if}
      </span>
    {:else if estimate?.window}
      <span class="text-sm">
        {#if api}<span class="tabular font-semibold">{usdRange(estimate.units.lo, estimate.units.hi)}</span> <span class="text-ink-3">·</span>{/if}
        <span class="tabular {api ? 'text-ink-2' : 'font-semibold'}">{range(estimate.window.lo, estimate.window.hi)}</span>
        <span class="text-ink-3">of 5h {api ? 'budget' : 'window'}</span>
        {#if estimate.week}<span class="tabular text-ink-3"> · {range(estimate.week.lo, estimate.week.hi)} of week</span>{/if}
      </span>
    {:else}
      <span class="text-sm text-ink-3">Type a prompt to see an estimate</span>
    {/if}
    {#if estimate && actual === null}
      <span class="text-xs text-ink-3" title="{estimate.samples} past runs · {estimate.basis === 'prior' ? 'starting guesses' : 'fitted to your runs'}">
        {estimate.basis === 'prior' ? 'rough: learns from each run' : `fitted on ${estimate.samples} runs`}{estimate.calibrated ? '' : ' · uncalibrated'}
      </span>
    {/if}
  </div>

  <!-- Window bar: already used · estimated range (or actual) · free -->
  <div class="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
    <div class="absolute inset-y-0 left-0 rounded-l-full" style="width: {used}%; background: {color}; opacity: 0.55"></div>
    {#if actual !== null}
      <div class="absolute inset-y-0" style="left: calc({used}% + 2px); width: max(3px, {Math.min(100 - used, actual)}%); background: {color}; border-radius: 0 4px 4px 0"></div>
    {:else if estimate?.window}
      <div class="absolute inset-y-0" style="left: calc({used}% + 2px); width: max(2px, {lo}%); background: {color}"></div>
      <div
        class="absolute inset-y-0"
        style="left: calc({used + lo}% + 2px); width: max(2px, {hi - lo}%); background: repeating-linear-gradient(135deg, {color} 0 3px, transparent 3px 6px); border-radius: 0 4px 4px 0"
      ></div>
    {/if}
  </div>
  <div class="tabular mt-1 flex justify-between text-[11px] text-ink-3">
    <span>{usage?.window.usedPct !== null && usage?.window.usedPct !== undefined ? `${pct(usage.window.usedPct)} used before this` : 'window usage unknown'}</span>
    <span>100%</span>
  </div>
</div>
