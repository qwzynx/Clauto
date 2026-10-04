<script lang="ts">
  import { EVEN_WEEK, WEEKDAYS } from '../../../../shared/limits.ts';
  import { pct } from '../../lib/format.ts';

  // Seven draggable columns: each day's share (%) of the weekly cap. Pointer drag or keyboard per column.
  let {
    days = $bindable(),
    cap,
    today,
    todayCap,
  }: {
    /** Monday..Sunday, % of the cap each day may use. */
    days: number[];
    /** The weekly cap, % of the week. */
    cap: number;
    /** 0 = Monday .. 6 = Sunday. */
    today: number;
    /** What today's limit works out to, % of the week. */
    todayCap: number;
  } = $props();

  // The visual scale is fixed per mount so a drag never rescales under the pointer.
  const top = Math.max(50, Math.ceil(Math.max(...days, 0) / 10) * 10);
  const total = $derived(days.reduce((a, b) => a + b, 0));

  const hits: HTMLElement[] = [];
  let rect: DOMRect | null = null;
  let dragging = $state<number | null>(null);
  let hover = $state<number | null>(null);
  let focused = $state<number | null>(null);
  let frame = 0;
  let lastY = 0;
  const shown = $derived(dragging ?? focused ?? hover ?? today);

  function set(i: number, n: number) {
    const v = Math.max(0, Math.min(top, Math.round(n)));
    if (v !== days[i]) days[i] = v;
  }
  function fromY(i: number, y: number) {
    if (!rect) return;
    set(i, (1 - (y - rect.top) / rect.height) * top);
  }
  function down(e: PointerEvent, i: number) {
    if (e.button !== 0) return;
    rect = hits[i].getBoundingClientRect();
    dragging = i;
    hits[i].setPointerCapture(e.pointerId);
    hits[i].focus({ preventScroll: true });
    fromY(i, e.clientY);
    e.preventDefault();
  }
  function move(e: PointerEvent, i: number) {
    if (dragging !== i) return;
    lastY = e.clientY;
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        fromY(i, lastY);
      });
  }
  function up() {
    dragging = null;
    rect = null;
  }
  function key(e: KeyboardEvent, i: number) {
    const k = e.key;
    const v = days[i];
    if (k === 'ArrowUp' || k === 'ArrowRight') set(i, v + (e.shiftKey ? 5 : 1));
    else if (k === 'ArrowDown' || k === 'ArrowLeft') set(i, v - (e.shiftKey ? 5 : 1));
    else if (k === 'PageUp') set(i, v + 10);
    else if (k === 'PageDown') set(i, v - 10);
    else if (k === 'Home') set(i, 0);
    else if (k === 'End') set(i, top);
    else return;
    e.preventDefault();
  }
  $effect(() => () => cancelAnimationFrame(frame));

  const weekShare = (i: number) => pct((days[i] * cap) / 100);
  const off = $derived(total === 100 ? '' : total < 100 ? 'so the week ends below the cap' : 'so the cap is reached before Sunday');
</script>

<div class="wp">
  <div class="cols" role="group" aria-label="Share of the weekly cap for each day">
    {#each WEEKDAYS as day, i}
      <div class="col" class:today={i === today} class:live={shown === i} class:drag={dragging === i}>
        <span class="val tabular" aria-hidden="true">{days[i]}%</span>
        <div
          class="hit"
          role="slider"
          tabindex="0"
          aria-orientation="vertical"
          aria-label={day}
          aria-valuemin={0}
          aria-valuemax={top}
          aria-valuenow={days[i]}
          aria-valuetext="{days[i]}% of the cap, {weekShare(i)} of the week{i === today ? ', today' : ''}"
          bind:this={hits[i]}
          onpointerdown={(e) => down(e, i)}
          onpointermove={(e) => move(e, i)}
          onpointerup={up}
          onpointercancel={up}
          onpointerenter={() => (hover = i)}
          onpointerleave={() => (hover = null)}
          onfocus={() => (focused = i)}
          onblur={() => (focused = null)}
          onkeydown={(e) => key(e, i)}
        >
          <div class="fill" style="transform: scaleY({days[i] / top})"></div>
          <div class="clip"><div class="rail" style="transform: translateY({(1 - days[i] / top) * 100}%)"><span class="cap"></span></div></div>
        </div>
        <span class="dow" aria-hidden="true">{day.slice(0, 3)}</span>
        <span class="mark" aria-hidden="true">{i === today ? 'today' : ''}</span>
      </div>
    {/each}
  </div>

  <p class="cap-line">
    <strong>{WEEKDAYS[shown]}</strong>
    <span class="tabular">{days[shown]}% of the cap</span> = <span class="tabular">{weekShare(shown)}</span> of the week
  </p>

  <div class="foot">
    <p class="total">
      <span class="tabular num" class:bad={total !== 100}>{total}%</span> of the cap{#if off}, {off}{/if}.
      Today up to <span class="tabular num">{todayCap}%</span> of the week.
    </p>
    <button type="button" class="btn btn-secondary btn-sm" onclick={() => (days = [...EVEN_WEEK])}>Spread evenly</button>
  </div>
</div>

<style>
  .wp {
    min-width: 0;
    padding: 4px 0 0;
  }
  .cols {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 6px;
    padding: 12px 10px 8px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .val {
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-2);
  }
  .col.live .val,
  .col.today .val {
    color: var(--ink-1);
  }
  .hit {
    position: relative;
    width: 100%;
    max-width: 52px;
    height: 132px;
    border-radius: 8px;
    background: var(--usage-track);
    overflow: hidden;
    cursor: ns-resize;
    touch-action: none;
    user-select: none;
  }
  .hit:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
    overflow: visible;
  }
  .fill {
    position: absolute;
    inset: 0;
    transform-origin: bottom;
    background: color-mix(in srgb, var(--usage) 50%, var(--usage-track));
    transition: transform var(--dur-2) var(--ease-out), background-color var(--dur-2);
  }
  .today .fill,
  .live .fill {
    background: var(--usage);
  }
  .clip {
    position: absolute;
    inset: 0;
    overflow: hidden;
    border-radius: 8px;
    pointer-events: none;
  }
  .rail {
    position: absolute;
    inset: 0;
    transition: transform var(--dur-2) var(--ease-out);
  }
  .drag .rail,
  .drag .fill {
    transition: none;
  }
  .cap {
    position: absolute;
    top: 0;
    left: 4px;
    right: 4px;
    height: 4px;
    margin-top: 3px;
    border-radius: 2px;
    background: var(--surface-raised);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink-1) 55%, transparent);
  }
  .dow {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    font-weight: 500;
    color: var(--ink-3);
  }
  .today .dow {
    color: var(--ink-1);
    font-weight: 650;
  }
  .mark {
    height: 14px;
    font-size: calc(10.5px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--usage-ink);
    margin-top: -4px;
  }
  .cap-line {
    margin-top: 10px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .cap-line strong {
    color: var(--ink-1);
    font-weight: 600;
    margin-right: 4px;
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    margin-top: 6px;
  }
  .total {
    flex: 1 1 260px;
    min-width: 0;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-3);
  }
  .num {
    font-weight: 600;
    color: var(--ink-1);
  }
  .num.bad {
    color: var(--warning-ink);
  }
  @media (min-width: 480px) {
    .cols {
      gap: 10px;
      padding-inline: 16px;
    }
  }
  @media (pointer: coarse) {
    .hit {
      height: 148px;
    }
  }
</style>
