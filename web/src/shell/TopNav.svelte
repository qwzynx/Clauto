<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { navList, activeIndex } from './nav.ts';
  import { simple } from '../lib/store.svelte.ts';
  import { runsBusy, totalReady } from './status.svelte.ts';
  import { hasUnseenEvents } from './seen.svelte.ts';
  import { route } from '../lib/router.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { a11y } from '../lib/a11y.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';

  // The four destinations in the top bar of a wide window with a mouse: names from 1280px, icons alone below that
  // (and with larger text, which widens everything around them). One highlight slides to the current page;
  // a fainter one follows the pointer across the others.
  const nav = $derived(navList(simple()));
  const idx = $derived(activeIndex(route.parts[0], nav));
  const compact = $derived(!media.desktop || a11y.textSize > 100);
  const busy = $derived(runsBusy());
  const ready = $derived(totalReady());
  const unseen = $derived(hasUnseenEvents());

  let list = $state<HTMLElement>();
  let links = $state<HTMLAnchorElement[]>([]);
  let cur = $state<{ x: number; w: number } | null>(null);
  let hov = $state<{ x: number; w: number } | null>(null);
  let hovering = $state(false);
  // The highlight appears in place on the first paint, and only slides after that.
  let settled = $state(false);

  const box = (el: HTMLElement | undefined) => (el?.offsetWidth ? { x: el.offsetLeft, w: el.offsetWidth } : null);
  $effect(() => {
    const i = idx;
    void compact;
    if (!list) return;
    const measure = () => (cur = i >= 0 ? box(links[i]) : null);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(list);
    const raf = requestAnimationFrame(() => (settled = true));
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  });

  function over(i: number) {
    hov = box(links[i]);
    hovering = i !== idx;
  }
</script>

{#snippet badge(id: string)}
  {#if id === 'history' && unseen}
    <span class="dot" role="img" aria-label="New board activity"></span>
  {:else if id === 'history' && busy}
    <span class="spin"><Spinner size={12} label="A run is in progress" /></span>
  {:else if id === 'projects' && ready > 0}
    <span class="count badge badge-usage tabular" aria-label="{ready} ready to push">{ready}</span>
  {/if}
{/snippet}

<nav class="topnav" class:compact class:settled aria-label="Main" bind:this={list} onpointerleave={() => (hovering = false)}>
  {#if hov}<span class="hv" class:on={hovering} style="transform: translateX({hov.x}px); width: {hov.w}px" aria-hidden="true"></span>{/if}
  {#if cur}<span class="hl" style="transform: translateX({cur.x}px); width: {cur.w}px" aria-hidden="true"></span>{/if}
  {#each nav as item, i (item.id)}
    {@const active = i === idx}
    <a
      bind:this={links[i]}
      href={item.href}
      class="tn"
      class:active
      aria-current={active ? 'page' : undefined}
      aria-label={compact ? item.label : undefined}
      onpointerenter={() => over(i)}
      use:tooltip={compact ? { text: item.label, placement: 'bottom' } : null}
    >
      <span class="ico"><Icon name={item.icon} size={17} />{@render badge(item.id)}</span>
      {#if !compact}<span class="lbl" data-label={item.short}><span>{item.short}</span></span>{/if}
    </a>
  {/each}
</nav>

<style>
  .topnav {
    position: relative;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: var(--r-full);
    background: color-mix(in srgb, var(--surface-2) 72%, transparent);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
  }
  /* The current page: the same raised blue surface as a segmented control's selection. */
  .hl,
  .hv {
    position: absolute;
    top: 3px;
    bottom: 3px;
    left: 0;
    border-radius: var(--r-full);
    pointer-events: none;
  }
  .hl {
    background: linear-gradient(180deg, color-mix(in srgb, var(--usage) 20%, var(--surface-1)), color-mix(in srgb, var(--usage) 11%, var(--surface-1)));
    box-shadow:
      inset 0 1px 0 var(--highlight),
      inset 0 0 0 1px color-mix(in srgb, var(--usage) 32%, transparent),
      0 2px 6px -2px rgb(0 0 0 / 0.18);
  }
  .hv {
    background: var(--hover);
    opacity: 0;
    transition: opacity var(--dur-2) var(--ease-out);
  }
  .hv.on {
    opacity: 1;
  }
  .settled .hl {
    transition:
      transform 420ms var(--ease-spring),
      width 420ms var(--ease-spring);
  }
  .settled .hv {
    transition:
      transform 260ms var(--ease-out),
      width 260ms var(--ease-out),
      opacity var(--dur-2) var(--ease-out);
  }
  .tn {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 30px;
    padding: 0 12px 0 10px;
    border-radius: var(--r-full);
    color: var(--ink-3);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 550;
    white-space: nowrap;
    transition: color var(--dur-2);
  }
  .tn:hover {
    color: var(--ink-1);
  }
  .tn.active {
    color: var(--ink-1);
  }
  /* Bold when current, but always as wide as its bold self (an invisible bold copy holds the width), so the nav
     never changes width from page to page. */
  .lbl {
    display: inline-grid;
  }
  .lbl > span {
    grid-area: 1 / 1;
  }
  .lbl::after {
    content: attr(data-label);
    grid-area: 1 / 1;
    height: 0;
    overflow: hidden;
    visibility: hidden;
    font-weight: 650;
  }
  .tn.active .lbl {
    font-weight: 650;
  }
  .tn:active .ico {
    transform: scale(0.9);
  }
  .tn:focus-visible {
    outline-offset: -1px;
  }
  .compact .tn {
    justify-content: center;
    width: 36px;
    padding: 0;
  }
  .ico {
    position: relative;
    display: inline-flex;
    transition:
      transform var(--dur-2) var(--ease-spring),
      color var(--dur-2);
  }
  .tn.active .ico {
    color: var(--usage-ink);
  }
  .dot {
    position: absolute;
    top: -2px;
    right: -3px;
    width: 7px;
    height: 7px;
    border-radius: var(--r-full);
    background: var(--usage);
    box-shadow: 0 0 0 2px var(--bg);
    animation: pop-in var(--dur-3) var(--ease-spring);
  }
  .spin {
    position: absolute;
    top: -5px;
    right: -7px;
    display: inline-flex;
    border-radius: var(--r-full);
    background: var(--bg);
  }
  .count {
    position: absolute;
    top: -7px;
    left: 10px;
    min-width: 16px;
    min-height: 16px;
    font-size: calc(10px * var(--fs, 1));
    box-shadow: 0 0 0 2px var(--bg);
    animation: pop-in var(--dur-3) var(--ease-spring);
  }
  @media (forced-colors: active) {
    .hl {
      border: 2px solid Highlight;
    }
  }
</style>
