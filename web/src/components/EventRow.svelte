<script lang="ts">
  import type { BoardEvent } from '../../../shared/types.ts';
  import Icon from './Icon.svelte';
  import LaneChip from './LaneChip.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { ago, dateTime, modelName, pct } from '../lib/format.ts';

  // One card move: who moved it, the title, from → to lanes, usage, the models and effort, project, when, and the note.
  // compact: no models, project or note (for tight lists). fresh: it just arrived (slide in + blue wash).
  let { event, compact = false, fresh = false }: { event: BoardEvent; compact?: boolean; fresh?: boolean } = $props();

  // "Opus 5.5 91%, Haiku 4.5 9% · high effort": each model's share of the task's spend.
  // Before anything was spent (picked up), just the model and effort it was given.
  const ran = $derived.by(() => {
    const models = event.split?.length
      ? event.split.map((s) => `${modelName(s.model)} ${pct(s.pct, 0)}`).join(', ')
      : event.model ? modelName(event.model) : '';
    return models && event.effort ? `${models} · ${event.effort} effort` : models;
  });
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
        <span class="to"><Icon name="arrow" size={12} /><span class="sr-only">to</span></span>
        <LaneChip lane={event.toLane} />
      </span>
      {#if event.usagePct}<span class="tabular" title="Share of the usage limit the task used">{pct(event.usagePct)} used</span>{/if}
      {#if ran && !compact}
        <span class="ran tabular" title={event.split?.length ? "Each model's share of the task, by what it spent" : 'Model and effort'}>{ran}</span>
      {/if}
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
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 500;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
    margin-top: 4px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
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
  .ran {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .proj {
    max-width: 16em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note {
    margin-top: 6px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
</style>
