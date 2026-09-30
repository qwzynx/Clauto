<script lang="ts">
  import type { Snippet } from 'svelte';

  // Label-style heading between groups ("TODAY · 11"). `sticky` pins it under the top bar.
  let {
    title,
    count = undefined,
    sticky = false,
    level = 2,
    id = undefined,
    right = undefined,
  }: { title: string; count?: number | string; sticky?: boolean; level?: 2 | 3 | 4; id?: string; right?: Snippet } = $props();
</script>

<div class="sh" class:sticky>
  <svelte:element this={`h${level}`} {id} class="t-label">{title}{#if count !== undefined}<span class="count">&nbsp;· {count}</span>{/if}</svelte:element>
  {#if right}<div class="sh-right">{@render right()}</div>{/if}
</div>

<style>
  .sh {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 24px 0 8px;
    min-height: 24px;
  }
  .sh:first-child {
    margin-top: 0;
  }
  .count {
    font-variant-numeric: tabular-nums;
  }
  .sticky {
    position: sticky;
    top: var(--topbar-h, 0px);
    z-index: 5;
    margin-inline: -4px;
    padding: 6px 4px;
    background: color-mix(in srgb, var(--bg) 90%, transparent);
    backdrop-filter: blur(8px);
  }
  .sh-right {
    display: flex;
    align-items: center;
    gap: 6px;
  }
</style>
