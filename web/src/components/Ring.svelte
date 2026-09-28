<script lang="ts">
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import { pct } from '../lib/format.ts';

  let {
    value,
    marker = null,
    color,
    size = 132,
    label,
    sub = '',
    markerLabel = '',
  }: { value: number | null; marker?: number | null; color: string; size?: number; label: string; sub?: string; markerLabel?: string } = $props();

  const id = $props.id();
  const stroke = 11;
  const r = $derived((size - stroke) / 2 - 4);
  const c = $derived(2 * Math.PI * r);
  const over = $derived(marker !== null && value !== null && value >= marker);
  const mAngle = $derived(((marker ?? 0) / 100) * 2 * Math.PI - Math.PI / 2);

  // Sweeps up from zero on first paint, then eases between updates.
  const sweep = new Tween(0, { duration: 1100, easing: cubicOut });
  $effect(() => {
    sweep.target = Math.max(0, Math.min(100, value ?? 0));
  });
</script>

<figure class="flex flex-col items-center gap-2.5" aria-label="{label}: {pct(value)} used{marker !== null ? `, limit ${marker}%` : ''}">
  <svg width={size} height={size} viewBox="0 0 {size} {size}" class="overflow-visible">
    <defs>
      <linearGradient id="ring-{id}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" style="stop-color: color-mix(in srgb, {color} 55%, white)" />
        <stop offset="100%" style="stop-color: {color}" />
      </linearGradient>
    </defs>
    <!-- inner disc gives the ring some depth -->
    <circle cx={size / 2} cy={size / 2} r={r - stroke / 2 - 5} fill="var(--surface-2)" opacity="0.6" />
    <circle cx={size / 2} cy={size / 2} {r} fill="none" stroke="var(--surface-3)" stroke-width={stroke} />
    {#if value !== null}
      <circle
        cx={size / 2}
        cy={size / 2}
        {r}
        fill="none"
        stroke="url(#ring-{id})"
        stroke-width={stroke}
        stroke-linecap="round"
        stroke-dasharray="{(sweep.current / 100) * c} {c}"
        transform="rotate(-90 {size / 2} {size / 2})"
        style="filter: drop-shadow(0 0 6px color-mix(in srgb, {color} 45%, transparent))"
      />
    {/if}
    {#if marker !== null}
      <!-- budget / cap marker: a notch across the track -->
      <line
        x1={size / 2 + (r - stroke / 2 - 3) * Math.cos(mAngle)}
        y1={size / 2 + (r - stroke / 2 - 3) * Math.sin(mAngle)}
        x2={size / 2 + (r + stroke / 2 + 3) * Math.cos(mAngle)}
        y2={size / 2 + (r + stroke / 2 + 3) * Math.sin(mAngle)}
        stroke="var(--ink)"
        stroke-width="2.5"
        stroke-linecap="round"
      >
        <title>{markerLabel || `limit ${marker}%`}</title>
      </line>
    {/if}
    <text x="50%" y="47%" text-anchor="middle" dominant-baseline="middle" class="tabular" style="font-size: {size * 0.2}px; font-weight: 650; letter-spacing: -0.02em; fill: var(--ink)">
      {value === null ? '–' : pct(sweep.current)}
    </text>
    <text x="50%" y="65%" text-anchor="middle" style="font-size: 10.5px; fill: {over ? 'var(--critical)' : 'var(--ink-3)'}; font-weight: 550">
      {marker !== null ? `${over ? 'over ' : 'of '}${marker}%` : ''}
    </text>
  </svg>
  <figcaption class="text-center">
    <div class="text-[13px] font-semibold text-ink-2">{label}</div>
    {#if sub}<div class="tabular text-xs text-ink-3">{sub}</div>{/if}
  </figcaption>
</figure>
