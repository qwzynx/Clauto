<script lang="ts">
  import type { PresetId } from '../../../shared/types.ts';
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import Segmented from './Segmented.svelte';
  import { dur } from '../lib/motion.svelte.ts';

  let {
    value = $bindable(0.5),
    caption = '',
    sub = '',
    size = 220,
    labels = {},
    stops,
    arcLabels = true,
    label = 'Usage level',
    stepPresets = false,
    onchange,
  }: {
    value: number;
    caption?: string;
    sub?: string;
    size?: number;
    labels?: Partial<Record<PresetId, string>>;
    /** Detents in place of Low, Balanced and Max, left to right: each covers values up to `until`. */
    stops?: { id: string; label: string; at: number; until: number }[];
    /** Names around the arc. Without them the arc keeps its ticks and the strip below names the stops. */
    arcLabels?: boolean;
    /** Accessible name of the slider. */
    label?: string;
    /** Arrow keys step from preset to preset instead of nudging the value. */
    stepPresets?: boolean;
    /** The user settled on a value: a drag ended, a key was pressed or a preset picked. */
    onchange?: (value: number) => void;
  } = $props();

  const PRESETS: { id: string; label: string; at: number; until: number }[] = $derived(
    stops ?? [
      { id: 'low', label: labels.low ?? 'Low', at: 0.15, until: 0.34 },
      { id: 'balanced', label: labels.balanced ?? 'Balanced', at: 0.5, until: 0.67 },
      { id: 'max', label: labels.max ?? 'Max', at: 0.9, until: Infinity },
    ],
  );

  const w = $derived(size);
  const h = $derived(size * 0.62);
  const cx = $derived(w / 2);
  const cy = $derived(size * 0.54);
  const r = $derived(size * 0.4);
  const stroke = 6;
  // Without names above the arc, the band they sat in is cropped off, leaving room for the grown knob.
  const top = $derived(arcLabels ? 0 : cy - r - 14);
  const vh = $derived(h - top);

  const angle = (v: number) => Math.PI * (1 - v); // 0 → left (π), 1 → right (0)
  const pt = (v: number, rad = r) => ({ x: cx + rad * Math.cos(angle(v)), y: cy - rad * Math.sin(angle(v)) });

  // The fill is the full track drawn with a dash, so a drag only touches one
  // attribute instead of rebuilding an arc path every frame.
  const track = $derived.by(() => {
    const a = pt(0);
    const b = pt(1);
    return `M ${a.x} ${a.y} A ${r} ${r} 0 0 1 ${b.x} ${b.y}`;
  });
  const detents = $derived(
    PRESETS.map((p) => ({ ...p, a: pt(p.at, r - stroke - 4), b: pt(p.at, r - stroke + 1), lbl: pt(p.at, r + stroke + 12) })),
  );

  const current = $derived(PRESETS.find((p) => value < p.until) ?? PRESETS[PRESETS.length - 1]);
  const preset = $derived(current.id);
  const presetLabel = $derived(current.label);

  let svg: SVGSVGElement;
  let dragging = $state(false);
  // What's drawn: glides along the arc to preset clicks and key presses, follows a drag exactly.
  const shown = new Tween(value, { duration: 450, easing: cubicOut });
  $effect(() => {
    shown.set(value, { duration: dragging ? 0 : dur(450) });
  });
  const gradId = `dial-fill-${Math.random().toString(36).slice(2, 8)}`;
  const knob = $derived(pt(shown.current));

  let box: DOMRect | null = null;
  let pending: { x: number; y: number } | null = null;
  let frame = 0;

  // Pointer position → dial value. Uses the rect cached at pointerdown so a
  // drag never forces a layout, and below the baseline it holds whichever end
  // the knob is already nearest instead of flipping across the bottom.
  function toValue(clientX: number, clientY: number) {
    if (!box) return value;
    const x = ((clientX - box.left) / box.width) * w - cx;
    const y = cy - top - ((clientY - box.top) / box.height) * vh;
    let v = y < 0 ? (value < 0.5 ? 0 : 1) : 1 - Math.atan2(y, x) / Math.PI;
    // Gentle snap to the detents.
    for (const p of PRESETS) if (Math.abs(v - p.at) < 0.035) v = p.at;
    return Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
  }

  // At most one update per frame, however fast the pointer reports.
  function flush() {
    frame = 0;
    if (!pending) return;
    const v = toValue(pending.x, pending.y);
    pending = null;
    if (v !== value) value = v;
  }
  function schedule(e: PointerEvent) {
    pending = { x: e.clientX, y: e.clientY };
    if (!frame) frame = requestAnimationFrame(flush);
  }

  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    box = svg.getBoundingClientRect();
    // Only the ring grabs; a click on the readout in the middle does nothing.
    const x = ((e.clientX - box.left) / box.width) * w - cx;
    const y = cy - top - ((e.clientY - box.top) / box.height) * vh;
    if (Math.hypot(x, y) < r * 0.55) return;
    e.preventDefault();
    svg.focus({ preventScroll: true });
    dragging = true;
    svg.setPointerCapture(e.pointerId);
    schedule(e);
  }
  function move(e: PointerEvent) {
    if (dragging) schedule(e);
  }
  function up() {
    if (!dragging) return;
    if (frame) cancelAnimationFrame(frame);
    flush();
    dragging = false;
    box = null;
    onchange?.(value);
  }
  function key(e: KeyboardEvent) {
    const step = e.shiftKey ? 0.1 : 0.02;
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    const at = PRESETS.findIndex((p) => p.id === preset);
    if (dir && stepPresets) value = PRESETS[Math.min(PRESETS.length - 1, Math.max(0, at + dir))].at;
    else if (dir) value = Math.min(1, Math.max(0, +(value + dir * step).toFixed(2)));
    else if (e.key === 'Home') value = 0;
    else if (e.key === 'End') value = 1;
    else if (/^[1-9]$/.test(e.key) && PRESETS[+e.key - 1]) value = PRESETS[+e.key - 1].at;
    else return;
    e.preventDefault();
    onchange?.(value);
  }

  $effect(() => () => cancelAnimationFrame(frame));
</script>

<div class="flex flex-col items-center select-none">
  <svg
    bind:this={svg}
    width={w}
    height={vh}
    viewBox="0 {top} {w} {vh}"
    class="touch-none overflow-visible outline-none {dragging ? 'cursor-grabbing' : 'cursor-grab'}"
    role="slider"
    tabindex="0"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(value * 100)}
    aria-valuetext="{presetLabel} ({Math.round(value * 100)}%)"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onkeydown={key}
  >
    <defs>
      <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" style="stop-color: var(--usage-hi)" />
        <stop offset="100%" style="stop-color: var(--usage)" />
      </linearGradient>
    </defs>
    <!-- track -->
    <path d={track} fill="none" stroke="var(--line-subtle)" stroke-width="22" stroke-linecap="round" />
    <path d={track} fill="none" stroke="var(--usage-track)" stroke-width={stroke} stroke-linecap="round" />
    <!-- fill: same path, revealed by a dash; pathLength makes the dash the value itself -->
    <path
      d={track}
      fill="none"
      stroke="url(#{gradId})"
      stroke-width={stroke}
      stroke-linecap="round"
      pathLength="1"
      stroke-dasharray="{shown.current} 2"
      visibility={shown.current > 0.005 ? 'visible' : 'hidden'}
    />
    <!-- detents -->
    {#each Array.from({ length: 31 }, (_, i) => i) as i}
      {@const a = pt(i / 30, r - 13)}
      {@const b = pt(i / 30, r - (i % 5 === 0 ? 19 : 16))}
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--ink-4)" stroke-width=".8" />
    {/each}
    {#each detents as p (p.id)}
      <line x1={p.a.x} y1={p.a.y} x2={p.b.x} y2={p.b.y} stroke={preset === p.id ? 'var(--ink-1)' : 'var(--ink-4)'} stroke-width="2" stroke-linecap="round" />
      {#if arcLabels}
        <text
          x={p.lbl.x}
          y={p.lbl.y}
          text-anchor={p.at < 0.4 ? 'end' : p.at > 0.6 ? 'start' : 'middle'}
          dominant-baseline="middle"
          style="font-size: calc(11.5px * min(var(--fs, 1), 1.25)); font-weight: {preset === p.id ? 650 : 500}; fill: {preset === p.id ? 'var(--ink-1)' : 'var(--ink-3)'}"
        >
          {p.label}
        </text>
      {/if}
    {/each}
    <!-- knob: moved with a transform, grown with a scale, so neither re-lays out the SVG -->
    <g transform="translate({knob.x} {knob.y})" pointer-events="none">
      <circle r="8" fill="var(--surface-raised)" stroke="var(--usage-hi)" stroke-width="2" class="knob" class:grab={dragging} />
      <circle r="3" fill="var(--usage)" />
    </g>
    <!-- centre readout -->
    <text x={cx} y={cy - r * 0.34} text-anchor="middle" pointer-events="none" style="font-size: calc(15px * min(var(--fs, 1), 1.25)); font-weight: 650; fill: var(--ink-1)">{caption}</text>
    <text x={cx} y={cy - r * 0.34 + 18} text-anchor="middle" pointer-events="none" style="font-size: calc(11.5px * min(var(--fs, 1), 1.25)); fill: var(--ink-3)">{sub}</text>
  </svg>

  <div class="mt-1 dial-presets">
    <Segmented
      size="sm"
      label="{label} presets"
      options={PRESETS.map((p) => [p.id, p.label] as const)}
      fit
      value={preset}
      onchange={(id) => {
        value = PRESETS.find((p) => p.id === id)!.at;
        onchange?.(value);
      }}
    />
  </div>
</div>

<style>
  .dial-presets :global(.seg-sm .opt) { padding-inline: 5px; font-size: calc(10px * var(--fs)); }
  .dial-presets { max-width: 100%; }
  .knob {
    transition: transform var(--dur-2) var(--ease-out);
  }
  .knob.grab {
    transform: scale(1.16);
  }
  /* No box around the whole dial; keyboard focus shows as a ring on the knob instead. */
  svg:focus-visible {
    outline: none;
  }
  svg:focus-visible .knob {
    stroke: var(--focus);
    stroke-width: 3.5;
  }
</style>
