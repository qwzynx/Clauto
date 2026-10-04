<script lang="ts">
  import type { Snippet } from 'svelte';

  // Chart tooltip, positioned by transform (never left/top). Flips to stay inside `width`.
  let { x, y, width, children }: { x: number; y: number; width: number; children: Snippet } = $props();
  let tw = $state(0);
  const left = $derived(Math.max(0, Math.min(width - tw, x + 12 + tw > width ? x - 12 - tw : x + 12)));
</script>

<div class="tip" style="transform: translate({Math.round(left)}px, {Math.round(Math.max(0, y))}px)" bind:offsetWidth={tw} role="presentation">
  {@render children()}
</div>

<style>
  .tip {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 5;
    min-width: 110px;
    max-width: 220px;
    padding: 6px 10px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface-raised);
    box-shadow: var(--e2);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-1);
    pointer-events: none;
  }
</style>
