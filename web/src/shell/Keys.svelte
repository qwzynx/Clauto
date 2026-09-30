<script lang="ts">
  import { keyLabels } from '../lib/shortcuts.svelte.ts';

  // A shortcut drawn as key caps: 'mod+k' → ⌘ K, 'g d' → G then D. Hidden on touch devices.
  let { keys }: { keys: string } = $props();
  const caps = $derived(keyLabels(keys));
</script>

<span class="keys" aria-hidden="true">{#each caps as k, i (i)}{#if k === 'then'}<span class="then">then</span>{:else}<kbd class="kbd">{k}</kbd>{/if}{/each}</span>

<style>
  .keys {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
  }
  .then {
    font-size: 11px;
    color: var(--ink-3);
  }
  @media (pointer: coarse) {
    .keys {
      display: none;
    }
  }
</style>
