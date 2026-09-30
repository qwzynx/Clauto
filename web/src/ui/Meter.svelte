<script lang="ts">
  import { pct } from '../lib/format.ts';

  // The linear gauge: blue fill = used, orange notch = limit, hatch = estimate.
  // With `estimate` or `actual`, the value is "used before" (drawn softer) and the new part follows it.
  let {
    value,
    limit = null,
    estimate = null,
    actual = null,
    size = 'md',
    label,
    valueText = undefined,
    class: cls = '',
  }: {
    value: number | null;
    limit?: number | null;
    estimate?: { lo: number; hi: number } | null;
    actual?: number | null;
    size?: 'xs' | 'sm' | 'md' | 'lg';
    label: string;
    valueText?: string;
    class?: string;
  } = $props();

  const h = $derived({ xs: 4, sm: 4, md: 6, lg: 8 }[size]);
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const v = $derived(value === null || !Number.isFinite(value) ? 0 : clamp(value));
  const extra = $derived(estimate !== null || actual !== null);
  const act = $derived(actual === null ? 0 : Math.min(100 - v, Math.max(0, actual)));
  const lo = $derived(estimate ? Math.min(100 - v, Math.max(0, estimate.lo)) : 0);
  const hi = $derived(estimate ? Math.min(100 - v, Math.max(lo, estimate.hi)) : 0);
  const text = $derived(
    valueText ??
      (value === null ? `${label}: unknown` : `${pct(value)} ${label}${limit !== null && limit !== undefined ? `, limit ${pct(limit)}` : ''}`),
  );
</script>

<div
  class="meter {cls}"
  style="--h: {h}px"
  role="meter"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={value === null ? undefined : v}
  aria-valuetext={text}
>
  <div class="meter-track">
    <div class="seg meter-fill" class:soft={extra} style="transform: scaleX({v / 100})"></div>
    {#if actual !== null}
      <div class="seg meter-fill" style="transform: translateX({v}%) scaleX({Math.max(act, 0.6) / 100})"></div>
    {:else if estimate}
      <div class="seg meter-fill est-lo" style="transform: translateX({v}%) scaleX({lo / 100})"></div>
      <div class="seg hatch-seg" style="transform: translateX({v + lo}%) scaleX({Math.max(hi - lo, 0.6) / 100})"></div>
    {/if}
  </div>
  {#if limit !== null && limit !== undefined}
    <span class="limit-clip"><span class="limit-rail" style="transform: translateX({clamp(limit)}%)"><span class="meter-limit"></span></span></span>
  {/if}
</div>

<style>
  .meter {
    position: relative;
    width: 100%;
    min-width: 24px;
    height: var(--h);
  }
  .meter-track {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-radius: 999px;
    background: var(--usage-track);
  }
  .seg {
    position: absolute;
    inset: 0;
    transform-origin: left center;
    transition: transform var(--dur-data) var(--ease-out);
  }
  .meter-fill {
    background: var(--usage);
  }
  .meter-fill.soft {
    opacity: 0.45;
  }
  .est-lo {
    opacity: 0.8;
  }
  .hatch-seg {
    background-image: var(--hatch);
    animation: fade-in 200ms var(--ease-out);
  }
  /* A full-width rail moved by transform (no layout per frame); the notch sits on its left edge. */
  /* The rail is as wide as the meter and slides right; the clip keeps it from widening the page. */
  .limit-clip {
    position: absolute;
    inset: -3px -2px;
    overflow: hidden;
    pointer-events: none;
  }
  .limit-rail {
    position: absolute;
    inset: 0 2px;
    transition: transform var(--dur-data) var(--ease-in-out);
  }
  .meter-limit {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -1px;
    width: 2px;
    border-radius: 1px;
    background: var(--limit);
    box-shadow: 0 0 0 1px var(--surface-1);
  }
  @media (forced-colors: active) {
    .meter-fill {
      background: Highlight;
    }
    .meter-limit {
      background: CanvasText;
    }
    .meter-track {
      border: 1px solid GrayText;
    }
  }
</style>
