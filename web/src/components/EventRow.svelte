<script lang="ts">
  import type { BoardEvent } from '../../../shared/types.ts';
  import Icon from './Icon.svelte';
  import LaneChip from './LaneChip.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { ago, dateTime, pct } from '../lib/format.ts';

  // One card move: who moved it, the title, from → to lanes, usage, project, when, and the note.
  // compact: no project and no note (for tight lists). fresh: it just arrived (slide in + blue wash).
  let { event, compact = false, fresh = false }: { event: BoardEvent; compact?: boolean; fresh?: boolean } = $props();
</script>

<div class="ev" class:arrive={fresh}>
  <span class="actor" class:ai={event.actor === 'ai'} title={event.actor === 'ai' ? 'Moved by Clauto' : 'Moved by you'}>
    <Icon name={event.actor === 'ai' ? 'sparkle' : 'user'} size={14} />
    <span class="sr-only">{event.actor === 'ai' ? 'Clauto moved' : 'You moved'}</span>
  </span>
  <div class="main">
    <div class="title" title={event.title}>{event.title}</div>
    <div class="meta">
      <span class="lanes">
        <LaneChip lane={event.fromLane} />
        <span class="to" aria-label="to"><Icon name="arrow" size={12} /></span>
        <LaneChip lane={event.toLane} />
      </span>
      {#if event.usagePct}<span class="tabular">{pct(event.usagePct)}</span>{/if}
      {#if event.projectName && !compact}<span class="proj" title={event.projectName}>{event.projectName}</span>{/if}
      <time class="tabular" datetime={new Date(event.ts).toISOString()} title={dateTime(event.ts)}>{ago(event.ts, app.now)}</time>
    </div>
    {#if event.note && !compact}
      <p class="note">{event.note}</p>
    {/if}
  </div>
</div>

<style>
  .ev {
    display: flex;
    gap: 12px;
    min-width: 0;
    border-radius: var(--r-sm);
  }
  .actor {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    margin-top: 1px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--surface-1);
    color: var(--ink-2);
  }
  .actor.ai {
    background: var(--surface-2);
  }
  .main {
    flex: 1;
    min-width: 0;
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
    line-height: 20px;
    font-weight: 500;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
    margin-top: 4px;
    font-size: 12px;
    line-height: 16px;
    color: var(--ink-3);
  }
  /* Items are separated by spacing only: a text "·" could start a wrapped line. */
  .lanes {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .to {
    display: inline-flex;
    color: var(--ink-3);
  }
  .proj {
    max-width: 16em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note {
    margin-top: 6px;
    font-size: 13px;
    line-height: 19px;
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
</style>
