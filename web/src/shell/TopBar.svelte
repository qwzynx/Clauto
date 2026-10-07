<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import BrandMark from '../ui/BrandMark.svelte';
  import Keys from './Keys.svelte';
  import StatusCluster from './StatusCluster.svelte';
  import { app, ui } from '../lib/store.svelte.ts';
  import { route } from '../lib/router.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { newPrompt, shell } from '../lib/commands.svelte.ts';
  import { pageTitle } from './pagetitle.svelte.ts';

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

<header class="top" class:scrolled>
  {#if media.phone}
    <button class="mark" type="button" onclick={() => (shell.overlay = true)} aria-label="Open navigation" aria-expanded={shell.overlay}>
      <BrandMark size={30} />
    </button>
  {/if}

  <div class="title" aria-hidden={!onDash}>
    {#if onDash}
      <span class="greet">{greeting}</span>
      <span class="date"><span class="dot-sep">·</span> <span class="long">{dateLong}</span><span class="short">{dateShort}</span></span>
    {:else}
      <span class="ttl" class:show={showTitle}>{pageTitle.text}</span>
    {/if}
  </div>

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
      <button class="btn btn-ghost palette-btn" type="button" onclick={() => (ui.paletteOpen = true)} aria-label="Search and commands" use:tooltip={'Search and commands'}>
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
    background: var(--bg);
    border-bottom: 1px solid var(--line-subtle);
    transition:
      box-shadow var(--dur-3),
      border-color var(--dur-3);
  }
  @media (min-width: 768px) {
    .top {
      background: var(--glass-bg);
      -webkit-backdrop-filter: var(--glass-blur);
      backdrop-filter: var(--glass-blur);
    }
  }
  .top.scrolled {
    border-bottom-color: var(--line-subtle);
    box-shadow: var(--e2);
  }
  .mark {
    display: inline-flex;
    flex-shrink: 0;
    margin-left: -4px;
    padding: 2px;
    border-radius: var(--r-md);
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
  @media (max-width: 767.98px) {
    .top {
      --gutter: max(16px, env(safe-area-inset-left));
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
    /* The phone's menu button: a 44px target around the 30px mark. */
    .mark {
      align-items: center;
      justify-content: center;
      width: 44px;
      height: 44px;
      padding: 0;
    }
  }
</style>
