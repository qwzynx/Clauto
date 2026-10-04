<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { pct } from '../lib/format.ts';
  import NumberTicker from './NumberTicker.svelte';

  // The signature C gauge (B §6): a 270° arc with the gap at 3 o'clock, like the icon.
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
    size?: 'xs' | 'sm' | 'md' | 'lg';
    /** What is measured, e.g. "5-hour window". */
    label: string;
    /** Caption under the number; default "of 60%" / "over 60%" from the limit. */
    sub?: string;
    center?: Snippet;
  } = $props();

  const dims = { xs: [18, 2.5], sm: [56, 6], md: [84, 8], lg: [112, 10] } as const;
  const px = $derived(dims[size][0]);
  const sw = $derived(dims[size][1]);
  const dotR = $derived(size === 'xs' ? 2 : sw / 2 + 1);
  const ring = $derived(size === 'xs' ? 1 : 2);
  const c = $derived(px / 2);
  const r = $derived(c - Math.max(sw / 2, dotR + ring / 2) - 0.5);
  const k = Math.SQRT1_2;
  // Upper-right terminal → counter-clockwise (the way you write a C) → lower-right terminal.
  const d = $derived(`M ${c + r * k} ${c - r * k} A ${r} ${r} 0 1 0 ${c + r * k} ${c + r * k}`);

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
  const limitDeg = $derived(limit === null || limit === undefined ? null : -2.7 * clamp(limit));

  const subText = $derived(sub ?? (limit !== null && limit !== undefined && v !== null ? `${over ? 'over' : 'of'} ${pct(limit)}` : ''));
  const valueText = $derived(
    v === null
      ? `${label}: no data yet`
      : `${pct(value)} of the ${label} used${limit !== null && limit !== undefined ? `; ${limitLabel || 'limit'} ${pct(limit)}` : ''}${estimate ? `; this prompt adds about ${pct(estimate.lo)}–${pct(estimate.hi)}` : ''}`,
  );
</script>

<div
  class="gauge gauge-{size}"
  style="width: {px}px; height: {px}px"
  role="meter"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={v ?? undefined}
  aria-valuetext={valueText}
>
  <svg width={px} height={px} viewBox="0 0 {px} {px}" fill="none" aria-hidden="true">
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
        <circle class="gauge-dot" cx={c + r * k} cy={c - r * k} r={dotR} stroke-width={ring} />
      </g>
    {/if}
  </svg>
  {#if size !== 'xs'}
    <div class="gauge-center">
      {#if center}
        {@render center()}
      {:else}
        <span class={size === 'lg' ? 't-num-lg' : size === 'md' ? 't-num-md' : 'gauge-num-sm'}>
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
    overflow: visible;
  }
  .gauge-track {
    stroke: var(--usage-track);
  }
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
    padding-right: 2px;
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
  .gauge-sub {
    margin-top: 2px;
    font-size: calc(11px * min(var(--fs, 1), 1.25));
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
