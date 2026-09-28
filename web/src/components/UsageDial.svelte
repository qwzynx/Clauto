<script lang="ts">
  import type { PresetId } from '../../../shared/types.ts';

  let {
    value = $bindable(0.5),
    caption = '',
    sub = '',
    size = 220,
  }: { value: number; caption?: string; sub?: string; size?: number } = $props();

  const PRESETS: { id: PresetId; label: string; at: number }[] = [
    { id: 'low', label: 'Low', at: 0.15 },
    { id: 'balanced', label: 'Balanced', at: 0.5 },
    { id: 'max', label: 'Max', at: 0.9 },
  ];

  const w = $derived(size);
  const h = $derived(size * 0.62);
  const cx = $derived(w / 2);
  const cy = $derived(size * 0.54);
  const r = $derived(size * 0.4);
  const stroke = 10;

  const angle = (v: number) => Math.PI * (1 - v); // 0 → left (π), 1 → right (0)
  const pt = (v: number, rad = r) => ({ x: cx + rad * Math.cos(angle(v)), y: cy - rad * Math.sin(angle(v)) });
  function arc(from: number, to: number, rad = r) {
    const a = pt(from, rad);
    const b = pt(to, rad);
    return `M ${a.x} ${a.y} A ${rad} ${rad} 0 0 1 ${b.x} ${b.y}`;
  }

  const preset = $derived(value < 0.34 ? 'low' : value < 0.67 ? 'balanced' : 'max');
  const knob = $derived(pt(value));

  let svg: SVGSVGElement;
  let dragging = $state(false);

  function fromPointer(e: PointerEvent) {
    const box = svg.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * w - cx;
    const y = cy - ((e.clientY - box.top) / box.height) * h;
    let a = Math.atan2(Math.max(y, -r * 0.3), x);
    if (a < 0) a = x < 0 ? Math.PI : 0;
    let v = 1 - a / Math.PI;
    // Gentle snap to the three detents.
    for (const p of PRESETS) if (Math.abs(v - p.at) < 0.035) v = p.at;
    value = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
  }

  function down(e: PointerEvent) {
    dragging = true;
    svg.setPointerCapture(e.pointerId);
    fromPointer(e);
  }
  function move(e: PointerEvent) {
    if (dragging) fromPointer(e);
  }
  function up() {
    dragging = false;
  }
  function key(e: KeyboardEvent) {
    const step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') value = Math.min(1, +(value + step).toFixed(2));
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') value = Math.max(0, +(value - step).toFixed(2));
    else if (e.key === '1') value = 0.15;
    else if (e.key === '2') value = 0.5;
    else if (e.key === '3') value = 0.9;
    else return;
    e.preventDefault();
  }
</script>

<div class="flex flex-col items-center select-none">
  <svg
    bind:this={svg}
    width={w}
    height={h}
    viewBox="0 0 {w} {h}"
    class="touch-none {dragging ? 'cursor-grabbing' : 'cursor-grab'} overflow-visible"
    role="slider"
    tabindex="0"
    aria-label="Usage level"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(value * 100)}
    aria-valuetext="{preset} ({Math.round(value * 100)}%)"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onkeydown={key}
  >
    <!-- track -->
    <path d={arc(0, 1)} fill="none" stroke="var(--surface-3)" stroke-width={stroke} stroke-linecap="round" />
    <!-- fill -->
    {#if value > 0.005}
      <path d={arc(0, value)} fill="none" stroke="var(--ink)" stroke-width={stroke} stroke-linecap="round" />
    {/if}
    <!-- detents -->
    {#each PRESETS as p}
      {@const a = pt(p.at, r - stroke - 4)}
      {@const b = pt(p.at, r - stroke + 1)}
      {@const lbl = pt(p.at, r + stroke + 12)}
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={preset === p.id ? 'var(--ink)' : 'var(--ink-3)'} stroke-width="2" stroke-linecap="round" />
      <text
        x={lbl.x}
        y={lbl.y}
        text-anchor={p.at < 0.3 ? 'end' : p.at > 0.7 ? 'start' : 'middle'}
        dominant-baseline="middle"
        style="font-size: 11.5px; font-weight: {preset === p.id ? 650 : 500}; fill: {preset === p.id ? 'var(--ink)' : 'var(--ink-3)'}"
      >
        {p.label}
      </text>
    {/each}
    <!-- knob -->
    <circle cx={knob.x} cy={knob.y} r={dragging ? 11 : 9.5} fill="var(--surface)" stroke="var(--ink)" stroke-width="2.5" style="transition: r 0.12s" />
    <!-- centre readout -->
    <text x={cx} y={cy - r * 0.34} text-anchor="middle" style="font-size: 15px; font-weight: 650; fill: var(--ink)">{caption}</text>
    <text x={cx} y={cy - r * 0.34 + 18} text-anchor="middle" style="font-size: 11.5px; fill: var(--ink-3)">{sub}</text>
  </svg>

  <div class="mt-1 inline-flex rounded-full border border-line bg-surface-2 p-0.5" role="group" aria-label="Usage presets">
    {#each PRESETS as p}
      <button
        type="button"
        class="h-7 rounded-full px-3 text-xs font-medium transition-colors {preset === p.id ? 'bg-surface text-ink shadow-sm' : 'text-ink-3 hover:text-ink'}"
        aria-pressed={preset === p.id}
        onclick={() => (value = p.at)}>{p.label}</button
      >
    {/each}
  </div>
</div>
