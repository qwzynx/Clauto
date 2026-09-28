<script lang="ts">
  let { lane }: { lane: string | null } = $props();
  // Lanes are states: Blocked and Done use the reserved status colors, always next to the lane name.
  const dot = $derived(
    ({ blocked: 'var(--critical)', done: 'var(--good)', testing: 'var(--warning)', doing: 'var(--ink)' } as Record<string, string>)[(lane ?? '').toLowerCase()] ??
      'var(--neutral)',
  );
</script>

<span class="inline-flex h-6 items-center gap-1.5 rounded-md border border-line bg-surface px-2 text-xs font-medium whitespace-nowrap text-ink-2">
  <span class="h-1.5 w-1.5 rounded-full" style="background: {dot}"></span>
  {lane ?? 'new'}
</span>
