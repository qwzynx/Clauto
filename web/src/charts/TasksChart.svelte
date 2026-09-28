<script lang="ts">
  import type { Stats } from '../../../shared/types.ts';
  import { linear, niceTicks } from './scale.ts';

  let { days }: { days: Stats['tasksPerDay'] } = $props();

  // Lanes are states, so they use the status colors, each with its label in the legend.
  const KEYS = [
    { key: 'done', label: 'Done', color: 'var(--good)' },
    { key: 'testing', label: 'Testing', color: 'var(--warning)' },
    { key: 'blocked', label: 'Blocked', color: 'var(--critical)' },
  ] as const;

  let width = $state(300);
  const height = 220;
  const m = { top: 12, right: 8, bottom: 26, left: 26 };
  const total = (d: Stats['tasksPerDay'][number]) => d.done + d.testing + d.blocked;
  const ticks = $derived(niceTicks(Math.max(2, ...days.map(total)), 3).map((t) => Math.round(t)).filter((t, i, a) => a.indexOf(t) === i));
  const top = $derived(ticks[ticks.length - 1]);
  const y = $derived(linear(0, top, height - m.bottom, m.top));
  const band = $derived((width - m.left - m.right) / Math.max(1, days.length));
  const barW = $derived(Math.max(4, Math.min(28, band * 0.62)));
  const any = $derived(days.some((d) => total(d) > 0));
  let hover = $state<number | null>(null);

  function segs(d: Stats['tasksPerDay'][number]) {
    let acc = 0;
    return KEYS.filter((k) => d[k.key] > 0).map((k) => {
      const y0 = y(acc);
      acc += d[k.key];
      return { ...k, y: y(acc), h: y0 - y(acc) };
    });
  }
  const dayLabel = (s: string) => new Date(s + 'T12:00').toLocaleDateString([], { weekday: 'narrow' });
</script>

<section class="card h-full p-4 sm:p-5">
  <header class="flex items-baseline justify-between">
    <h3 class="card-title">Cards moved by Clauto</h3>
    <span class="text-xs text-ink-3">last 14 days</span>
  </header>
  <div class="mt-2 flex gap-4 text-xs text-ink-2">
    {#each KEYS as k}<span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-[4px]" style="background: {k.color}"></span>{k.label}</span>{/each}
  </div>
  {#if !any}
    <p class="flex h-[220px] items-center justify-center text-sm text-ink-3">No cards moved yet.</p>
  {:else}
    <div class="relative mt-2 w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
      <svg class="block" {width} {height} role="img" aria-label="Cards moved to Done, Testing and Blocked per day">
        {#each ticks as v}
          <line x1={m.left} x2={width - m.right} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
          <text x={m.left - 8} y={y(v)} text-anchor="end" dominant-baseline="middle" class="tabular" style="font-size: 10.5px; fill: var(--ink-3)">{v}</text>
        {/each}
        {#each days as d, i}
          {@const cx = m.left + band * i + band / 2}
          {@const ss = segs(d)}
          {#each ss as s, j}
            <!-- 2px surface gap between stacked segments; only the top segment gets rounded ends -->
            <rect
              x={cx - barW / 2}
              y={s.y}
              width={barW}
              height={Math.max(1, s.h - (j > 0 ? 2 : 0))}
              rx={j === ss.length - 1 ? Math.min(4, barW / 2) : 0}
              fill={s.color}
              opacity={hover === null || hover === i ? 1 : 0.45}
              class="bar"
              style="animation-delay: {i * 40}ms"
            />
          {/each}
          <text x={cx} y={height - 8} text-anchor="middle" style="font-size: 10.5px; fill: var(--ink-3)">{dayLabel(d.day)}</text>
          <rect x={cx - band / 2} y={m.top} width={band} height={height - m.top - m.bottom} fill="transparent" role="presentation" onpointerenter={() => (hover = i)} onpointerleave={() => (hover = null)} />
        {/each}
      </svg>
      {#if hover !== null}
        {@const d = days[hover]}
        <div class="card pointer-events-none absolute top-1 z-10 px-3 py-2 text-xs" style="left: {Math.min(m.left + band * hover + band, width - 150)}px">
          <div class="mb-1 text-ink-3">{new Date(d.day + 'T12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</div>
          {#each KEYS as k}<div class="flex items-center gap-2"><span class="h-2 w-2 rounded-sm" style="background: {k.color}"></span>{k.label}<span class="tabular ml-auto pl-4 font-semibold">{d[k.key]}</span></div>{/each}
        </div>
      {/if}
    </div>
  {/if}
</section>

<style>
  .bar {
    transform-box: fill-box;
    transform-origin: bottom;
    animation: grow-up 0.7s var(--ease-out) backwards;
    transition: opacity 0.2s;
  }
</style>
