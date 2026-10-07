<script lang="ts" generics="T extends string">
  // A radiogroup with an animated selection surface. ←/→ (and ↑/↓) move and select, Home/End jump;
  // only the selected option is in the tab order (roving tabindex).
  let {
    options,
    value = $bindable(),
    label,
    onchange,
    size = 'md',
    disabled = false,
    fit = false,
  }: {
    options: readonly (readonly [T, string])[];
    value: T;
    label: string;
    onchange?: (v: T) => void;
    size?: 'sm' | 'md';
    disabled?: boolean;
    /** Each option as wide as its label, instead of all as wide as the longest: for many options in little room. */
    fit?: boolean;
  } = $props();

  const index = $derived(options.findIndex(([k]) => k === value));
  let group: HTMLDivElement;

  // Measure every layout so gaps, fitted labels and font scaling keep the thumb aligned,
  // again whenever the strip changes size (e.g. once the font has loaded). Until the strip is
  // laid out (a panel still opening) there's no thumb, so it appears in place instead of growing in.
  let fitted = $state<{ x: number; w: number } | null>(null);
  $effect(() => {
    const i = index;
    const measure = () => {
      const b = group.querySelectorAll<HTMLElement>('[role=radio]')[i];
      if (b?.offsetWidth) fitted = { x: b.offsetLeft, w: b.offsetWidth };
      else fitted = null;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(group);
    group.querySelectorAll('[role=radio]').forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  });

  function pick(i: number, focus: boolean) {
    if (disabled || !options[i]) return;
    const k = options[i][0];
    if (k !== value) {
      value = k;
      onchange?.(k);
    }
    if (focus) group.querySelectorAll<HTMLElement>('[role=radio]')[i]?.focus();
  }
  function key(e: KeyboardEvent) {
    if (disabled || !options.length || e.altKey || e.ctrlKey || e.metaKey) return;
    const n = options.length;
    const i = Math.max(0, index);
    let j = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % n;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + n) % n;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = n - 1;
    if (j < 0) return;
    e.preventDefault();
    pick(j, true);
  }
</script>

<div
  class="seg seg-{size}"
  class:disabled
  class:fit
  role="radiogroup"
  aria-label={label}
  aria-disabled={disabled || undefined}
  bind:this={group}
  onkeydown={key}
  tabindex="-1"
>
  {#if index >= 0 && fitted}
    <span class="thumb" style="transform: translateX({fitted.x}px); width: {fitted.w}px" aria-hidden="true"></span>
  {/if}
  {#each options as [k, l], i (k)}
    <button
      type="button"
      role="radio"
      aria-checked={value === k}
      tabindex={value === k || (index < 0 && i === 0) ? 0 : -1}
      class="opt"
      class:on={value === k}
      {disabled}
      onclick={() => pick(i, false)}>{l}</button
    >
  {/each}
</div>

<style>
  .seg {
    position: relative;
    display: inline-grid;
    grid-auto-columns: 1fr;
    grid-auto-flow: column;
    min-height: 32px;
    padding: 3px;
    gap: 2px;
    border-radius: 9px;
    background: color-mix(in srgb, var(--surface-2) 85%, transparent);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
    max-width: 100%;
    outline: none;
  }
  .seg-sm {
    min-height: 28px;
  }
  .seg.fit {
    grid-auto-columns: auto;
  }
  .seg.disabled {
    opacity: 0.45;
  }
  .thumb {
    position: absolute;
    top: 3px;
    bottom: 3px;
    left: 0;
    border-radius: 6px;
    background: linear-gradient(180deg, color-mix(in srgb, var(--usage) 18%, var(--surface-1)), color-mix(in srgb, var(--usage) 10%, var(--surface-1)));
    box-shadow:
      inset 0 1px 0 var(--highlight),
      inset 0 0 0 1px color-mix(in srgb, var(--usage) 30%, transparent),
      0 2px 4px rgb(0 0 0 / .08);
    pointer-events: none;
    transition:
      transform var(--dur-3) var(--ease-spring),
      width var(--dur-3) var(--ease-spring);
  }
  .opt {
    position: relative;
    min-width: 0;
    padding: 0 12px;
    border-radius: 6px;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: color var(--dur-2), background-color var(--dur-2);
  }
  .seg-sm .opt {
    padding: 0 8px;
    font-size: calc(12px * var(--fs, 1));
  }
  .opt:hover:not(:disabled):not(.on) {
    color: var(--ink-1);
    background: var(--hover);
  }
  .opt.on {
    color: var(--usage-ink);
    font-weight: 650;
  }
  .opt:focus-visible {
    outline-offset: -1px;
  }
  @media (pointer: coarse) {
    .seg {
      min-height: 44px;
    }
    .seg-sm {
      min-height: 40px;
    }
  }
  @media (forced-colors: active) {
    .thumb {
      border: 2px solid Highlight;
    }
  }
</style>
