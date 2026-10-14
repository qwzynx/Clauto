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
  // Options are all one width while the longest label fits in its share. When it doesn't (a phone, a narrow panel),
  // each option takes the width of its label instead, so short labels give their spare room to long ones and nothing
  // is cut short unless the whole strip truly has no room.
  let tight = $state(false);
  $effect(() => {
    const i = index;
    void options;
    const measure = () => {
      const opts = [...group.querySelectorAll<HTMLElement>('[role=radio]')];
      if (!fit && opts.length > 1) {
        // Laid out both ways and put back before anything paints, so nothing flickers.
        const was = group.classList.contains('tight');
        group.classList.remove('tight');
        const share = opts[0].getBoundingClientRect().width;
        group.classList.add('probe');
        const longest = Math.max(...opts.map((o) => o.getBoundingClientRect().width));
        group.classList.remove('probe');
        group.classList.toggle('tight', was);
        tight = longest > share + 0.5;
      }
      const b = opts[i];
      if (b?.offsetWidth) fitted = { x: b.offsetLeft, w: b.offsetWidth };
      else fitted = null;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(group);
    group.querySelectorAll('[role=radio]').forEach((el) => ro.observe(el));
    // A wider window (a phone turned sideways) may have room for equal options again. Only a change of width counts:
    // a phone's address bar showing and hiding changes the height on every scroll.
    let width = innerWidth;
    const resized = () => innerWidth !== width && ((width = innerWidth), measure());
    addEventListener('resize', resized);
    return () => (ro.disconnect(), removeEventListener('resize', resized));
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
  class:tight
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
      data-label={l}
      {disabled}
      onclick={() => pick(i, false)}><span class="ol">{l}</span></button
    >
  {/each}
</div>

<style>
  /* A pill track with a pill thumb, the same heights as a button (--ctl-md, --ctl-sm). */
  .seg {
    position: relative;
    display: inline-grid;
    grid-auto-columns: 1fr;
    grid-auto-flow: column;
    min-height: var(--ctl-md);
    padding: 3px;
    gap: 2px;
    border-radius: var(--r-full);
    background: color-mix(in srgb, var(--surface-2) 85%, transparent);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
    max-width: 100%;
    outline: none;
  }
  .seg-sm {
    min-height: var(--ctl-sm);
  }
  .seg.fit,
  .seg.tight {
    grid-auto-columns: auto;
  }
  /* Measuring (see the script): every option at its label's full width. */
  .seg.probe {
    grid-auto-columns: max-content;
  }
  .seg.disabled {
    opacity: 0.45;
  }
  .thumb {
    position: absolute;
    top: 3px;
    bottom: 3px;
    left: 0;
    border-radius: var(--r-full);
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
  /* The label and an invisible bold copy share one cell, so every option is as wide as its bold label: choosing one
     changes its weight and color, never the control's width (nothing beside it shifts). */
  .opt {
    position: relative;
    display: inline-grid;
    align-items: center;
    justify-items: center;
    min-width: 0;
    padding: 0 14px;
    border-radius: var(--r-full);
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-3);
    white-space: nowrap;
    transition: color var(--dur-2), background-color var(--dur-2);
  }
  .opt::after {
    content: attr(data-label);
    grid-area: 1 / 1;
    height: 0;
    overflow: hidden;
    visibility: hidden;
    font-weight: 650;
  }
  .ol {
    grid-area: 1 / 1;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .seg-sm .opt {
    padding: 0 11px;
    font-size: calc(12.5px * var(--fs, 1));
  }
  /* A phone has less room across: a little less padding in each option, the same height. */
  @media (max-width: 767.98px) {
    .opt {
      padding: 0 10px;
    }
    .seg-sm .opt {
      padding: 0 8px;
    }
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
  @media (forced-colors: active) {
    .thumb {
      border: 2px solid Highlight;
    }
  }
</style>
