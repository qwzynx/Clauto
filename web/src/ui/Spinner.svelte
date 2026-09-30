<script lang="ts">
  // The icon's C in motion: shown wherever work is really happening. Reduced motion: a static C.
  let { size = 16, label = '', class: cls = '' }: { size?: 12 | 14 | 16 | 20 | 28 | number; label?: string; class?: string } = $props();
  const sw = $derived(size <= 14 ? 2 : size >= 28 ? 3 : 2);
  const r = $derived((size - sw) / 2);
  const c = $derived(size / 2);
  // 270° C with the gap at 3 o'clock: from the upper-right terminal counter-clockwise to the lower-right.
  const a = $derived({ x: c + r * Math.SQRT1_2, y: c - r * Math.SQRT1_2 });
  const b = $derived({ x: c + r * Math.SQRT1_2, y: c + r * Math.SQRT1_2 });
</script>

<span class="spinner {cls}" role={label ? 'status' : undefined} aria-label={label || undefined} aria-hidden={label ? undefined : 'true'} style="width: {size}px; height: {size}px">
  <svg width={size} height={size} viewBox="0 0 {size} {size}" fill="none">
    <path d="M {a.x} {a.y} A {r} {r} 0 1 0 {b.x} {b.y}" stroke="var(--usage)" stroke-width={sw} stroke-linecap="round" />
  </svg>
</span>

<style>
  .spinner {
    display: inline-flex;
    flex-shrink: 0;
  }
  .spinner svg {
    animation: spin var(--period-spin) linear infinite;
  }
  @media (forced-colors: active) {
    path {
      stroke: Highlight;
    }
  }
</style>
