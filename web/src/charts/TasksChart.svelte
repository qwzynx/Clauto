<script lang="ts">
  import type { Stats } from '../../../shared/types.ts';
  import { linear, niceTicks } from './scale.ts';
  import ChartShell from './ChartShell.svelte';
  import ChartTip from './ChartTip.svelte';
  import { drawn, chartTable } from './session.svelte.ts';
  import EmptyState from '../ui/EmptyState.svelte';

  let { days, doneThisWeek, height = 184 }: { days: Stats['tasksPerDay']; doneThisWeek: number; height?: number } = $props();

  // Lanes are states, so they use the status colours, each named in the legend.
  const KEYS = [
    { key: 'done', label: 'Done', color: 'var(--good)' },
    { key: 'testing', label: 'Testing', color: 'var(--warning)' },
    { key: 'blocked', label: 'Blocked', color: 'var(--critical)' },
  ] as const;

  let width = $state(0);
  const m = { top: 10, right: 6, bottom: 22, left: 24 };
  const total = (d: Stats['tasksPerDay'][number]) => d.done + d.testing + d.blocked;
  const ticks = $derived(niceTicks(Math.max(2, ...days.map(total)), 3).map((t) => Math.round(t)).filter((t, i, a) => a.indexOf(t) === i));
  const top = $derived(ticks[ticks.length - 1]);
  const H = $derived(height - 22);
  const y = $derived(linear(0, top, H - m.bottom, m.top));
  const band = $derived(Math.max(0, (width - m.left - m.right) / Math.max(1, days.length)));
  const barW = $derived(Math.max(0, Math.min(24, band * 0.62)));
  const any = $derived(days.some((d) => total(d) > 0));
  let hover = $state<number | null>(null);

  function segs(d: Stats['tasksPerDay'][number]) {
    let acc = 0;
    return KEYS.filter((k) => d[k.key] > 0).map((k) => {
      const y0 = y(acc);
      acc += d[k.key];
      return { ...k, y: y(acc), h: Math.max(0, y0 - y(acc)) };
    });
  }
  const dayLabel = (s: string) => new Date(s + 'T12:00').toLocaleDateString([], { weekday: 'narrow' });
  const dayFull = (s: string) => new Date(s + 'T12:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

  let drawing = $state(!drawn.cards);
  $effect(() => {
    if (width > 0 && any && !drawn.cards) {
      drawn.cards = true;
      const id = setTimeout(() => (drawing = false), 900);
      return () => clearTimeout(id);
    }
  });
</script>

<ChartShell
  title="Cards moved · 14 days"
  kpi={{ value: doneThisWeek, format: (n) => String(Math.round(n)), label: 'done this week', hint: 'moved to Testing or Done since Monday' }}
  tableOn={chartTable.get('cards')}
  ontable={(v) => chartTable.set('cards', v)}
  {height}
  bind:width
>
  {#if !any}
    <EmptyState compact icon="board" title="No cards moved yet" description="Cards Clauto moves to Done, Testing or Blocked show up here, per day." />
  {:else if chartTable.get('cards')}
    <div class="tbl" style="max-height: {height}px">
      <table class="table tabular">
        <thead><tr><th>Day</th>{#each KEYS as k (k.key)}<th class="num">{k.label}</th>{/each}</tr></thead>
        <tbody>
          {#each [...days].reverse() as d (d.day)}
            <tr><td>{dayFull(d.day)}</td>{#each KEYS as k (k.key)}<td class="num">{d[k.key]}</td>{/each}</tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <ul class="legend" aria-label="Legend">
      {#each KEYS as k (k.key)}<li><span class="sw" style="background: {k.color}"></span>{k.label}</li>{/each}
    </ul>
    <svg class="plot" {width} height={H} role="img" aria-label="Cards moved to Done, Testing and Blocked per day, last 14 days">
      {#each ticks as v (v)}
        <line x1={m.left} x2={Math.max(m.left, width - m.right)} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
        <text x={m.left - 8} y={y(v)} text-anchor="end" dominant-baseline="middle" class="tabular ax">{v}</text>
      {/each}
      {#each days as d, i (d.day)}
        {@const cx = m.left + band * i + band / 2}
        {@const ss = segs(d)}
        {#each ss as s, j (s.key)}
          <rect
            x={cx - barW / 2}
            y={s.y}
            width={barW}
            height={Math.max(0, s.h - (j > 0 ? 2 : 0))}
            rx={j === ss.length - 1 ? Math.min(3, barW / 2) : 0}
            fill={s.color}
            opacity={hover === null || hover === i ? 1 : 0.4}
            class="bar"
            class:grow={drawing}
            style={drawing ? `animation-delay: ${i * 25}ms` : ''}
          />
        {/each}
        <text x={cx} y={H - 6} text-anchor="middle" class="ax">{dayLabel(d.day)}</text>
        <rect x={cx - band / 2} y={m.top} width={band} height={Math.max(0, H - m.top - m.bottom)} fill="transparent" role="presentation" onpointerenter={() => (hover = i)} onpointerleave={() => (hover = null)} />
      {/each}
    </svg>
    {#if hover !== null}
      {@const d = days[hover]}
      <ChartTip x={m.left + band * hover + band} y={30} {width}>
        <div class="tt">{dayFull(d.day)}</div>
        {#each KEYS as k (k.key)}
          <div class="tr"><span class="sw" style="background: {k.color}"></span>{k.label}<span class="tv tabular">{d[k.key]}</span></div>
        {/each}
      </ChartTip>
    {/if}
  {/if}
</ChartShell>

<style>
  .legend {
    display: flex;
    gap: 14px;
    height: 22px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 12px;
    color: var(--ink-2);
  }
  .legend li {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .sw {
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 3px;
  }
  .plot {
    display: block;
    overflow: hidden;
  }
  .ax {
    font-size: 10.5px;
    fill: var(--ink-3);
  }
  .bar {
    transition: opacity 150ms;
  }
  .bar.grow {
    transform-box: fill-box;
    transform-origin: bottom;
    animation: grow-up 500ms var(--ease-out) backwards;
  }
  .tt {
    margin-bottom: 2px;
    color: var(--ink-3);
  }
  .tr {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .tv {
    margin-left: auto;
    padding-left: 12px;
    font-weight: 650;
  }
  .tbl {
    overflow: auto;
  }
</style>
