<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../components/Icon.svelte';

  // Panel title row: [icon] title · meta … actions. `eyebrow` renders the label style ("CLAUDE USAGE").
  let {
    title,
    icon = undefined,
    eyebrow = false,
    level = 2,
    id = undefined,
    meta = undefined,
    actions = undefined,
    class: cls = '',
  }: {
    title: string;
    icon?: string;
    eyebrow?: boolean;
    level?: 2 | 3 | 4;
    id?: string;
    meta?: Snippet;
    actions?: Snippet;
    class?: string;
  } = $props();
</script>

<header class="ph {cls}">
  {#if icon}<span class="ph-icon"><Icon name={icon} size={16} /></span>{/if}
  <svelte:element this={`h${level}`} {id} class={eyebrow ? 't-label' : 't-section ph-title'}>{title}</svelte:element>
  {#if meta}<div class="ph-meta">{@render meta()}</div>{/if}
  <div class="ph-spacer"></div>
  {#if actions}<div class="ph-actions">{@render actions()}</div>{/if}
</header>

<style>
  .ph {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 8px;
    row-gap: 4px;
    min-height: 32px;
    margin-bottom: 12px;
    min-width: 0;
  }
  .ph-icon {
    display: inline-flex;
    color: var(--ink-3);
  }
  .ph-title {
    min-width: 0;
  }
  .ph-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-3);
  }
  .ph-spacer {
    flex: 1;
  }
  .ph-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-right: -6px;
  }
</style>
