<script lang="ts">
  import type { ReviewSummaryItem } from '../../../../shared/types.ts';
  let { items, compact = false }: { items: ReviewSummaryItem[]; compact?: boolean } = $props();
  function sentence(text: string) {
    const clean = text.replace(/\s+/g, ' ').trim();
    return compact && clean.length > 280 ? `${clean.slice(0, 277).trimEnd()}…` : clean;
  }
</script>

<ul class="summary-list">
  {#each items as item}
    <li><strong>{item.title}</strong>{#if item.summary && item.summary !== item.title}<p>{sentence(item.summary)}</p>{/if}</li>
  {/each}
</ul>

<style>
  .summary-list { display: flex; flex-direction: column; gap: 10px; padding-left: 18px; margin: 0; list-style: disc; }
  li { font-size: calc(13px * var(--fs, 1)); line-height: 1.5; overflow-wrap: anywhere; }
  strong { font-weight: 550; color: var(--ink-1); }
  p { margin: 2px 0 0; color: var(--ink-2); }
</style>
