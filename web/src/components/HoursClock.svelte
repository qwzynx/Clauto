<script lang="ts">
  // 24-hour dial with two handles (start, end) in 15-minute steps. Drag them, or focus one and use the arrow keys.
  let { start = $bindable('23:00'), end = $bindable('07:00'), disabled = false }: { start: string; end: string; disabled?: boolean } = $props();

  const size = 220;
  const c = size / 2;
  const r = 84;
  const STEP = 15;
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map(Number);
    return (((h || 0) % 24) * 60 + (m || 0)) % 1440;
  };
  const toStr = (min: number) => {
    const v = ((min % 1440) + 1440) % 1440;
    return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
  };
  const ang = (min: number) => (min / 1440) * 2 * Math.PI - Math.PI / 2; // midnight at top
  const pt = (min: number, rad = r) => ({ x: c + rad * Math.cos(ang(min)), y: c + rad * Math.sin(ang(min)) });

  const s = $derived(toMin(start));
  const e = $derived(toMin(end));
  const span = $derived((e - s + 1440) % 1440 || 1440);
  const arc = $derived.by(() => {
    const a = pt(s);
    const b = pt(e === s ? s - 0.01 : e);
    return `M ${a.x} ${a.y} A ${r} ${r} 0 ${span > 720 ? 1 : 0} 1 ${b.x} ${b.y}`;
  });

  let svg: SVGSVGElement;
  let drag = $state<'start' | 'end' | null>(null);

  function fromPointer(ev: PointerEvent) {
    const box = svg.getBoundingClientRect();
    const x = ((ev.clientX - box.left) / box.width) * size - c;
    const y = ((ev.clientY - box.top) / box.height) * size - c;
    let a = Math.atan2(y, x) + Math.PI / 2;
    if (a < 0) a += 2 * Math.PI;
    return (Math.round(((a / (2 * Math.PI)) * 1440) / STEP) * STEP) % 1440;
  }
  const dist = (a: number, b: number) => Math.min(Math.abs(a - b), 1440 - Math.abs(a - b));
  function down(ev: PointerEvent) {
    if (disabled) return;
    const min = fromPointer(ev);
    drag = dist(min, s) <= dist(min, e) ? 'start' : 'end';
    svg.setPointerCapture(ev.pointerId);
    svg.querySelector<SVGElement>(`[data-h=${drag}]`)?.focus({ preventScroll: true });
    move(ev);
  }
  function move(ev: PointerEvent) {
    if (!drag) return;
    const v = toStr(fromPointer(ev));
    if (drag === 'start') start = v;
    else end = v;
  }
  function key(ev: KeyboardEvent, which: 'start' | 'end') {
    if (disabled) return;
    const cur = which === 'start' ? s : e;
    let next: number;
    const k = ev.key;
    if (k === 'ArrowRight' || k === 'ArrowUp') next = cur + STEP;
    else if (k === 'ArrowLeft' || k === 'ArrowDown') next = cur - STEP;
    else if (k === 'PageUp') next = cur + 60;
    else if (k === 'PageDown') next = cur - 60;
    else if (k === 'Home') next = 0;
    else if (k === 'End') next = 1440 - STEP;
    else return;
    ev.preventDefault();
    const v = toStr(next);
    if (which === 'start') start = v;
    else end = v;
  }
  const hours = $derived(Math.round((span / 60) * 10) / 10);
  const handles = $derived([
    { k: 'start' as const, m: s, label: 'Start time' },
    { k: 'end' as const, m: e, label: 'End time' },
  ]);
</script>

<svg
  bind:this={svg}
  viewBox="0 0 {size} {size}"
  class="clock"
  class:off={disabled}
  role="group"
  aria-label="Active hours {start} to {end}"
  onpointerdown={down}
  onpointermove={move}
  onpointerup={() => (drag = null)}
  onpointercancel={() => (drag = null)}
>
  <circle cx={c} cy={c} {r} fill="none" stroke="var(--surface-3)" stroke-width="14" />
  <path d={arc} fill="none" stroke="var(--ink-1)" stroke-width="14" stroke-linecap="round" />
  {#each Array.from({ length: 24 }, (_, i) => i) as h}
    {@const a = pt(h * 60, r - 16)}
    {#if h % 6 === 0}
      <text x={a.x} y={a.y} text-anchor="middle" dominant-baseline="middle" class="tick">{h}</text>
    {:else}
      <circle cx={a.x} cy={a.y} r="1.2" fill="var(--ink-3)" />
    {/if}
  {/each}
  {#each handles as h (h.k)}
    {@const p = pt(h.m)}
    <circle
      data-h={h.k}
      class="handle"
      cx={p.x}
      cy={p.y}
      r={drag === h.k ? 11 : 9}
      role="slider"
      tabindex={disabled ? -1 : 0}
      aria-label={h.label}
      aria-valuemin={0}
      aria-valuemax={1439}
      aria-valuenow={h.m}
      aria-valuetext={toStr(h.m)}
      aria-disabled={disabled || undefined}
      onkeydown={(ev) => key(ev, h.k)}
    />
  {/each}
  <text x={c} y={c - 6} text-anchor="middle" class="tabular mid">{start}–{end}</text>
  <text x={c} y={c + 14} text-anchor="middle" class="sub">{hours}h a day</text>
</svg>

<style>
  .clock {
    display: block;
    width: 100%;
    max-width: 220px;
    height: auto;
    aspect-ratio: 1;
    touch-action: none;
    user-select: none;
    cursor: pointer;
    overflow: visible;
  }
  .clock.off {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .tick {
    font-size: calc(10.5px * var(--fs, 1));
    font-weight: 600;
    fill: var(--ink-3);
  }
  .mid {
    font-size: calc(17px * var(--fs, 1));
    font-weight: 650;
    fill: var(--ink-1);
  }
  .sub {
    font-size: calc(11.5px * var(--fs, 1));
    fill: var(--ink-3);
  }
  .handle {
    fill: var(--surface-raised);
    stroke: var(--ink-1);
    stroke-width: 2.5;
    cursor: grab;
    outline: none;
  }
  .handle:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 3px;
  }
</style>
