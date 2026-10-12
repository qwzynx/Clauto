<script lang="ts">
  import type { ReviewSummaryItem } from '../../../../shared/types.ts';
  import { plural } from '../../lib/format.ts';
  // Titles only: what the AI wrote about its work stays in the run's details.
  let { items, limit = 8 }: { items: ReviewSummaryItem[]; limit?: number } = $props();
  const titles = $derived([...new Set(items.map((i) => i.title.trim()).filter(Boolean))]);
</script>

<ul class="summary-list">
  {#each titles.slice(0, limit) as title}<li>{title}</li>{/each}
  {#if titles.length > limit}<li class="more">and {plural(titles.length - limit, 'more change')}</li>{/if}
</ul>

<style>
  .summary-list { display: flex; flex-direction: column; gap: 4px; padding-left: 18px; margin: 0; list-style: disc; }
  li { font-size: calc(13px * var(--fs, 1)); line-height: 1.5; overflow-wrap: anywhere; color: var(--ink-1); }
  .more { list-style: none; color: var(--ink-3); }
</style>
