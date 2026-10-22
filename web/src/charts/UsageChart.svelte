<script lang="ts">
  import type { Settings, Stats } from '../../../shared/types.ts';
  import { limitsFor, weekCapToday } from '../../../shared/limits.ts';
  import { linear } from './scale.ts';
  import ChartShell from './ChartShell.svelte';
  import ChartTip from './ChartTip.svelte';
  import { drawn, chartTable } from './session.svelte.ts';
  import Segmented from '../components/Segmented.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import { persisted } from '../lib/prefs.svelte.ts';
  import { pct, dateTime } from '../lib/format.ts';

  let { points, settings, avg, height = 184, provider = 'claude', weekResetsAt = null }: { points: Stats['usageSeries']; settings: Settings; avg: number | null; height?: number; provider?: 'claude' | 'codex' | 'antigravity'; /** The account's weekly reset, so planned days line up with it. */ weekResetsAt?: number | null } = $props();

  const kind = persisted<'window' | 'week'>('clauto.ui.usageKind', 'window');
  let width = $state(0);
  const m = { top: 10, right: 12, bottom: 22, left: 38 };

  const shown = $derived(points.filter((p) => p[kind.value] !== null));
  // "now" moves when new data arrives, not every second.
  const t1 = $derived.by(() => (void points, Date.now()));
  const t0 = $derived(Math.min(t1 - 24 * 3600_000, ...shown.map((p) => p.t)));
  const x = $derived(linear(t0, t1, m.left, Math.max(m.left + 1, width - m.right)));
  const y = $derived(linear(0, 100, height - m.bottom, m.top));
  // The account's own limits, when Codex is limited apart from Claude.
  const limits = $derived(limitsFor(settings, provider));
  const limit = $derived(kind.value === 'window' ? limits.windowBudgetPct : weekCapToday(limits, new Date(t1), weekResetsAt));
  const limitName = $derived(kind.value === 'window' ? 'budget' : limits.weeklyRamp ? 'today' : 'cap');
  const last = $derived(shown.at(-1) ?? null);
  const lastV = $derived(last ? (last[kind.value] as number) : null);

  // Step-after: usage changes only when a run reports it.
  const path = $derived.by(() => {
    if (!shown.length) return '';
    let d = `M ${x(shown[0].t)} ${y(shown[0][kind.value]!)}`;
    for (let i = 1; i < shown.length; i++) d += ` H ${x(shown[i].t)} V ${y(shown[i][kind.value]!)}`;
    return d + ` H ${x(t1)}`;
  });
  const area = $derived(path ? `${path} V ${y(0)} H ${x(shown[0].t)} Z` : '');

  const xTicks = $derived.by(() => {
    const span = t1 - t0;
    const fit = Math.max(2, Math.floor((width - m.left - m.right) / 64));
    const H = 3600_000;
    const step = [H, 2 * H, 3 * H, 6 * H, 12 * H, 24 * H, 48 * H].find((s) => span / s <= fit) ?? 48 * H;
    const out: number[] = [];
    const start = new Date(t0);
    start.setMinutes(0, 0, 0);
    if (step >= 24 * H) start.setHours(0);
    else start.setHours(Math.floor(start.getHours() / (step / H)) * (step / H));
    for (let t = start.getTime() + step; t < t1; t += step) out.push(t);
    return out;
  });
  const tickLabel = (t: number) => {
    const d = new Date(t);
    if (t1 - t0 > 2 * 86400_000) return d.toLocaleDateString([], { weekday: 'short' });
    return d.getHours() === 0 ? d.toLocaleDateString([], { weekday: 'short' }) : d.toLocaleTimeString([], { hour: 'numeric' });
  };

  let hover = $state<number | null>(null);
  function onMove(e: PointerEvent) {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect();
    const px = e.clientX - box.left;
    hover = px < m.left || px > width - m.right ? null : t0 + ((px - m.left) / Math.max(1, width - m.right - m.left)) * (t1 - t0);
  }
  const valueAt = (t: number) => [...shown].reverse().find((p) => p.t <= t)?.[kind.value] ?? null;
  const hoverV = $derived(hover === null ? null : valueAt(hover));

  // The first reveal per session draws the line; later visits and data updates just show it.
  let drawing = $state(!drawn.usage);
  $effect(() => {
    if (width > 0 && shown.length && !drawn.usage) {
      drawn.usage = true;
      const id = setTimeout(() => (drawing = false), 1000);
      return () => clearTimeout(id);
    }
  });

  const gid = `ua-${Math.random().toString(36).slice(2, 7)}`;
  const limitLabelAbove = $derived(y(limit) - 5 > m.top + 8);
  // End label sits above the dot unless that collides with the limit line.
  const endLabelBelow = $derived(lastV !== null && Math.abs(y(lastV) - 8 - y(limit)) < 10);
</script>

<ChartShell
  title={provider === 'codex' ? 'Codex usage over time' : provider === 'antigravity' ? 'Antigravity usage over time' : 'Claude usage over time'}
  kpi={{ value: avg, format: (n) => pct(n), label: 'avg per task', hint: 'of a 5-hour window, last 30 tasks' }}
  tableOn={chartTable.get('usage')}
  ontable={(v) => chartTable.set('usage', v)}
  {height}
  bind:width
>
  {#snippet controls()}
    <Segmented label="Usage period" size="sm" options={[['window', provider === 'codex' ? 'Window' : '5-hour'], ['week', 'Week']] as const} bind:value={kind.value} />
  {/snippet}

  {#if !shown.length}
    <EmptyState compact icon="chart" title="No usage yet" />
  {:else if chartTable.get('usage')}
    <div class="tbl" style="max-height: {height}px">
      <table class="table tabular">
        <thead><tr><th>Time</th><th class="num">Used</th></tr></thead>
        <tbody>
          {#each [...shown].reverse().slice(0, 100) as p (p.t)}
            <tr><td>{dateTime(p.t)}</td><td class="num">{pct(p[kind.value])}</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    {#key kind.value}
      <svg class="plot" {width} {height} role="img" aria-label="Usage of the {kind.value === 'window' ? '5-hour window' : 'week'} over time: now {pct(lastV)}, {limitName} {pct(limit)}" onpointermove={onMove} onpointerleave={() => (hover = null)}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style="stop-color: var(--usage); stop-opacity: 0.26" />
            <stop offset="100%" style="stop-color: var(--usage); stop-opacity: 0" />
          </linearGradient>
        </defs>
        {#each [0, 50, 100] as v (v)}
          <line x1={m.left} x2={Math.max(m.left, width - m.right)} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
          <text x={m.left - 8} y={y(v)} text-anchor="end" dominant-baseline="middle" class="tabular ax">{v}%</text>
        {/each}
        {#each xTicks as t (t)}
          <text x={x(t)} y={height - 6} text-anchor="middle" class="ax">{tickLabel(t)}</text>
        {/each}
        <g class="fade">
          <path d={area} fill="url(#{gid})" class:a-area={drawing} />
          <path d={path} fill="none" stroke="var(--usage)" stroke-width="2.25" stroke-linejoin="round" pathLength="1" class:a-line={drawing} style={drawing ? 'stroke-dasharray: 1' : ''} />
        </g>
        <line x1={m.left} x2={Math.max(m.left, width - m.right)} y1={y(limit)} y2={y(limit)} stroke="var(--limit)" stroke-dasharray="4 4" stroke-width="1.25" />
        <text x={m.left + 6} y={limitLabelAbove ? y(limit) - 5 : y(limit) + 13} class="lim tabular">{limitName} {pct(limit)}</text>
        {#if last && lastV !== null}
          <g class="enddot" style="transform: translate({x(t1)}px, {y(lastV)}px)">
            <circle r="4.5" fill="var(--usage)" stroke="var(--surface-1)" stroke-width="2" />
          </g>
          <text x={Math.max(m.left, x(t1) - 9)} y={y(lastV) + (endLabelBelow ? 17 : -9)} text-anchor="end" class="endv tabular">{pct(lastV)}</text>
        {/if}
        {#if hover !== null}
          <line x1={x(hover)} x2={x(hover)} y1={m.top} y2={height - m.bottom} stroke="var(--ink-3)" stroke-width="1" />
          {#if hoverV !== null}<circle cx={x(hover)} cy={y(hoverV)} r="4" fill="var(--usage)" stroke="var(--surface-1)" stroke-width="2" />{/if}
        {/if}
      </svg>
    {/key}
    {#if hover !== null && hoverV !== null}
      <ChartTip x={x(hover)} y={Math.max(0, y(hoverV) - 54)} {width}>
        <div class="tt">{dateTime(hover)}</div>
        <div class="tv tabular">{pct(hoverV)}</div>
      </ChartTip>
    {/if}
  {/if}
</ChartShell>

<style>
  .plot {
    display: block;
    overflow: hidden;
    touch-action: pan-y;
    animation: fade-in 150ms var(--ease-out);
  }
  .ax {
    font-size: calc(10.5px * var(--fs, 1));
    fill: var(--ink-3);
  }
  .lim {
    font-size: calc(10.5px * var(--fs, 1));
    font-weight: 550;
    fill: var(--ink-2);
    paint-order: stroke;
    stroke: var(--surface-1);
    stroke-width: 3px;
  }
  .endv {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    fill: var(--ink-1);
    paint-order: stroke;
    stroke: var(--surface-1);
    stroke-width: 3px;
  }
  .enddot {
    transition: transform 300ms var(--ease-out);
  }
  .a-line {
    animation: draw 900ms var(--ease-out) backwards;
  }
  .a-area {
    animation: fade-in 600ms 300ms var(--ease-out) backwards;
  }
  .tt {
    color: var(--ink-3);
  }
  .tv {
    font-weight: 650;
  }
  .tbl {
    overflow: auto;
  }
</style>
