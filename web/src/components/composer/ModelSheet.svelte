<script lang="ts">
  import type { ManualOverride } from '../../../../shared/types.ts';
  import Dialog from '../../ui/Dialog.svelte';
  import UsageDial from '../UsageDial.svelte';
  import ManualModel from './ManualModel.svelte';

  // Phone: the full dial plus manual model and effort, in a bottom sheet.
  let {
    open = $bindable(false),
    dial = $bindable(0.5),
    manual = $bindable(),
    caption,
    sub,
    autoModel,
    models,
  }: { open: boolean; dial: number; manual: ManualOverride; caption: string; sub: string; autoModel: string; models: string[] } = $props();
</script>

<Dialog bind:open title="Model & effort" description="Drag the dial, or pick a model and effort yourself." size="sm" sheet="always">
  <div class="ms">
    <UsageDial bind:value={dial} {caption} {sub} size={230} />
    <div class="ms-manual"><ManualModel bind:manual {autoModel} {models} id="sheet" /></div>
  </div>
  {#snippet footer()}
    <button type="button" class="btn btn-primary btn-block" onclick={() => (open = false)}>Done</button>
  {/snippet}
</Dialog>

<style>
  .ms {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    min-width: 0;
  }
  .ms-manual {
    width: 100%;
    padding-top: 16px;
    border-top: 1px solid var(--line-subtle);
  }
</style>
