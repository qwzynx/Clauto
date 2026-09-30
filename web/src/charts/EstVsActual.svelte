<script lang="ts">
  import type { Stats } from '../../../shared/types.ts';
  import { linear, niceTicks, fmtTick } from './scale.ts';
  import ChartShell from './ChartShell.svelte';
  import ChartTip from './ChartTip.svelte';
  import { drawn, chartTable } from './session.svelte.ts';
  import EmptyState from '../ui/EmptyState.svelte';
  import { pct, range } from '../lib/format.ts';

  let { points, accuracy, height = 184 }: { points: Stats['estVsActual']; accuracy: number | null; height?: number } = $props();

  let width = $state(0);
  const m = { top: 10, right: 12, bottom: 34, left: 34 };
  const max = $derived(Math.max(0.5, ...points.map((p) => Math.max(p.hi, p.actual, p.est))) * 1.05);
  const ticks = $derived(niceTicks(max, 3));
  const top = $derived(ticks[ticks.length - 1]);
  const x = $derived(linear(0, top, m.left, Math.max(m.left + 1, width - m.right)));
  const y = $derived(linear(0, top, height - m.bottom, m.top));

  // Nearest point within 28px (touch and mouse alike).
  let hover = $state<number | null>(null);
  function onMove(e: PointerEvent) {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    let best = -1;
    let bd = 28 * 28;
    points.forEach((p, i) => {
      const d = (x(p.est) - px) ** 2 + (y(p.actual) - py) ** 2;
      if (d < bd) (bd = d), (best = i);
    });
    hover = best < 0 ? null : best;
  }
  const inRange = (p: Stats['estVsActual'][number]) => p.actual >= p.lo && p.actual <= p.hi;

  let drawing = $state(!drawn.estimates);
  $effect(() => {
    if (width > 0 && points.length && !drawn.estimates) {
      drawn.estimates = true;
      const id = setTimeout(() => (drawing = false), 900);
      return () => clearTimeout(id);
    }
  });
</script>

<ChartShell
  title="Estimated vs actual"
  kpi={{ value: accuracy === null ? null : Math.round(accuracy * 100), format: (n) => `${Math.round(n)}%`, label: 'within range', hint: 'runs that landed inside their estimated range' }}
  tableOn={chartTable.get('estimates')}
  ontable={(v) => chartTable.set('estimates', v)}
  {height}
  bind:width
>
  {#if points.length === 0}
    <EmptyState compact icon="chart" title="Nothing to compare yet" description="Each run's estimate is compared with what it actually used, and the estimates learn from the difference." />
  {:else if chartTable.get('estimates')}
    <div class="tbl" style="max-height: {height}px">
      <table class="table tabular">
        <thead><tr><th>Run</th><th class="num">Estimated</th><th class="num">Actual</th></tr></thead>
        <tbody>
          {#each [...points].reverse().slice(0, 100) as p, i (i)}
            <tr>
              <td class="cap">{p.kind}</td>
              <td class="num">{range(p.lo, p.hi)}</td>
              <td class="num" class:miss={!inRange(p)}>{pct(p.actual, 2)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <svg class="plot" {width} {height} role="img" aria-label="Estimated versus actual usage per run, % of the 5-hour window. {accuracy === null ? '' : `${Math.round(accuracy * 100)}% within range.`}" onpointermove={onMove} onpointerleave={() => (hover = null)}>
      {#each ticks as v (v)}
        <line x1={m.left} x2={Math.max(m.left, width - m.right)} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
        <text x={m.left - 8} y={y(v)} text-anchor="end" dominant-baseline="middle" class="tabular ax">{fmtTick(v)}%</text>
        <text x={x(v)} y={height - m.bottom + 14} text-anchor="middle" class="tabular ax">{fmtTick(v)}</text>
      {/each}
      <text x={(m.left + width - m.right) / 2} y={height - 3} text-anchor="middle" class="ax">estimated %</text>
      <line x1={x(0)} y1={y(0)} x2={x(top)} y2={y(top)} stroke="var(--ink-3)" stroke-dasharray="3 4" />
      {#if hover !== null}
        {@const p = points[hover]}
        <line x1={x(p.lo)} x2={x(p.hi)} y1={y(p.actual)} y2={y(p.actual)} stroke="var(--usage)" stroke-width="2" stroke-linecap="round" opacity="0.5" />
      {/if}
      {#each points as p, i (i)}
        <circle cx={x(p.est)} cy={y(p.actual)} r="4" fill="var(--usage)" stroke="var(--surface-1)" stroke-width="2" class:dot={drawing} style={drawing ? `animation-delay: ${Math.min(i, 30) * 15}ms` : ''} />
      {/each}
      {#if hover !== null}
        {@const p = points[hover]}
        <circle cx={x(p.est)} cy={y(p.actual)} r="7" fill="none" stroke="var(--usage)" stroke-width="1.5" />
      {/if}
    </svg>
    {#if hover !== null}
      {@const p = points[hover]}
      <ChartTip x={x(p.est)} y={Math.max(0, y(p.actual) - 62)} {width}>
        <div class="tk">{p.kind}</div>
        <div class="tt">estimated {range(p.lo, p.hi)}</div>
        <div class="tv tabular">actual {pct(p.actual, 2)}</div>
      </ChartTip>
    {/if}
  {/if}
</ChartShell>

<style>
  .plot {
    display: block;
    overflow: hidden;
    touch-action: pan-y;
  }
  .ax {
    font-size: 10.5px;
    fill: var(--ink-3);
  }
  .dot {
    transform-box: fill-box;
    transform-origin: center;
    animation: pop 300ms var(--ease-spring) backwards;
  }
  .tk {
    font-weight: 600;
    text-transform: capitalize;
  }
  .tt {
    color: var(--ink-2);
  }
  .tv {
    font-weight: 650;
  }
  .tbl {
    overflow: auto;
  }
  .cap {
    text-transform: capitalize;
  }
  .miss {
    color: var(--warning-ink);
  }
</style>
