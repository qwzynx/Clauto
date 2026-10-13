<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import Keys from './Keys.svelte';
  import StatusCluster from './StatusCluster.svelte';
  import TopNav from './TopNav.svelte';
  import { app, ui } from '../lib/store.svelte.ts';
  import { route } from '../lib/router.svelte.ts';
  import { layout, media } from '../lib/media.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { newPrompt, shell, toggleNav } from '../lib/commands.svelte.ts';
  import { pageTitle } from './pagetitle.svelte.ts';
  import { keyLabels } from '../lib/shortcuts.svelte.ts';

  let { statusEl = $bindable<HTMLButtonElement | undefined>(undefined) }: { statusEl?: HTMLButtonElement } = $props();

  const onDash = $derived(route.parts.length === 0);
  const now = $derived(new Date(app.now));
  const greeting = $derived.by(() => {
    const h = now.getHours();
    return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  });
  const dateLong = $derived(now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }));
  const dateShort = $derived(now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }));
  // The dashboard's Now panel carries the status itself while it is on screen.
  const statusHidden = $derived(onDash && ui.nowVisible);
  const showTitle = $derived(!onDash && !pageTitle.visible && !!pageTitle.text);

  let scrolled = $state(false);
  $effect(() => {
    const on = () => (scrolled = window.scrollY > 4);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  });
</script>

<header class="top" class:scrolled class:with-nav={layout.topnav}>
  <div class="left">
    <button class="btn btn-ghost btn-icon menu-btn" type="button" onclick={toggleNav} aria-label="Open navigation" aria-expanded={shell.overlay} aria-controls="sidebar-navigation">
      <Icon name="menu" size={22} />
    </button>

    <div class="title" aria-hidden={!onDash}>
      {#if onDash}
        <span class="greet">{greeting}</span>
        <span class="date"><span class="dot-sep">·</span> <span class="long">{dateLong}</span><span class="short">{dateShort}</span></span>
      {:else}
        <span class="ttl" class:show={showTitle}>{pageTitle.text}</span>
      {/if}
    </div>
  </div>

  {#if layout.topnav}<TopNav />{/if}

  <div class="right">
    {#if media.phone && !onDash}
      <button class="btn btn-ghost btn-icon compose" type="button" onclick={() => void newPrompt()} aria-label="New prompt">
        <Icon name="pencil" size={18} />
      </button>
    {/if}
    <div class="status" class:hidden={statusHidden} inert={statusHidden}>
      <StatusCluster compact={media.phone} bind:el={statusEl} />
    </div>
    {#if !media.phone}
      <button class="btn btn-ghost palette-btn" type="button" onclick={() => (ui.paletteOpen = true)} aria-label="Search and commands" use:tooltip={`Search and commands · ${keyLabels('mod+k').join(' ')}`}>
        <Icon name="search" size={16} /><Keys keys="mod+k" />
      </button>
    {/if}
  </div>
</header>

<style>
  .top {
    position: sticky;
    top: 0;
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 10px;
    height: var(--topbar-h);
    padding: env(safe-area-inset-top) var(--gutter) 0;
    background: var(--glass-bg);
    -webkit-backdrop-filter: var(--glass-blur) saturate(1.4);
    backdrop-filter: var(--glass-blur) saturate(1.4);
    border-bottom: 1px solid transparent;
    transition:
      box-shadow var(--dur-4) var(--ease-out),
      border-color var(--dur-4) var(--ease-out);
    /* Its own layer in a page change (styles/motion.css). */
    view-transition-name: topbar;
  }
  /* Settles onto the page at the top; once content scrolls under it, a hairline and a soft shadow lift it off. */
  .top.scrolled {
    border-bottom-color: var(--line-subtle);
    box-shadow: 0 8px 24px -16px rgb(0 0 0 / 0.35);
  }
  /* With the destinations in the bar: they sit in the middle. The status on the right never shrinks under them;
     when it needs more than half the room that is left, the title side gives way (it truncates) and the nav moves over. */
  .top.with-nav {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(max-content, 1fr);
    gap: 16px;
  }
  .with-nav .right {
    justify-self: end;
  }
  .left {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .menu-btn {
    display: inline-flex;
    flex-shrink: 0;
    margin-left: -4px;
  }
  .menu-btn :global(svg) {
    transition: transform var(--dur-3) var(--ease-spring);
  }
  .menu-btn[aria-expanded='true'] :global(svg) {
    transform: rotate(90deg) scale(0.92);
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .greet {
    font-size: calc(12px * var(--fs, 1));
    font-weight: 550;
    letter-spacing: -0.01em;
  }
  .date {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .short {
    display: none;
  }
  .ttl {
    display: inline-block;
    font-size: calc(14px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
    opacity: 0;
    transform: translateY(4px);
    transition:
      opacity var(--dur-3) var(--ease-out),
      transform var(--dur-3) var(--ease-out);
  }
  .ttl.show {
    opacity: 1;
    transform: none;
  }
  .right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .status {
    transition:
      opacity var(--dur-3) var(--ease-out),
      transform var(--dur-3) var(--ease-out),
      visibility 0s;
  }
  .status.hidden {
    opacity: 0;
    transform: translateY(4px);
    visibility: hidden;
    transition:
      opacity var(--dur-3) var(--ease-out),
      transform var(--dur-3) var(--ease-out),
      visibility 0s var(--dur-3);
  }
  .palette-btn {
    gap: 8px;
    padding: 0 10px;
    color: var(--ink-3);
  }
  /* Beside the nav on a window under 1440px the search button is its icon alone (the tooltip names the shortcut),
     which leaves the status room to keep the nav centered. */
  @media (max-width: 1439.98px) {
    .with-nav .palette-btn {
      width: 36px;
      padding: 0;
    }
    .with-nav .palette-btn :global(.keys) {
      display: none;
    }
  }
  @media (max-width: 767.98px) {
    .top {
      --gutter: max(16px, env(safe-area-inset-left));
      gap: 8px;
    }
    .left {
      gap: 8px;
    }
    .title {
      display: flex;
      flex-direction: column;
      justify-content: center;
      line-height: calc(17px * var(--fs, 1));
    }
    .greet {
      font-size: calc(14.5px * var(--fs, 1));
    }
    .dot-sep,
    .long {
      display: none;
    }
    .short {
      display: inline;
    }
    .date {
      font-size: calc(12px * var(--fs, 1));
    }
    .compose {
      width: 44px;
      height: 44px;
    }
    .menu-btn {
      align-items: center;
      justify-content: center;
      width: 44px;
      height: 44px;
      padding: 0;
    }
  }
</style>
