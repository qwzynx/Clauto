<script lang="ts">
  import { isSingleKey, keyLabels } from '../lib/shortcuts.svelte.ts';
  import { a11y } from '../lib/a11y.svelte.ts';

  // A shortcut drawn as key caps: 'mod+k' → ⌘ K, 'g d' → G then D. Hidden on touch devices, and, for a
  // single-character shortcut, while those are switched off in Settings › Accessibility (nothing to press).
  // `always` keeps them drawn (the shortcuts dialog shows them as off).
  let { keys, always = false }: { keys: string; always?: boolean } = $props();
  const caps = $derived(keyLabels(keys));
  const hidden = $derived(!always && !a11y.singleKeys && isSingleKey(keys));
</script>

{#if !hidden}
  <span class="keys" aria-hidden="true">{#each caps as k, i (i)}{#if k === 'then'}<span class="then">then</span>{:else}<kbd class="kbd">{k}</kbd>{/if}{/each}</span>
{/if}

<style>
  .keys {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
  }
  .then {
    font-size: calc(11px * var(--fs, 1));
    color: var(--ink-3);
  }
  @media (pointer: coarse) {
    .keys {
      display: none;
    }
  }
</style>
