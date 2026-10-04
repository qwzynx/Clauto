<script lang="ts" generics="T extends string">
  // A radiogroup drawn as a pill with a sliding thumb. ←/→ (and ↑/↓) move and select, Home/End jump;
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

  // Options of different widths: the thumb is laid over the selected one by measuring it,
  // again whenever the strip changes size (e.g. once the font has loaded). Until the strip is
  // laid out (a panel still opening) there's no thumb, so it appears in place instead of growing in.
  let fitted = $state<{ x: number; w: number } | null>(null);
  $effect(() => {
    if (!fit) return;
    const i = index;
    const measure = () => {
      const b = group.querySelectorAll<HTMLElement>('[role=radio]')[i];
      if (b?.offsetWidth) fitted = { x: b.offsetLeft, w: b.offsetWidth };
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(group);
    return () => ro.disconnect();
  });

  function pick(i: number, focus: boolean) {
    const k = options[i][0];
    if (k !== value) {
      value = k;
      onchange?.(k);
    }
    if (focus) group.querySelectorAll<HTMLElement>('[role=radio]')[i]?.focus();
  }
  function key(e: KeyboardEvent) {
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
  style="--n: {options.length}"
>
  {#if index >= 0 && !fit}
    <span class="thumb" style="transform: translateX({index * 100}%)" aria-hidden="true"></span>
  {:else if index >= 0 && fitted}
    <span class="thumb" style="transform: translateX({fitted.x - 2}px); width: {fitted.w}px" aria-hidden="true"></span>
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
    padding: 2px;
    border-radius: 999px;
    background: var(--surface-3);
    box-shadow: inset 0 0 0 1px var(--line-control);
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
    opacity: 0.4;
  }
  .thumb {
    position: absolute;
    top: 2px;
    bottom: 2px;
    left: 2px;
    width: calc((100% - 4px) / var(--n));
    border-radius: 999px;
    background: var(--surface-raised);
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.08),
      0 0 0 1px var(--line);
    transition: transform var(--dur-3) var(--ease-spring);
  }
  .fit .thumb {
    transition:
      transform var(--dur-3) var(--ease-spring),
      width var(--dur-3) var(--ease-spring);
  }
  .opt {
    position: relative;
    min-width: 0;
    padding: 0 12px;
    border-radius: 999px;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: color var(--dur-2);
  }
  .seg-sm .opt {
    padding: 0 8px;
    font-size: calc(12px * var(--fs, 1));
  }
  .opt:hover:not(:disabled) {
    color: var(--ink-2);
  }
  .opt.on {
    color: var(--ink-1);
  }
  .opt:focus-visible {
    outline-offset: 0;
  }
  @media (pointer: coarse) {
    .seg {
      min-height: 40px;
    }
    .seg-sm {
      min-height: 36px;
    }
  }
  @media (forced-colors: active) {
    .thumb {
      border: 2px solid Highlight;
    }
  }
</style>
