<script lang="ts">
  let { start = $bindable('23:00'), end = $bindable('07:00'), disabled = false }: { start: string; end: string; disabled?: boolean } = $props();

  const size = 220;
  const c = size / 2;
  const r = 84;
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map(Number);
    return (h % 24) * 60 + (m || 0);
  };
  const toStr = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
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
    const min = Math.round(((a / (2 * Math.PI)) * 1440) / 15) * 15; // 15-minute steps
    return min % 1440;
  }
  function down(ev: PointerEvent) {
    if (disabled) return;
    const min = fromPointer(ev);
    const dist = (a: number, b: number) => Math.min(Math.abs(a - b), 1440 - Math.abs(a - b));
    drag = dist(min, s) <= dist(min, e) ? 'start' : 'end';
    svg.setPointerCapture(ev.pointerId);
    move(ev);
  }
  function move(ev: PointerEvent) {
    if (!drag) return;
    const v = toStr(fromPointer(ev));
    if (drag === 'start') start = v;
    else end = v;
  }
  const hours = $derived(Math.round((span / 60) * 10) / 10);
</script>

<div class="flex flex-col items-center gap-2" class:opacity-50={disabled}>
  <svg
    bind:this={svg}
    width={size}
    height={size}
    viewBox="0 0 {size} {size}"
    class="touch-none select-none {disabled ? '' : 'cursor-pointer'}"
    role="group"
    aria-label="Active hours {start} to {end}"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={() => (drag = null)}
  >
    <circle cx={c} cy={c} {r} fill="none" stroke="var(--surface-3)" stroke-width="14" />
    <path d={arc} fill="none" stroke="var(--ink)" stroke-width="14" stroke-linecap="round" />
    {#each Array.from({ length: 24 }, (_, i) => i) as h}
      {@const a = pt(h * 60, r - 16)}
      {#if h % 6 === 0}
        <text x={a.x} y={a.y} text-anchor="middle" dominant-baseline="middle" style="font-size: 10.5px; fill: var(--ink-3); font-weight: 600">{h}</text>
      {:else}
        <circle cx={a.x} cy={a.y} r="1.2" fill="var(--ink-3)" />
      {/if}
    {/each}
    {#each [{ m: s, k: 'start' }, { m: e, k: 'end' }] as h}
      {@const p = pt(h.m)}
      <circle cx={p.x} cy={p.y} r={drag === h.k ? 11 : 9} fill="var(--surface)" stroke="var(--ink)" stroke-width="2.5" />
    {/each}
    <text x={c} y={c - 6} text-anchor="middle" class="tabular" style="font-size: 17px; font-weight: 650; fill: var(--ink)">{start}–{end}</text>
    <text x={c} y={c + 14} text-anchor="middle" style="font-size: 11.5px; fill: var(--ink-3)">{hours}h a day</text>
  </svg>
  <p class="text-center text-xs text-ink-3">Drag the handles · 15-minute steps</p>
</div>
