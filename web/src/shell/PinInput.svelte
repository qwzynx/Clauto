<script lang="ts">
  // Six single-digit cells: auto-advance, Backspace steps back, arrows move, a pasted PIN fills the cells,
  // and `onsubmit` fires when they are all full (or on Enter).
  let {
    digits = $bindable<string[]>(['', '', '', '', '', '']),
    invalid = false,
    disabled = false,
    shaking = false,
    label = 'PIN',
    onsubmit,
  }: { digits?: string[]; invalid?: boolean; disabled?: boolean; shaking?: boolean; label?: string; onsubmit: () => void } = $props();

  let cells: HTMLInputElement[] = [];
  const n = 6;

  export function focusFirst() {
    cells[0]?.focus();
  }

  function fill(from: number, text: string) {
    const d = text.replace(/\D/g, '').slice(0, n - from);
    if (!d) return false;
    d.split('').forEach((ch, j) => (digits[from + j] = ch));
    cells[Math.min(n - 1, from + d.length)]?.focus();
    return true;
  }

  function oninput(i: number, e: Event) {
    const el = e.target as HTMLInputElement;
    const v = el.value.replace(/\D/g, '');
    if (v.length > 1) fill(i, v);
    else {
      digits[i] = v;
      el.value = v;
      if (v && i < n - 1) cells[i + 1]?.focus();
    }
    if (digits.every(Boolean)) onsubmit();
  }

  function onpaste(i: number, e: ClipboardEvent) {
    const t = e.clipboardData?.getData('text') ?? '';
    if (fill(i, t)) {
      e.preventDefault();
      if (digits.every(Boolean)) onsubmit();
    }
  }

  function onkeydown(i: number, e: KeyboardEvent) {
    if (e.key === 'Backspace' && !digits[i] && i > 0) {
      e.preventDefault();
      digits[i - 1] = '';
      cells[i - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && i > 0) {
      e.preventDefault();
      cells[i - 1]?.focus();
    } else if (e.key === 'ArrowRight' && i < n - 1) {
      e.preventDefault();
      cells[i + 1]?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onsubmit();
    }
  }
</script>

<div class="pin" class:shake={shaking} role="group" aria-label={label}>
  {#each digits as d, i (i)}
    <input
      bind:this={cells[i]}
      value={d}
      class="cell tabular"
      class:filled={!!d}
      type="password"
      inputmode="numeric"
      autocomplete={i === 0 ? 'one-time-code' : 'off'}
      maxlength={n}
      aria-label="PIN digit {i + 1}"
      aria-invalid={invalid || undefined}
      {disabled}
      oninput={(e) => oninput(i, e)}
      onkeydown={(e) => onkeydown(i, e)}
      onpaste={(e) => onpaste(i, e)}
      onfocus={(e) => (e.currentTarget as HTMLInputElement).select()}
    />
  {/each}
</div>

<style>
  .pin {
    display: flex;
    justify-content: center;
    gap: 8px;
  }
  .cell {
    width: 44px;
    height: 52px;
    min-width: 0;
    padding: 0;
    border: 1px solid var(--line-control);
    border-radius: var(--r-md);
    background: var(--surface-1);
    color: var(--ink-1);
    font: inherit;
    font-size: calc(22px * var(--fs, 1));
    font-weight: 600;
    text-align: center;
    caret-color: var(--focus);
    transition:
      border-color var(--dur-2),
      box-shadow var(--dur-2);
  }
  .cell.filled {
    border-color: var(--ink-2);
  }
  .cell:focus,
  .cell:focus-visible {
    outline: none;
    border-color: var(--focus);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 25%, transparent);
  }
  .cell[aria-invalid='true'] {
    border-color: var(--critical);
  }
  .cell:disabled {
    opacity: 0.6;
  }
  @media (max-width: 767.98px) {
    .cell {
      width: 48px;
      height: 56px;
    }
    .pin {
      gap: 6px;
    }
  }
  @media (max-width: 359.98px) {
    .cell {
      width: 42px;
    }
    .pin {
      gap: 4px;
    }
  }
</style>
