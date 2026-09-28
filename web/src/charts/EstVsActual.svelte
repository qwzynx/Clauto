<script lang="ts">
  import type { Stats } from '../../../shared/types.ts';
  import { linear, niceTicks, fmtTick } from './scale.ts';
  import { providerColor, providerName, pct, range } from '../lib/format.ts';

  let { points, accuracy }: { points: Stats['estVsActual']; accuracy: number | null } = $props();

  let width = $state(300);
  const height = 220;
  const m = { top: 12, right: 14, bottom: 30, left: 38 };
  const max = $derived(Math.max(0.5, ...points.map((p) => Math.max(p.hi, p.actual))) * 1.05);
  const ticks = $derived(niceTicks(max, 4));
  const top = $derived(ticks[ticks.length - 1]);
  const x = $derived(linear(0, top, m.left, width - m.right));
  const y = $derived(linear(0, top, height - m.bottom, m.top));
  const providers = $derived([...new Set(points.map((p) => p.provider))]);
  let hover = $state<number | null>(null);
</script>

<section class="card p-4 sm:p-5">
  <header class="flex items-baseline justify-between gap-2">
    <h3 class="text-[15px] font-semibold">Estimated vs actual</h3>
    {#if accuracy !== null}<span class="tabular text-xs text-ink-3">{Math.round(accuracy * 100)}% within range</span>{/if}
  </header>
  {#if providers.length > 1}
    <div class="mt-2 flex gap-4 text-xs text-ink-2">
      {#each providers as p}<span class="flex items-center gap-1.5"><span class="h-2 w-2 rounded-full" style="background: {providerColor(p)}"></span>{providerName(p)}</span>{/each}
    </div>
  {/if}
  {#if points.length === 0}
    <p class="flex h-[220px] items-center justify-center px-6 text-center text-sm text-ink-3">Each run's estimate is compared with what it actually used, and the estimates learn from the difference.</p>
  {:else}
    <div class="relative mt-2 w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
      <svg class="block" {width} {height} role="img" aria-label="Estimated versus actual usage per run, % of 5-hour window">
        {#each ticks as v}
          <line x1={m.left} x2={width - m.right} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
          <text x={m.left - 8} y={y(v)} text-anchor="end" dominant-baseline="middle" class="tabular" style="font-size: 10.5px; fill: var(--ink-3)">{fmtTick(v)}%</text>
          <text x={x(v)} y={height - 14} text-anchor="middle" class="tabular" style="font-size: 10.5px; fill: var(--ink-3)">{fmtTick(v)}</text>
        {/each}
        <text x={(m.left + width - m.right) / 2} y={height - 1} text-anchor="middle" style="font-size: 10.5px; fill: var(--ink-3)">estimated %</text>
        <!-- perfect-estimate diagonal -->
        <line x1={x(0)} y1={y(0)} x2={x(top)} y2={y(top)} stroke="var(--ink-3)" stroke-dasharray="3 4" />
        {#each points as p, i}
          {#if hover === i}<line x1={x(p.lo)} x2={x(p.hi)} y1={y(p.actual)} y2={y(p.actual)} stroke={providerColor(p.provider)} stroke-width="2" stroke-linecap="round" opacity="0.5" />{/if}
          <circle cx={x(p.est)} cy={y(p.actual)} r={hover === i ? 6 : 4.5} fill={providerColor(p.provider)} stroke="var(--surface)" stroke-width="2" />
          <!-- larger invisible hit target -->
          <circle cx={x(p.est)} cy={y(p.actual)} r="11" fill="transparent" role="presentation" onpointerenter={() => (hover = i)} onpointerleave={() => (hover = null)} />
        {/each}
      </svg>
      {#if hover !== null}
        {@const p = points[hover]}
        <div class="card pointer-events-none absolute z-10 px-3 py-2 text-xs" style="left: {Math.min(x(p.est) + 12, width - 180)}px; top: {Math.max(0, y(p.actual) - 50)}px">
          <div class="font-medium">{providerName(p.provider)} · {p.kind}</div>
          <div class="text-ink-2">estimated {range(p.lo, p.hi)}</div>
          <div class="tabular font-semibold">actual {pct(p.actual, 2)}</div>
        </div>
      {/if}
    </div>
  {/if}
</section>
