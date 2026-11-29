<script lang="ts">
  import { untrack } from 'svelte';
  import Dialog from '../ui/Dialog.svelte';
  import Popover from '../ui/Popover.svelte';
  import StatusPanel from './StatusPanel.svelte';
  import { simple, ui } from '../lib/store.svelte.ts';
  import { media } from '../lib/media.svelte.ts';

  // The status popover (≥768, opening up from the player bar's gauges) or the status sheet (phone).
  let { anchor }: { anchor: HTMLElement | undefined } = $props();
  const fits = $derived(media.phone || !anchor);
  // Decided when it opens, so scrolling Now in and out never swaps the surface under the person.
  let frozen = $state<boolean | null>(null);
  $effect.pre(() => {
    if (!ui.statusOpen) frozen = null;
    else if (frozen === null) frozen = untrack(() => fits);
  });
  const asDialog = $derived(ui.statusOpen && frozen !== null ? frozen : fits);
  const close = () => (ui.statusOpen = false);
</script>

{#if asDialog}
  <Dialog bind:open={ui.statusOpen} title={simple() ? 'Usage' : 'Autopilot and usage'} size="sm" sheet="auto">
    <StatusPanel onclose={close} />
  </Dialog>
{:else}
  <Popover bind:open={ui.statusOpen} {anchor} placement="top-end" width={368} label={simple() ? 'Usage' : 'Autopilot and usage'}>
    <StatusPanel onclose={close} />
  </Popover>
{/if}
