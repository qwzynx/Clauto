<script lang="ts">
  import { flip } from 'svelte/animate';
  import type { AppState } from '../../../shared/types.ts';
  import Panel from '../ui/Panel.svelte';
  import PanelHeader from '../ui/PanelHeader.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import EventRow from './EventRow.svelte';
  import Icon from './Icon.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { dur } from '../lib/motion.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { plural } from '../lib/format.ts';

  let { s, class: cls = '', style = undefined }: { s: AppState; class?: string; style?: string } = $props();

  // Recent board moves; a row that arrives after the page rendered slides in (only the newest washes).
  const events = $derived(app.recentEvents.slice(0, media.lg ? 10 : 5));
  let seen = new Set<number>(app.recentEvents.map((e) => e.id));
  let freshId = $state<number | null>(null);
  let list = $state<HTMLElement>();
  let unseen = $state(0);
  // Scroll affordances: the list is only a scroll area when it overflows (≥1024); fade the bottom edge while more is below.
  let scrollable = $state(false);
  let more = $state(false);
  function measure() {
    if (!list) return;
    scrollable = list.scrollHeight - list.clientHeight > 2;
    more = scrollable && list.scrollHeight - list.scrollTop - list.clientHeight > 4;
  }
  $effect(() => {
    if (!list) return;
    void events.length;
    const ro = new ResizeObserver(measure);
    ro.observe(list);
    if (list.firstElementChild) ro.observe(list.firstElementChild);
    measure();
    return () => ro.disconnect();
  });

  $effect(() => {
    const incoming = events.filter((e) => !seen.has(e.id));
    if (!incoming.length) return;
    for (const e of app.recentEvents) seen.add(e.id);
    // Rows that were only just fetched (history seed) are old news: no arrival effect for them.
    const live = incoming.filter((e) => Date.now() - e.ts < 30_000);
    if (!live.length) return;
    freshId = live[0].id;
    if (list && list.scrollTop > 40) unseen += live.length;
  });
  function toTop() {
    list?.scrollTo({ top: 0 });
    unseen = 0;
  }
  function onScroll() {
    if ((list?.scrollTop ?? 0) < 8) unseen = 0;
    measure();
  }
</script>

<Panel label="Activity" class="activity-panel {cls}" style={style}>
  <PanelHeader title="Activity">
    {#snippet actions()}
      <a href="#/history?view=runs" class="link link-nav chipl" use:tooltip={'prompts and tasks today'}>{plural(s.stats.runsToday, 'run')} today</a>
      <a href="#/history" class="link link-nav chipl">History</a>
    {/snippet}
  </PanelHeader>

  <div class="body">
    {#if events.length === 0}
      <EmptyState compact icon="board" title="No activity yet" />
    {:else}
      <!-- A scrollable region must be focusable so keyboard users can scroll it. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div
        class="scroll"
        class:more
        bind:this={list}
        onscroll={onScroll}
        role="region"
        aria-label="Recent activity"
        tabindex={scrollable ? 0 : undefined}
      >
        <ul class="list">
          {#each events as e (e.id)}
            <li class="item" animate:flip={{ duration: dur(260) }}>
              <EventRow event={e} fresh={e.id === freshId} />
            </li>
          {/each}
        </ul>
      </div>
      {#if unseen > 0}
        <button type="button" class="newpill" onclick={toTop}><Icon name="arrow-up" size={14} />{unseen} new</button>
      {/if}
    {/if}
  </div>
</Panel>

<style>
  :global(.activity-panel) {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .chipl {
    padding: 0 6px;
    font-size: calc(13px * var(--fs, 1));
    white-space: nowrap;
  }
  .body {
    position: relative;
    flex: 1;
    min-height: 0;
    min-width: 0;
  }
  .list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .item {
    min-width: 0;
    padding: 10px 0;
    border-top: 1px solid var(--line-subtle);
  }
  .item:first-child {
    border-top: 0;
    padding-top: 2px;
  }
  @media (min-width: 1024px) {
    /* beside the prompt: the list scrolls inside the row height the prompt sets */
    .body {
      min-height: 150px;
    }
    .scroll {
      position: absolute;
      inset: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      margin-right: -8px;
      padding-right: 8px;
      border-radius: var(--r-sm);
    }
    .scroll.more {
      -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 40px), transparent);
      mask-image: linear-gradient(to bottom, #000 calc(100% - 40px), transparent);
    }
    .scroll:focus-visible {
      outline-offset: -2px;
    }
  }
  .newpill {
    position: absolute;
    left: 50%;
    top: 4px;
    z-index: 2;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: var(--ctl-sm);
    padding: 0 14px;
    border-radius: 999px;
    background: var(--ink-1);
    color: var(--ink-inverse);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
    box-shadow: var(--e2);
    transform: translateX(-50%);
    animation: fade-in var(--dur-3) var(--ease-out);
  }
</style>
