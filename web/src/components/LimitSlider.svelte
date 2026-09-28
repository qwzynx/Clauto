<script lang="ts">
  import { providerColor, providerName, pct } from '../lib/format.ts';

  let {
    value = $bindable(50),
    label,
    hint = '',
    markers = [],
  }: { value: number; label: string; hint?: string; markers?: { provider: string; used: number | null }[] } = $props();

  let track: HTMLDivElement;
  let dragging = $state(false);

  function set(e: PointerEvent) {
    const box = track.getBoundingClientRect();
    value = Math.round(Math.min(100, Math.max(1, ((e.clientX - box.left) / box.width) * 100)));
  }
  function key(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') value = Math.min(100, value + step);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') value = Math.max(1, value - step);
    else return;
    e.preventDefault();
  }
</script>

<div class="py-2">
  <div class="flex items-baseline justify-between gap-4">
    <div>
      <div class="text-sm font-medium">{label}</div>
      {#if hint}<div class="mt-0.5 text-[13px] text-ink-3">{hint}</div>{/if}
    </div>
    <div class="tabular text-2xl font-semibold tracking-tight">{value}%</div>
  </div>
  <div
    bind:this={track}
    class="relative mt-4 h-9 touch-none select-none {dragging ? 'cursor-grabbing' : 'cursor-pointer'}"
    role="slider"
    tabindex="0"
    aria-label={label}
    aria-valuemin={1}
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
    <!-- where each provider is right now -->
    {#each markers.filter((m) => m.used !== null) as m}
      <div class="absolute top-0 flex -translate-x-1/2 flex-col items-center" style="left: {Math.min(100, m.used!)}%" title="{providerName(m.provider)} now at {pct(m.used)}">
        <div class="h-2.5 w-0.5 rounded" style="background: {providerColor(m.provider)}"></div>
      </div>
    {/each}
    <div class="absolute top-1.5 h-6 w-6 -translate-x-1/2 rounded-full border-2 border-ink bg-surface shadow transition-transform {dragging ? 'scale-110' : ''}" style="left: {value}%"></div>
  </div>
  {#if markers.some((m) => m.used !== null)}
    <div class="mt-1 flex flex-wrap gap-3 text-xs text-ink-3">
      {#each markers.filter((m) => m.used !== null) as m}
        <span class="flex items-center gap-1.5"><span class="h-2.5 w-0.5 rounded" style="background: {providerColor(m.provider)}"></span>{providerName(m.provider)} now {pct(m.used)}</span>
      {/each}
    </div>
  {/if}
</div>
