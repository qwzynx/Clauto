<script lang="ts" generics="T extends string">
  // Pill switch with a thumb that slides to the chosen option. Options share one width.
  let {
    options,
    value = $bindable(),
    label,
    onchange,
  }: { options: readonly (readonly [T, string])[]; value: T; label: string; onchange?: (v: T) => void } = $props();
  const index = $derived(Math.max(0, options.findIndex(([k]) => k === value)));
</script>

<div class="relative inline-grid auto-cols-fr grid-flow-col rounded-full border border-line bg-surface-2 p-0.5 text-xs" role="group" aria-label={label}>
  <span
    class="absolute top-0.5 bottom-0.5 left-0.5 rounded-full border border-line bg-surface shadow-sm transition-transform duration-300 ease-[var(--ease-spring)]"
    style="width: calc((100% - 4px) / {options.length}); transform: translateX({index * 100}%)"
    aria-hidden="true"
  ></span>
  {#each options as [k, l] (k)}
    <button
      type="button"
      class="relative h-7 rounded-full px-3 font-medium whitespace-nowrap transition-colors {value === k ? 'text-ink' : 'text-ink-3 hover:text-ink-2'}"
      aria-pressed={value === k}
      onclick={() => {
        value = k;
        onchange?.(k);
      }}>{l}</button
    >
  {/each}
</div>
