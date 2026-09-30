<script lang="ts">
  import { pct } from '../lib/format.ts';

  let {
    value = $bindable(50),
    label,
    hint = '',
    current = null,
    min = 1,
    compact = false,
  }: { value: number; label: string; hint?: string; current?: number | null; min?: number; compact?: boolean } = $props();

  let track: HTMLDivElement;
  let dragging = $state(false);

  function set(e: PointerEvent) {
    const box = track.getBoundingClientRect();
    value = Math.round(Math.min(100, Math.max(min, ((e.clientX - box.left) / box.width) * 100)));
  }
  function key(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') value = Math.min(100, value + step);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') value = Math.max(min, value - step);
    else return;
    e.preventDefault();
  }
</script>

<div class={compact ? 'py-1' : 'py-2'}>
  <div class="flex items-baseline justify-between gap-4">
    <div>
      <div class="text-sm font-medium">{label}</div>
      {#if hint}<div class="mt-0.5 text-[13px] text-ink-3">{hint}</div>{/if}
    </div>
    <div class="tabular font-semibold tracking-tight {compact ? 'text-base' : 'text-2xl'}">{value}%</div>
  </div>
  <div
    bind:this={track}
    class="relative h-9 touch-none select-none {compact ? 'mt-1' : 'mt-4'} {dragging ? 'cursor-grabbing' : 'cursor-pointer'}"
    role="slider"
    tabindex="0"
    aria-label={label}
    aria-valuemin={min}
    aria-valuemax={100}
    aria-valuenow={value}
    onpointerdown={(e) => {
      dragging = true;
      track.setPointerCapture(e.pointerId);
      set(e);
    }}
    onpointermove={(e) => dragging && set(e)}
    onpointerup={() => (dragging = false)}
    onkeydown={key}
  >
    <div class="absolute top-3.5 right-0 left-0 h-2 rounded-full bg-surface-3"></div>
    <div class="absolute top-3.5 left-0 h-2 rounded-full bg-ink/80" style="width: {value}%"></div>
    <!-- where usage is right now -->
    {#if current !== null}
      <div class="absolute top-0 flex -translate-x-1/2 flex-col items-center" style="left: {Math.min(100, current)}%" title="Now at {pct(current)}">
        <div class="h-2.5 w-0.5 rounded" style="background: var(--series-1)"></div>
      </div>
    {/if}
    <div class="absolute top-1.5 h-6 w-6 -translate-x-1/2 rounded-full border-2 border-ink bg-surface shadow transition-transform {dragging ? 'scale-110' : ''}" style="left: {value}%"></div>
  </div>
  {#if current !== null}
    <div class="mt-1 flex flex-wrap gap-3 text-xs text-ink-3">
      <span class="flex items-center gap-1.5"><span class="h-2.5 w-0.5 rounded" style="background: var(--series-1)"></span>Now {pct(current)}</span>
    </div>
  {/if}
</div>
