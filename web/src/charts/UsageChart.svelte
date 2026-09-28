<script lang="ts">
  import type { Settings, Stats } from '../../../shared/types.ts';
  import { linear } from './scale.ts';
  import { pct, dateTime } from '../lib/format.ts';
  import Icon from '../components/Icon.svelte';

  let { points, settings }: { points: Stats['usageSeries']; settings: Settings } = $props();

  let kind = $state<'window' | 'week'>('window');
  let width = $state(300);
  let table = $state(false);
  const height = 220;
  const m = { top: 12, right: 72, bottom: 26, left: 42 };

  const shown = $derived(points.filter((p) => p[kind] !== null));
  const t1 = $derived(Date.now());
  const t0 = $derived(Math.min(t1 - 24 * 3600_000, ...shown.map((p) => p.t)));
  const x = $derived(linear(t0, t1, m.left, width - m.right));
  const y = $derived(linear(0, 100, height - m.bottom, m.top));
  const limit = $derived(kind === 'window' ? settings.windowBudgetPct : settings.weeklyCapPct);

  // Step-after paths: usage changes only when a run reports it.
  const path = $derived.by(() => {
    const pts = shown;
    if (!pts.length) return '';
    let d = `M ${x(pts[0].t)} ${y(pts[0][kind]!)}`;
    for (let i = 1; i < pts.length; i++) d += ` H ${x(pts[i].t)} V ${y(pts[i][kind]!)}`;
    return d + ` H ${x(t1)}`;
  });
  const last = $derived(shown.at(-1));

  // As many ticks as fit (~64px apart), on round hours or days.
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
    if (px < m.left || px > width - m.right) return (hover = null);
    hover = t0 + ((px - m.left) / (width - m.right - m.left)) * (t1 - t0);
  }
  const valueAt = (t: number) => [...shown].reverse().find((p) => p.t <= t)?.[kind] ?? null;
</script>

<section class="card p-4 sm:p-5">
  <header class="flex flex-wrap items-center gap-2">
    <h3 class="mr-auto text-[15px] font-semibold">Usage over time</h3>
    <div class="inline-flex rounded-full border border-line bg-surface-2 p-0.5 text-xs">
      {#each [['window', '5-hour window'], ['week', 'Week']] as [k, l]}
        <button class="h-7 rounded-full px-3 font-medium {kind === k ? 'bg-surface text-ink shadow-sm' : 'text-ink-3'}" onclick={() => (kind = k as 'window' | 'week')}>{l}</button>
      {/each}
    </div>
    <button class="btn btn-ghost h-8 px-2" onclick={() => (table = !table)} aria-pressed={table} title="Table view"><Icon name="table" size={16} /></button>
  </header>

  {#if !shown.length}
    <p class="flex h-[220px] items-center justify-center text-sm text-ink-3">No usage recorded yet. It appears after the first run.</p>
  {:else if table}
    <div class="mt-3 max-h-[220px] overflow-auto text-sm">
      <table class="tabular w-full">
        <thead class="text-left text-xs text-ink-3"><tr><th class="py-1 font-medium">Time</th><th class="font-medium">Used</th></tr></thead>
        <tbody>
          {#each [...shown].reverse().slice(0, 100) as p}
            <tr class="border-t border-line"><td class="py-1 text-ink-2">{dateTime(p.t)}</td><td>{pct(p[kind])}</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <div class="relative mt-2 w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
      <svg class="block" {width} {height} role="img" aria-label="Usage of the {kind === 'window' ? '5-hour window' : 'week'} over time" onpointermove={onMove} onpointerleave={() => (hover = null)}>
        {#each [0, 25, 50, 75, 100] as v}
          <line x1={m.left} x2={width - m.right} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
          <text x={m.left - 8} y={y(v)} text-anchor="end" dominant-baseline="middle" class="tabular" style="font-size: 10.5px; fill: var(--ink-3)">{v}%</text>
        {/each}
        {#each xTicks as t}
          <text x={x(t)} y={height - 8} text-anchor="middle" style="font-size: 10.5px; fill: var(--ink-3)">{tickLabel(t)}</text>
        {/each}
        <!-- limit line -->
        <line x1={m.left} x2={width - m.right} y1={y(limit)} y2={y(limit)} stroke="var(--ink-2)" stroke-dasharray="4 4" stroke-width="1" />
        <text x={width - m.right + 6} y={y(limit)} dominant-baseline="middle" style="font-size: 10.5px; fill: var(--ink-2)">{kind === 'window' ? 'budget' : 'cap'} {limit}%</text>
        <path d={path} fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" />
        {#if last}
          <text x={width - m.right + 6} y={y(last[kind]!) + (Math.abs(y(last[kind]!) - y(limit)) < 12 ? 12 : 0)} dominant-baseline="middle" style="font-size: 11px; font-weight: 600; fill: var(--ink)">{pct(last[kind])}</text>
        {/if}
        {#if hover !== null}
          <line x1={x(hover)} x2={x(hover)} y1={m.top} y2={height - m.bottom} stroke="var(--ink-3)" stroke-width="1" />
          {@const v = valueAt(hover)}
          {#if v !== null}<circle cx={x(hover)} cy={y(v)} r="4.5" fill="var(--series-1)" stroke="var(--surface)" stroke-width="2" />{/if}
        {/if}
      </svg>
      {#if hover !== null}
        <div class="card pointer-events-none absolute top-2 z-10 px-3 py-2 text-xs" style="left: {Math.min(x(hover) + 12, width - 170)}px">
          <div class="mb-1 text-ink-3">{dateTime(hover)}</div>
          <div class="tabular font-semibold">{pct(valueAt(hover))}</div>
        </div>
      {/if}
    </div>
  {/if}
</section>
