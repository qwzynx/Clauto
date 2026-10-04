<script lang="ts">
  import NumberTicker from './NumberTicker.svelte';

  // KPI: label, value, hint. A numeric value with `format` ticks when it changes.
  let {
    label,
    value,
    hint = undefined,
    format = undefined,
  }: { label: string; value: string | number | null; hint?: string; format?: (n: number) => string } = $props();
</script>

<div class="stat">
  <div class="stat-label">{label}</div>
  <div class="t-stat stat-value">
    {#if typeof value === 'number' && format}<NumberTicker {value} {format} />{:else}{value ?? '–'}{/if}
  </div>
  {#if hint}<div class="stat-hint">{hint}</div>{/if}
</div>

<style>
  .stat {
    min-width: 0;
  }
  .stat-label {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    font-weight: 500;
    color: var(--ink-3);
  }
  .stat-value {
    margin-top: 4px;
  }
  .stat-hint {
    margin-top: 2px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
</style>
