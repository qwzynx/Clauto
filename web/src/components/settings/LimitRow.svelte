<script lang="ts">
  import Slider from '../../ui/Slider.svelte';

  // A labelled limit slider: title + hint, then the slider (blue = usage now, orange core = the limit).
  let {
    value = $bindable(),
    id,
    label,
    hint,
    current,
    currentLabel = 'now',
    valueText,
  }: { value: number; id: string; label: string; hint: string; current: number | null; currentLabel?: string; valueText: (v: number) => string } = $props();
</script>

<div class="lim">
  <div class="head">
    <span class="lbl" id="{id}-lbl">{label}</span>
    <p class="hint">{hint}</p>
  </div>
  <Slider bind:value {id} {label} kind="limit" {current} {currentLabel} {valueText} />
</div>

<style>
  .lim {
    min-width: 0;
    padding: 4px 0 8px;
  }
  .head {
    margin-bottom: 2px;
  }
  .lbl {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 500;
    color: var(--ink-1);
  }
  .hint {
    max-width: 64ch;
    margin-top: 2px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-3);
  }
</style>
