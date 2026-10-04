<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import BrandMark from './BrandMark.svelte';

  // One empty-state geometry everywhere. icon="brand" shows the Clauto mark.
  let {
    icon = 'info',
    title,
    description = undefined,
    action = undefined,
    compact = false,
    tone = 'neutral',
  }: { icon?: string; title: string; description?: string; action?: Snippet; compact?: boolean; tone?: 'neutral' | 'critical' } = $props();
</script>

<div class="empty" class:compact role={tone === 'critical' ? 'alert' : undefined}>
  <span class="empty-icon" class:critical={tone === 'critical'}>
    {#if icon === 'brand'}<BrandMark size={24} />{:else}<Icon name={icon} size={20} />{/if}
  </span>
  <p class="empty-title">{title}</p>
  {#if description}<p class="empty-desc">{description}</p>{/if}
  {#if action}<div class="empty-action">{@render action()}</div>{/if}
</div>

<style>
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 32px 16px;
  }
  .empty.compact {
    padding: 16px 12px;
  }
  .empty-icon {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    margin-bottom: 12px;
    border-radius: 999px;
    background: var(--surface-2);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
    color: var(--ink-3);
  }
  .empty-icon.critical {
    background: var(--critical-wash);
    color: var(--critical-ink);
    box-shadow: none;
  }
  .compact .empty-icon {
    width: 32px;
    height: 32px;
    margin-bottom: 8px;
  }
  .empty-title {
    font-size: calc(15px * var(--fs, 1));
    line-height: calc(22px * var(--fs, 1));
    font-weight: 600;
  }
  .empty-desc {
    max-width: 44ch;
    margin-top: 4px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .empty-action {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 16px;
  }
  .compact .empty-action {
    margin-top: 12px;
  }
</style>
