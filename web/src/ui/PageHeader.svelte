<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../components/Icon.svelte';

  // Page title block: optional back link, h1 (focus target after navigation), subtitle, actions.
  // On a phone the actions go under the title, as they are; `actionsOnPhone` changes that:
  //   inline: they stay on the title's line, at its end (one compact action: an Add button, a count);
  //   fill:   they take the full width under the title, each control stretched (filters).
  let {
    title,
    subtitle = undefined,
    back = undefined,
    actions = undefined,
    actionsOnPhone = 'wrap',
    id = 'page-title',
  }: {
    title: string;
    subtitle?: string;
    back?: { href: string; label: string };
    actions?: Snippet;
    actionsOnPhone?: 'wrap' | 'inline' | 'fill';
    id?: string;
  } = $props();
</script>

<div class="pghead phone-{actionsOnPhone}" class:has-back={!!back}>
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
    transition: color var(--dur-2);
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
    text-wrap: pretty;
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
    /* The title and its action share the first line; the subtitle runs the full width under both. */
    .phone-inline {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: 'title acts' 'sub sub';
      align-items: center;
      gap: 4px 12px;
    }
    .phone-inline.has-back {
      grid-template-areas: 'back back' 'title acts' 'sub sub';
    }
    .phone-inline .pg-main {
      display: contents;
    }
    .phone-inline .pg-back {
      grid-area: back;
      justify-self: start;
    }
    .phone-inline h1 {
      grid-area: title;
    }
    .phone-inline .pg-sub {
      grid-area: sub;
      margin-top: 0;
    }
    .phone-inline .pg-actions {
      grid-area: acts;
      flex-wrap: nowrap;
    }
    /* Filters: the full width, every control stretched to share it. */
    .phone-fill .pg-actions {
      flex: 1 1 100%;
    }
    .phone-fill .pg-actions > :global(*) {
      flex: 1 1 auto;
    }
    .phone-fill .pg-actions > :global(.seg) {
      display: grid;
      flex-basis: 100%;
    }
  }
</style>
