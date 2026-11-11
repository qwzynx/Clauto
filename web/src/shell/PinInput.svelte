<script lang="ts">
  import { tick } from 'svelte';

  // A PIN is 6 to 12 digits. The cells start at six and grow by one as digits are typed or pasted (up to twelve), so a
  // longer PIN can be entered. Auto-advance, Backspace steps back, arrows move, a pasted PIN fills the cells. Nothing
  // submits by itself (a 6-digit prefix of a longer PIN would be wrong): `onsubmit` fires on Enter, and the page's own
  // button covers the rest.
  let {
    digits = $bindable<string[]>(['', '', '', '', '', '']),
    invalid = false,
    disabled = false,
    shaking = false,
    label = 'PIN',
    onsubmit,
  }: { digits?: string[]; invalid?: boolean; disabled?: boolean; shaking?: boolean; label?: string; onsubmit: () => void } = $props();

  const MIN = 6;
  const MAX = 12;
  let cells: HTMLInputElement[] = [];

  export function focusFirst() {
    cells[0]?.focus();
  }

  /** Keep one empty cell after the last digit (at least six cells, at most twelve); reset to six when emptied. */
  function fit() {
    let last = -1;
    digits.forEach((d, i) => d && (last = i));
    const want = Math.min(MAX, Math.max(MIN, last + 2));
    if (digits.length < want) while (digits.length < want) digits.push('');
    else if (digits.length > want) digits.splice(want);
  }
  $effect(() => {
    // The page resets the PIN by assigning a fresh array of six: make sure whatever it holds is a valid shape.
    void digits.length;
    fit();
  });

  async function focusAt(i: number) {
    await tick();
    cells[Math.min(i, digits.length - 1)]?.focus();
  }

  function fill(from: number, text: string) {
    const d = text.replace(/\D/g, '').slice(0, MAX - from);
    if (!d) return false;
    while (digits.length < from + d.length) digits.push('');
    d.split('').forEach((ch, j) => (digits[from + j] = ch));
    fit();
    void focusAt(from + d.length);
    return true;
  }

  function oninput(i: number, e: Event) {
    const el = e.target as HTMLInputElement;
    const v = el.value.replace(/\D/g, '');
    if (v.length > 1) fill(i, v);
    else {
      digits[i] = v;
      el.value = v;
      fit();
      if (v && i < MAX - 1) void focusAt(i + 1);
    }
  }

  function onpaste(i: number, e: ClipboardEvent) {
    const t = e.clipboardData?.getData('text') ?? '';
    if (fill(i, t)) e.preventDefault();
  }

  function onkeydown(i: number, e: KeyboardEvent) {
    if (e.key === 'Backspace' && !digits[i] && i > 0) {
      e.preventDefault();
      digits[i - 1] = '';
      fit();
      cells[i - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && i > 0) {
      e.preventDefault();
      cells[i - 1]?.focus();
    } else if (e.key === 'ArrowRight' && i < digits.length - 1) {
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
      maxlength={MAX}
      aria-label="PIN digit {i + 1} of {digits.length}"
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
    flex-wrap: wrap;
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
