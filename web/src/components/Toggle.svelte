<script lang="ts">
  let { checked = $bindable(false), label, hint = '', disabled = false, onchange }: { checked: boolean; label: string; hint?: string; disabled?: boolean; onchange?: (v: boolean) => void } = $props();
</script>

<label class="flex cursor-pointer items-start justify-between gap-4 py-2.5" class:opacity-50={disabled}>
  <span class="min-w-0">
    <span class="block text-sm font-medium">{label}</span>
    {#if hint}<span class="mt-0.5 block text-[13px] text-ink-3">{hint}</span>{/if}
  </span>
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    {disabled}
    class="relative mt-0.5 h-6 w-10 shrink-0 rounded-full shadow-inner transition-colors duration-300 {checked ? 'bg-accent' : 'bg-surface-3'}"
    onclick={() => {
      checked = !checked;
      onchange?.(checked);
    }}
  >
    <span class="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-surface shadow-md transition-transform duration-300 ease-[var(--ease-spring)] {checked ? 'translate-x-4' : ''}"></span>
  </button>
</label>
