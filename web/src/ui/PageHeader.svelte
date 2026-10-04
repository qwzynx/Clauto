<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../components/Icon.svelte';

  // Page title block: optional back link, h1 (focus target after navigation), subtitle, actions.
  let {
    title,
    subtitle = undefined,
    back = undefined,
    actions = undefined,
    id = 'page-title',
  }: {
    title: string;
    subtitle?: string;
    back?: { href: string; label: string };
    actions?: Snippet;
    id?: string;
  } = $props();
</script>

<div class="pghead">
  <div class="pg-main">
    {#if back}
      <a class="pg-back" href={back.href}><Icon name="chevron-left" size={14} />{back.label}</a>
    {/if}
    <h1 {id} tabindex="-1" class="t-title">{title}</h1>
    {#if subtitle}<p class="pg-sub">{subtitle}</p>{/if}
  </div>
  {#if actions}<div class="pg-actions">{@render actions()}</div>{/if}
</div>

<style>
  .pghead {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px 16px;
    margin-bottom: 20px;
  }
  .pg-main {
    min-width: 0;
    flex: 1 1 320px;
  }
  h1 {
    outline: none;
    overflow-wrap: anywhere;
  }
  h1:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
    border-radius: 4px;
  }
  .pg-back {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    margin-bottom: 4px;
    margin-left: -3px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
    border-radius: 4px;
  }
  .pg-back:hover {
    color: var(--ink-1);
  }
  .pg-sub {
    margin-top: 4px;
    max-width: var(--prose);
    overflow-wrap: anywhere; /* a long folder path in the subtitle must wrap, not widen the page */
    font-size: calc(14px * var(--fs, 1));
    color: var(--ink-2);
  }
  .pg-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  @media (max-width: 767.98px) {
    .pghead {
      margin-bottom: 16px;
    }
  }
</style>
