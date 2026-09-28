<script lang="ts">
  import type { Snippet } from 'svelte';
  let { label, value, hint = '', children }: { label: string; value: string; hint?: string; children?: Snippet } = $props();
</script>

<div class="card flex min-w-0 flex-col justify-between gap-2 p-4">
  <div class="label">{label}</div>
  <div class="tabular text-[28px] leading-none font-semibold tracking-tight">{value}</div>
  {#if children}{@render children()}{:else if hint}<div class="truncate text-xs text-ink-3" title={hint}>{hint}</div>{/if}
</div>
