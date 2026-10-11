<script lang="ts">
  import type { Effort, ModelOption, Rung } from '../../../../shared/types.ts';
  import Field from '../../ui/Field.svelte';
  import Segmented from '../Segmented.svelte';
  import ModelSelect from './ModelSelect.svelte';

  // One model and effort, e.g. what a provider fills a project's Icebox with: the model from the provider's list, then the effort.
  let {
    rung = $bindable(),
    id,
    options,
    efforts,
    label,
    disabled = false,
  }: { rung: Rung; id: string; options: ModelOption[]; efforts: readonly Effort[]; label: string; disabled?: boolean } = $props();

  const about = $derived(options.find((o) => o.id === rung.model)?.description);
</script>

<div class="rp">
  <Field label="Model" for="{id}-model" hint={about}>
    <ModelSelect bind:value={rung.model} {options} {disabled} id="{id}-model" label="Model for {label}" />
  </Field>
  <div class="field-like">
    <span class="fl">Effort</span>
    <div class="seg-wrap"><Segmented options={efforts.map((e) => [e, e] as const)} bind:value={rung.effort} {disabled} label="Effort for {label}" size="sm" /></div>
  </div>
</div>

<style>
  .rp {
    display: grid;
    gap: 16px;
  }
  .rp :global(.select-trigger),
  .rp :global(.input-mono) {
    max-width: 360px;
  }
  .field-like {
    display: grid;
    gap: 6px;
    min-width: 0;
  }
  .fl {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .seg-wrap {
    max-width: 100%;
    min-width: 0;
  }
</style>
