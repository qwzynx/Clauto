<script lang="ts">
  import { EFFORTS, type Effort, type ManualOverride } from '../../../../shared/types.ts';
  import Select from '../../ui/Select.svelte';

  // Manual model + effort. "auto" chips mean "let the dial choose".
  let {
    manual = $bindable(),
    autoModel,
    models,
    id = 'manual',
  }: { manual: ManualOverride; autoModel: string; models: string[]; id?: string } = $props();
  const isManual = $derived(!!(manual.model || manual.effort));
</script>

<div class="mm">
  <div>
    <label class="t-label" for="{id}-model">Model</label>
    <div class="mm-sel"><Select id="{id}-model" label="Model" value={manual.model ?? ''} options={[{value: '', label: `Auto (${autoModel})`}, ...models.map((m) => ({value: m, label: m}))]} onchange={(v) => (manual = { ...manual, model: v || undefined })} /></div>
  </div>
  <div>
    <div class="t-label" id="{id}-eff">Effort</div>
    <div class="chips" role="group" aria-labelledby="{id}-eff">
      <button type="button" class="chip" aria-pressed={!manual.effort} onclick={() => (manual = { ...manual, effort: undefined })}>auto</button>
      {#each EFFORTS as e (e)}
        <button type="button" class="chip" aria-pressed={manual.effort === (e as Effort)} onclick={() => (manual = { ...manual, effort: manual.effort === e ? undefined : e })}>{e}</button>
      {/each}
    </div>
  </div>
  {#if isManual}<button type="button" class="link back" onclick={() => (manual = {})}>Back to automatic</button>{/if}
</div>

<style>
  .mm {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    width: 100%;
    text-align: left;
  }
  .mm-sel {
    display: block;
    margin-top: 6px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
  }
  .back {
    align-self: flex-start;
    font-size: calc(13px * var(--fs, 1));
  }
</style>
