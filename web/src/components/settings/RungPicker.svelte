<script lang="ts">
  import type { Effort, Rung } from '../../../../shared/types.ts';
  import Field from '../../ui/Field.svelte';
  import Segmented from '../Segmented.svelte';

  // One model and effort, e.g. what a provider fills a project's Icebox with: a model field with suggestions, then the effort.
  let {
    rung = $bindable(),
    id,
    models,
    efforts,
    label,
  }: { rung: Rung; id: string; models: string[]; efforts: readonly Effort[]; label: string } = $props();
</script>

<div class="rp">
  <Field label="Model" for="{id}-model">
    <input id="{id}-model" class="input input-mono" list="{id}-models" bind:value={rung.model} spellcheck="false" />
    <datalist id="{id}-models">{#each models as m (m)}<option value={m}></option>{/each}</datalist>
  </Field>
  <div class="field-like">
    <span class="fl">Effort</span>
    <div class="seg-wrap"><Segmented options={efforts.map((e) => [e, e] as const)} bind:value={rung.effort} label="Effort for {label}" size="sm" /></div>
  </div>
</div>

<style>
  .rp {
    display: grid;
    gap: 16px;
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
