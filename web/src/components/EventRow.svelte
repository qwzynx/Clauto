<script lang="ts">
  import type { BoardEvent } from '../../../shared/types.ts';
  import Icon from './Icon.svelte';
  import LaneChip from './LaneChip.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { ago, dateTime, pct } from '../lib/format.ts';

  let { event, compact = false }: { event: BoardEvent; compact?: boolean } = $props();
</script>

<div class="flex gap-3">
  <span
    class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line {event.actor === 'ai' ? 'bg-surface-2' : 'bg-surface'}"
    title={event.actor === 'ai' ? 'Moved by Clauto' : 'Moved by you'}
  >
    <Icon name={event.actor === 'ai' ? 'sparkle' : 'user'} size={14} />
  </span>
  <div class="min-w-0 flex-1">
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span class="truncate text-sm font-medium" title={event.title}>{event.title}</span>
    </div>
    <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
      <LaneChip lane={event.fromLane} />
      <Icon name="arrow" size={13} />
      <LaneChip lane={event.toLane} />
      {#if event.usagePct}<span class="tabular ml-1">· {pct(event.usagePct)}</span>{/if}
      {#if event.projectName && !compact}<span>· {event.projectName}</span>{/if}
      <span title={dateTime(event.ts)}>· {ago(event.ts, app.now)}</span>
    </div>
    {#if event.note && !compact}
      <p class="mt-1.5 text-[13px] break-words text-ink-2">{event.note}</p>
    {/if}
  </div>
</div>
