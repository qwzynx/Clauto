<script lang="ts">
  import { pct } from '../lib/format.ts';

  // A slider for limits (kind="limit": blue track, orange core in the handle) or plain values.
  // `current` shows where usage is now as a blue fill with a "now 42%" caption.
  let {
    value = $bindable(),
    min = 0,
    max = 100,
    step = 1,
    label,
    valueText = undefined,
    format = (n: number) => pct(n, 0),
    current = null,
    currentLabel = 'now',
    kind = 'plain',
    disabled = false,
    id = undefined,
    onchange,
  }: {
    value: number;
    min?: number;
    max?: number;
    step?: number;
    label: string;
    /** Screen-reader text for a value, e.g. (v) => `${v}% of each 5-hour window`. */
    valueText?: (v: number) => string;
    /** Visible value at the row end. */
    format?: (v: number) => string;
    current?: number | null;
    currentLabel?: string;
    kind?: 'limit' | 'plain';
    disabled?: boolean;
    id?: string;
    onchange?: (v: number) => void;
  } = $props();

  const span = $derived(max - min || 1);
  const frac = (n: number) => Math.max(0, Math.min(1, (n - min) / span));
  const p = $derived(frac(value) * 100);

  let track: HTMLDivElement;
  let rect: DOMRect | null = null;
  let frame = 0;
  let lastX = 0;
  let dragging = $state(false);

  function set(n: number) {
    const snapped = Math.round((Math.max(min, Math.min(max, n)) - min) / step) * step + min;
    const v = +snapped.toFixed(6);
    if (v !== value) {
      value = v;
      onchange?.(v);
    }
  }
  function fromX(x: number) {
    if (!rect) return;
    set(min + ((x - rect.left) / rect.width) * span);
  }
  function down(e: PointerEvent) {
    if (disabled || e.button !== 0) return;
    rect = track.getBoundingClientRect(); // cached for the whole drag: no layout reads per move
    dragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[role=slider]')?.focus({ preventScroll: true });
    fromX(e.clientX);
    e.preventDefault();
  }
  function move(e: PointerEvent) {
    if (!dragging) return;
    lastX = e.clientX;
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        fromX(lastX);
      });
  }
  function up() {
    dragging = false;
    rect = null;
  }
  function key(e: KeyboardEvent) {
    if (disabled) return;
    const big = Math.max(step, span / 10);
    const k = e.key;
    if (k === 'ArrowRight' || k === 'ArrowUp') set(value + (e.shiftKey ? big : step));
    else if (k === 'ArrowLeft' || k === 'ArrowDown') set(value - (e.shiftKey ? big : step));
    else if (k === 'PageUp') set(value + big);
    else if (k === 'PageDown') set(value - big);
    else if (k === 'Home') set(min);
    else if (k === 'End') set(max);
    else return;
    e.preventDefault();
  }
  $effect(() => () => cancelAnimationFrame(frame));
</script>

<div class="slider" class:disabled class:limit={kind === 'limit'}>
  <div class="slider-row">
    <div
      class="hit"
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      role="presentation"
    >
      <div class="track" bind:this={track}>
        {#if current !== null && current !== undefined}
          <div class="current" style="transform: scaleX({frac(current)})"></div>
        {/if}
        <div class="rail-clip"><div class="rail" class:dragging style="transform: translateX({p}%)">
          <span
            class="handle"
            role="slider"
            tabindex={disabled ? -1 : 0}
            {id}
            aria-label={label}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={value}
            aria-valuetext={valueText ? valueText(value) : format(value)}
            aria-disabled={disabled || undefined}
            onkeydown={key}
          ></span>
        </div></div>
      </div>
    </div>
    <span class="value tabular">{format(value)}</span>
  </div>
  {#if current !== null && current !== undefined}
    <div class="caption"><span class="swatch"></span>{currentLabel} {format(current)}</div>
  {/if}
</div>

<style>
  .slider {
    width: 100%;
    min-width: 0;
  }
  .slider.disabled {
    opacity: 0.4;
    pointer-events: none;
  }
  .slider-row {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .hit {
    flex: 1;
    min-width: 0;
    padding: 12px 10px;
    touch-action: none;
    cursor: pointer;
  }
  .track {
    position: relative;
    height: 6px;
    border-radius: 999px;
    background: var(--surface-3);
  }
  .limit .track {
    background: var(--usage-track);
  }
  .current {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    background: var(--usage);
    transform-origin: left center;
    transition: transform var(--dur-data) var(--ease-out);
  }
  /* The rail is as wide as the track and slides right; the clip (with room for the handle)
     keeps it from widening the page. */
  .rail-clip {
    position: absolute;
    inset: -20px -16px;
    overflow: hidden;
    pointer-events: none;
  }
  .rail {
    position: absolute;
    inset: 20px 16px;
    pointer-events: none;
    transition: transform var(--dur-2) var(--ease-out);
  }
  .rail.dragging {
    transition: none;
  }
  .handle {
    position: absolute;
    top: 50%;
    left: 0;
    width: 20px;
    height: 20px;
    margin: -10px 0 0 -10px;
    border-radius: 999px;
    background: var(--surface-raised);
    box-shadow:
      inset 0 0 0 2px var(--ink-1),
      0 1px 3px rgb(0 0 0 / 0.18);
    pointer-events: auto;
    cursor: grab;
    display: grid;
    place-items: center;
  }
  .limit .handle::after {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--limit);
  }
  .handle:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .value {
    min-width: 3.2em;
    text-align: right;
    font-size: calc(16px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 650;
  }
  .caption {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: -4px;
    padding-left: 10px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .swatch {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--usage);
  }
  @media (pointer: coarse) {
    .hit {
      padding: 19px 12px;
    }
    .handle {
      width: 28px;
      height: 28px;
      margin: -14px 0 0 -14px;
    }
  }
  @media (forced-colors: active) {
    .current {
      background: Highlight;
    }
    .track {
      border: 1px solid GrayText;
    }
  }
</style>
