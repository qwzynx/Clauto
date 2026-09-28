<script lang="ts">
  import type { AutopilotStatus } from '../../../shared/types.ts';
  let { status }: { status: AutopilotStatus } = $props();

  const look = $derived(
    {
      off: { dot: 'var(--neutral)', text: 'Autopilot off', pulse: false },
      idle: { dot: 'var(--good)', text: 'Autopilot idle', pulse: false },
      waiting: { dot: 'var(--warning)', text: 'Waiting', pulse: false },
      working: { dot: 'var(--good)', text: 'Working', pulse: true },
      pausing: { dot: 'var(--serious)', text: 'Pausing', pulse: true },
    }[status.mode],
  );
</script>

<a href="#/" class="hidden items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-2 sm:flex" title={status.reason}>
  <span class="relative flex h-2 w-2">
    {#if look.pulse}<span class="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style="background: {look.dot}"></span>{/if}
    <span class="relative inline-flex h-2 w-2 rounded-full" style="background: {look.dot}"></span>
  </span>
  {look.text}
</a>
