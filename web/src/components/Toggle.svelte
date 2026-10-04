<script lang="ts">
  // A switch. As a row: label + hint on the left, the switch on the right (the label is clickable).
  // bare: just the switch (label becomes its aria-label).
  let {
    checked = $bindable(false),
    label,
    hint = '',
    disabled = false,
    bare = false,
    id = undefined,
    onchange,
  }: { checked: boolean; label: string; hint?: string; disabled?: boolean; bare?: boolean; id?: string; onchange?: (v: boolean) => void } = $props();

  const auto = `tg-${Math.random().toString(36).slice(2, 8)}`;
  const uid = $derived(id ?? auto);
  function flip() {
    checked = !checked;
    onchange?.(checked);
  }
</script>

{#snippet sw()}
  <button
    type="button"
    role="switch"
    id={uid}
    aria-checked={checked}
    aria-label={bare ? label : undefined}
    aria-labelledby={bare ? undefined : `${uid}-label`}
    aria-describedby={hint && !bare ? `${uid}-hint` : undefined}
    {disabled}
    class="switch"
    class:on={checked}
    onclick={flip}
  >
    <span class="knob"></span>
  </button>
{/snippet}

{#if bare}
  {@render sw()}
{:else}
  <div class="toggle-row" class:disabled>
    <div class="text">
      <label id="{uid}-label" for={uid} class="lbl">{label}</label>
      {#if hint}<p id="{uid}-hint" class="hint">{hint}</p>{/if}
    </div>
    {@render sw()}
  </div>
{/if}

<style>
  .toggle-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    padding: 10px 0;
  }
  .toggle-row.disabled {
    opacity: 0.5;
  }
  .text {
    min-width: 0;
  }
  .lbl {
    display: block;
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 500;
    cursor: pointer;
  }
  .disabled .lbl {
    cursor: not-allowed;
  }
  .hint {
    margin-top: 2px;
    max-width: 64ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-3);
  }
  .switch {
    position: relative;
    flex-shrink: 0;
    width: 36px;
    height: 20px;
    margin-top: 1px;
    border-radius: 999px;
    background: var(--surface-3);
    box-shadow: inset 0 0 0 1px var(--line-control);
    transition:
      background-color var(--dur-3),
      box-shadow var(--dur-3);
  }
  /* 44px hit area without changing the drawn size */
  .switch::before {
    content: '';
    position: absolute;
    inset: -12px -4px;
  }
  .switch.on {
    background: var(--ink-1);
    box-shadow: inset 0 0 0 1px var(--ink-1);
  }
  .switch:disabled {
    cursor: not-allowed;
  }
  .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 999px;
    background: var(--knob-off);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
    transition:
      transform 200ms var(--ease-spring),
      background-color var(--dur-3);
  }
  :global([data-theme='light']) .knob {
    background: #fff;
  }
  .on .knob {
    transform: translateX(16px);
    background: var(--knob);
  }
  :global([data-theme='dark']) .on .knob {
    background: var(--ink-inverse);
  }
  @media (forced-colors: active) {
    .switch {
      border: 1px solid ButtonText;
    }
    .on {
      background: Highlight;
    }
    .knob {
      background: ButtonText;
    }
  }
</style>
