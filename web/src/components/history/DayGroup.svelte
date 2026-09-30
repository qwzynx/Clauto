<script lang="ts">
  import { flip } from 'svelte/animate';
  import type { BoardEvent } from '../../../../shared/types.ts';
  import { dur } from '../../lib/motion.svelte.ts';
  import EventRow from '../EventRow.svelte';
  import SectionHeading from '../../ui/SectionHeading.svelte';

  // One day of card moves: a sticky "WEDNESDAY, SEP 30 · 3" heading over a panel of EventRows.
  let { day, items, fresh }: { day: string; items: BoardEvent[]; fresh: Record<number, true> } = $props();
</script>

<section aria-label={day}>
  <SectionHeading title={`${day} · ${items.length}`} sticky />
  <div class="panel panel-flush list">
    {#each items as e (e.id)}
      <div class="hrow" animate:flip={{ duration: dur(260) }}>
        <EventRow event={e} fresh={!!fresh[e.id]} />
      </div>
    {/each}
  </div>
</section>

<style>
  .list {
    overflow: hidden;
  }
  .hrow {
    padding: 12px 16px;
    border-top: 1px solid var(--line-subtle);
  }
  .hrow:first-child {
    border-top: 0;
  }
  /* the arrive wash covers the whole row, not just the content box */
  .hrow :global(.ev.arrive::after) {
    inset: -12px -16px;
    border-radius: 0;
  }
</style>
