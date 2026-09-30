<script lang="ts">
  import { onMount } from 'svelte';
  import { ensureTooltipHost } from '../lib/tooltip.ts';

  // Mount once in the shell. It creates the shared tooltip bubble used by `use:tooltip`
  // (the action also creates it on demand, so this only makes the first show cheaper).
  onMount(() => {
    ensureTooltipHost();
  });
</script>
