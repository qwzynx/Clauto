<script lang="ts">
  import { keyLabels } from '../lib/shortcuts.svelte.ts';

  // Key caps. keys: ['mod', 'k'] → ⌘ K on Mac, Ctrl K elsewhere. Hidden on touch devices.
  let { keys }: { keys: string[] } = $props();
  const caps = $derived(keyLabels(keys.join('+')));
</script>

<span class="kbds" aria-hidden="true">{#each caps as k, i (i)}<kbd class="kbd">{k}</kbd>{/each}</span>

<style>
  .kbds {
    display: inline-flex;
    gap: 2px;
  }
  @media (pointer: coarse) {
    .kbds {
      display: none;
    }
  }
</style>
