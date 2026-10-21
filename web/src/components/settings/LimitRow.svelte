<script lang="ts">
  import Slider from '../../ui/Slider.svelte';
  import Gauge from '../../ui/Gauge.svelte';

  // A labelled limit slider: title + hint, then the slider (blue = usage now, orange core = the limit). Beside it, the
  // same gauge as on Home: its orange dot follows the slider, so you see where the limit lands against today's use.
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
  <div class="gauge-col" aria-hidden="true"><Gauge size="lg" label={label} value={current} limit={value} /></div>
  <div class="body">
    <div class="head">
      <span class="lbl" id="{id}-lbl">{label}</span>
      <p class="hint">{hint}</p>
    </div>
    <Slider bind:value {id} {label} kind="limit" {current} {currentLabel} {valueText} />
  </div>
</div>

<style>
  .lim {
    display: flex;
    align-items: center;
    gap: 12px 24px;
    min-width: 0;
    padding: 8px 0 10px;
  }
  .gauge-col {
    flex: none;
  }
  .body {
    flex: 1;
    min-width: 0;
  }
  @media (max-width: 479.98px) {
    .gauge-col :global(.gauge) {
      --gauge-size: 92px;
    }
    .lim {
      gap: 14px;
    }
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
