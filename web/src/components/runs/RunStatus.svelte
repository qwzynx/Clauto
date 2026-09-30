<script lang="ts">
  import type { RunStatus } from '../../../../shared/types.ts';
  import Spinner from '../../ui/Spinner.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';

  // The leading glyph of a run: the working C while running, else a dot (done good, error critical, killed off).
  let { status, size = 16 }: { status: RunStatus; size?: number } = $props();
  const tone = $derived(({ running: 'working', done: 'good', error: 'critical', killed: 'off' } as const)[status]);
</script>

<span class="rs" title={status} style="width: {size}px; height: {size}px">
  {#if status === 'running'}<Spinner {size} label="running" />{:else}<StatusDot {tone} size="md" label={status} />{/if}
</span>

<style>
  .rs {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
  }
</style>
