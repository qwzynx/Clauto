<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import NumberTicker from '../ui/NumberTicker.svelte';
  import { tooltip } from '../lib/tooltip.ts';

  // One header pattern for every chart: title + controls + table toggle, a KPI line, then the plot.
  // The plot is only rendered once the body has a measured width > 0 (no negative sizes).
  let {
    title,
    kpi,
    controls = undefined,
    tableOn = false,
    ontable,
    height = 184,
    width = $bindable(0),
    children,
  }: {
    title: string;
    kpi: { value: number | string | null; format?: (n: number) => string; label: string; hint?: string };
    controls?: Snippet;
    tableOn?: boolean;
    ontable: (on: boolean) => void;
    height?: number;
    width?: number;
    children: Snippet;
  } = $props();
</script>

<section class="cs" aria-label={title}>
  <header class="cs-h">
    <h3 class="t-section cs-t">{title}</h3>
    <div class="cs-c">
      {#if controls}{@render controls()}{/if}
      <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-pressed={tableOn} aria-label="Table view" use:tooltip={'Table view'} onclick={() => ontable(!tableOn)}>
        <Icon name="table" size={16} />
      </button>
    </div>
  </header>
  <div class="kpi">
    <span class="kv t-stat">
      {#if typeof kpi.value === 'number' && kpi.format}<NumberTicker value={kpi.value} format={kpi.format} />{:else}{kpi.value ?? '–'}{/if}
    </span>
    <span class="kl">{kpi.label}</span>
  </div>
  {#if kpi.hint}<p class="kh">{kpi.hint}</p>{/if}
  <div class="cs-b" style="height: {height}px" bind:clientWidth={width}>
    {#if width > 0}{@render children()}{/if}
  </div>
</section>

<style>
  .cs {
    min-width: 0;
  }
  .cs-h {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 4px 8px;
    min-height: 32px;
    min-width: 0;
  }
  .cs-t {
    min-width: 0;
  }
  .cs-c {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-right: -6px;
  }
  .kpi {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 8px;
    margin-top: 6px;
    min-width: 0;
  }
  .kl {
    font-size: 13px;
    color: var(--ink-2);
  }
  .kh {
    margin-top: 1px;
    font-size: 12px;
    line-height: 16px;
    color: var(--ink-3);
  }
  .cs-b {
    position: relative;
    min-width: 0;
    margin-top: 10px;
  }
</style>
