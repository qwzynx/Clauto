<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { pct } from '../lib/format.ts';
  import NumberTicker from './NumberTicker.svelte';

  // A 270° instrument arc, with its opening at the bottom and a separate budget marker.
  // Blue arc = used; orange dot = the limit; hatched ghost = an estimate on top of the value.
  let {
    value,
    limit = null,
    limitLabel = '',
    estimate = null,
    size = 'md',
    label,
    sub = undefined,
    center = undefined,
  }: {
    value: number | null;
    limit?: number | null;
    /** e.g. "autopilot budget" → aria "…; autopilot budget 60%" */
    limitLabel?: string;
    estimate?: { lo: number; hi: number } | null;
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
    /** What is measured, e.g. "5-hour window". */
    label: string;
    /** Caption under the number; default "of 60%" / "over 60%" from the limit. */
    sub?: string;
    center?: Snippet;
  } = $props();

  const dims = { xs: [20, 2.5], sm: [56, 4], md: [92, 6], lg: [112, 7], xl: [164, 9] } as const;
  const px = $derived(dims[size][0]);
  const sw = $derived(dims[size][1]);
  const dotR = $derived(size === 'xs' ? 2 : sw / 2 + 1);
  const ring = $derived(size === 'xs' ? 1 : 2);
  const c = $derived(px / 2);
  const r = $derived(c - Math.max(sw / 2, dotR + ring / 2) - 0.5);
  const k = Math.SQRT1_2;
  const d = $derived(`M ${c - r * k} ${c + r * k} A ${r} ${r} 0 1 1 ${c + r * k} ${c + r * k}`);
  const ticks = $derived(Array.from({ length: 25 }, (_, i) => {
    const a = (135 + i * 270 / 24) * Math.PI / 180;
    const outer = r - sw - 1;
    const inner = outer - (i % 4 === 0 ? 4 : 2) * (px > 140 ? 1.4 : 1);
    return { x1: c + outer * Math.cos(a), y1: c + outer * Math.sin(a), x2: c + inner * Math.cos(a), y2: c + inner * Math.sin(a), major: i % 4 === 0 };
  }));

  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const v = $derived(value === null || !Number.isFinite(value) ? null : clamp(value));
  const over = $derived(v !== null && limit !== null && limit !== undefined && (value ?? 0) > limit);
  const ghost = $derived(v !== null && estimate ? { to: clamp(v + Math.max(0, estimate.hi)) } : null);

  // First paint sweeps up from 0; afterwards the CSS transition glides between values.
  let shown = $state(false);
  onMount(() => {
    const id = requestAnimationFrame(() => (shown = true));
    return () => cancelAnimationFrame(id);
  });
  const offset = $derived(100 - (shown && v !== null ? v : 0));
  // The limit dot rides the same path: rotate a dot at the start terminal by the limit's share of 270°.
  // A limit of 100% is the whole account (simple mode has no autopilot budget): no dot, and the caption just says "used".
  const limitDeg = $derived(limit === null || limit === undefined || limit >= 100 ? null : 2.7 * clamp(limit));

  const subText = $derived(sub ?? (limit !== null && limit !== undefined && v !== null ? (limit >= 100 ? 'used' : `${over ? 'over' : 'of'} ${pct(limit)}`) : ''));
  const valueText = $derived(
    v === null
      ? `${label}: no data yet`
      : `${pct(value)} of the ${label} used${limit !== null && limit !== undefined ? `; ${limitLabel || 'limit'} ${pct(limit)}` : ''}${estimate ? `; this prompt adds about ${pct(estimate.lo)}–${pct(estimate.hi)}` : ''}`,
  );
</script>

<div
  class="gauge gauge-{size}"
  style="width: var(--gauge-size, {px}px); aspect-ratio: 1"
  role="meter"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={v ?? undefined}
  aria-valuetext={valueText}
>
  <svg width={px} height={px} viewBox="0 0 {px} {px}" fill="none" aria-hidden="true">
    {#if size === 'md' || size === 'lg' || size === 'xl'}
      <circle cx={c} cy={c} r={r - sw - 9} class="gauge-face" />
      {#each ticks as t}<line x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} class="gauge-tick" class:major={t.major} />{/each}
    {/if}
    <path {d} class="gauge-track" stroke-width={sw} stroke-linecap="round" />
    {#if ghost && ghost.to > (v ?? 0)}
      <path
        {d}
        class="gauge-ghost"
        stroke-width={sw}
        pathLength="100"
        style="stroke-dasharray: 0 {v} {ghost.to - (v ?? 0)} 200"
      />
    {/if}
    <path
      {d}
      class="gauge-arc"
      class:empty={v === null || v <= 0}
      stroke-width={sw}
      stroke-linecap="round"
      pathLength="100"
      style="stroke-dashoffset: {offset}"
    />
    {#if limitDeg !== null}
      <g class="gauge-dot-rot" style="transform: rotate({limitDeg}deg); transform-origin: {c}px {c}px">
        <circle class="gauge-dot" cx={c - r * k} cy={c + r * k} r={dotR} stroke-width={ring} />
      </g>
    {/if}
  </svg>
  {#if size !== 'xs'}
    <div class="gauge-center">
      {#if center}
        {@render center()}
      {:else}
        <span class={size === 'xl' ? 'gauge-num-xl' : size === 'lg' ? 't-num-lg' : size === 'md' ? 't-num-md' : 'gauge-num-sm'}>
          {#if v === null}–{:else}<NumberTicker value={value} />{/if}
        </span>
        {#if subText && size !== 'sm'}<span class="gauge-sub" class:over>{subText}</span>{/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .gauge {
    position: relative;
    display: inline-grid;
    flex-shrink: 0;
  }
  svg {
    grid-area: 1 / 1;
    width: 100%;
    height: auto;
    overflow: visible;
  }
  .gauge-track {
    stroke: var(--usage-track);
  }
  .gauge-face { fill: var(--surface-1); stroke: var(--line-subtle); stroke-width: .6; }
  .gauge-tick { stroke: var(--line-strong); stroke-width: .8; }
  .gauge-tick.major { stroke: var(--ink-4); }
  .gauge-arc {
    stroke: url(#clauto-usage-grad) var(--usage);
    stroke-dasharray: 100 100;
    transition:
      stroke-dashoffset var(--dur-data) var(--ease-out),
      opacity var(--dur-3);
  }
  .gauge-arc.empty {
    opacity: 0;
  }
  .gauge-ghost {
    stroke: url(#clauto-hatch) var(--usage-hi);
    opacity: 0.9;
    animation: fade-in 200ms var(--ease-out);
  }
  .gauge-dot-rot {
    transition: transform var(--dur-data) var(--ease-in-out);
  }
  .gauge-dot {
    fill: var(--limit);
    stroke: var(--surface-1);
  }
  .gauge-center {
    grid-area: 1 / 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-width: 0;
    padding-bottom: 1px;
    text-align: center;
    pointer-events: none;
  }
  .gauge-num-sm {
    /* inside the ring: follows the text size up to 125% */
    font-size: calc(14px * min(var(--fs, 1), 1.25));
    line-height: calc(18px * min(var(--fs, 1), 1.25));
    font-weight: 650;
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
  }
  .gauge-num-xl {
    font-size: calc(32px * min(var(--fs, 1), 1.25));
    line-height: calc(36px * min(var(--fs, 1), 1.25));
    font-weight: 650;
    letter-spacing: -0.03em;
    font-variant-numeric: tabular-nums;
  }
  .gauge-xl .gauge-sub {
    font-size: calc(11.5px * min(var(--fs, 1), 1.25));
    line-height: calc(16px * min(var(--fs, 1), 1.25));
  }
  .gauge-sub {
    margin-top: 0;
    font-size: calc(9px * min(var(--fs, 1), 1.25));
    line-height: calc(13px * min(var(--fs, 1), 1.25));
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .gauge-sub.over {
    color: var(--critical-ink);
  }
  .gauge-sm .gauge-center {
    padding-right: 0;
  }
  @media (forced-colors: active) {
    .gauge-arc {
      stroke: Highlight;
    }
    .gauge-dot {
      fill: CanvasText;
    }
    .gauge-track {
      stroke: GrayText;
    }
  }
</style>
