<script lang="ts">
  import { pct } from '../lib/format.ts';

  let {
    value,
    marker = null,
    color,
    size = 112,
    label,
    sub = '',
    markerLabel = '',
  }: { value: number | null; marker?: number | null; color: string; size?: number; label: string; sub?: string; markerLabel?: string } = $props();

  const stroke = 9;
  const r = $derived((size - stroke) / 2 - 2);
  const c = $derived(2 * Math.PI * r);
  const v = $derived(Math.max(0, Math.min(100, value ?? 0)));
  const over = $derived(marker !== null && value !== null && value >= marker);
  const mAngle = $derived(((marker ?? 0) / 100) * 2 * Math.PI - Math.PI / 2);
</script>

<figure class="flex flex-col items-center gap-2" aria-label="{label}: {pct(value)} used{marker !== null ? `, limit ${marker}%` : ''}">
  <svg width={size} height={size} viewBox="0 0 {size} {size}" class="overflow-visible">
    <circle cx={size / 2} cy={size / 2} {r} fill="none" stroke="var(--surface-3)" stroke-width={stroke} />
    {#if value !== null}
      <circle
        cx={size / 2}
        cy={size / 2}
        {r}
        fill="none"
        stroke={color}
        stroke-width={stroke}
        stroke-linecap="round"
        stroke-dasharray="{(v / 100) * c} {c}"
        transform="rotate(-90 {size / 2} {size / 2})"
        style="transition: stroke-dasharray 0.6s cubic-bezier(.2,.8,.2,1)"
      />
    {/if}
    {#if marker !== null}
      <!-- budget / cap marker -->
      <line
        x1={size / 2 + (r - stroke) * Math.cos(mAngle)}
        y1={size / 2 + (r - stroke) * Math.sin(mAngle)}
        x2={size / 2 + (r + stroke) * Math.cos(mAngle)}
        y2={size / 2 + (r + stroke) * Math.sin(mAngle)}
        stroke="var(--ink)"
        stroke-width="2"
        stroke-linecap="round"
      >
        <title>{markerLabel || `limit ${marker}%`}</title>
      </line>
    {/if}
    <text x="50%" y="48%" text-anchor="middle" dominant-baseline="middle" class="tabular" style="font-size: {size * 0.2}px; font-weight: 650; fill: var(--ink)">
      {value === null ? '–' : pct(value)}
    </text>
    <text x="50%" y="66%" text-anchor="middle" style="font-size: 10.5px; fill: {over ? 'var(--critical)' : 'var(--ink-3)'}; font-weight: 500">
      {marker !== null ? `${over ? 'over ' : 'of '}${marker}%` : ''}
    </text>
  </svg>
  <figcaption class="text-center">
    <div class="text-[13px] font-medium text-ink-2">{label}</div>
    {#if sub}<div class="tabular text-xs text-ink-3">{sub}</div>{/if}
  </figcaption>
</figure>
