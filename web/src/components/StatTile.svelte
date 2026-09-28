<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import Icon from './Icon.svelte';

  let { label, value, hint = '', icon = '', tint = 'var(--ink-2)', children }: { label: string; value: string; hint?: string; icon?: string; tint?: string; children?: Snippet } = $props();

  // Numbers count up to their value; anything else ("–") is shown as is.
  const parsed = $derived(/^(\d+(?:\.\d+)?)(.*)$/.exec(value));
  const decimals = $derived(parsed?.[1].split('.')[1]?.length ?? 0);
  const tween = new Tween(0, { duration: 900, easing: cubicOut });
  $effect(() => {
    if (parsed) tween.target = Number(parsed[1]);
  });
  const shown = $derived(parsed ? tween.current.toFixed(decimals) + parsed[2] : value);
</script>

<div class="card card-hover flex h-full min-w-0 flex-col gap-3 p-4 sm:p-5">
  <div class="flex items-center justify-between gap-2">
    <div class="label truncate">{label}</div>
    {#if icon}<span class="badge-icon hidden h-7 w-7 rounded-[9px] sm:inline-flex" style="--tint: {tint}"><Icon name={icon} size={15} /></span>{/if}
  </div>
  <div class="tabular text-[30px] leading-none font-semibold tracking-tight">{shown}</div>
  {#if children}{@render children()}{:else if hint}<div class="truncate text-xs text-ink-3" title={hint}>{hint}</div>{/if}
</div>
