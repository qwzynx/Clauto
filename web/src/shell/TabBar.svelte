<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { dockList, activeIndex } from './nav.ts';
  import { simple } from '../lib/store.svelte.ts';
  import { runsBusy, totalReady } from './status.svelte.ts';
  import { hasUnseenEvents } from './seen.svelte.ts';
  import { route } from '../lib/router.svelte.ts';

  // Bottom navigation for phones and touch tablets: one big pill floating over the page, clear of the screen's edges
  // (and of the phone's home indicator), holding a smaller pill per destination. A pill slides to the current page;
  // a fainter one shows under a pointer that can hover. `wide`: a tablet, where it is narrower than the screen and
  // centered. It slides away while a text field has focus (see the :global rule), so it never sits on the keyboard.
  let { wide = false }: { wide?: boolean } = $props();

  const dock = $derived(dockList(simple()));
  const idx = $derived(activeIndex(route.parts[0], dock));
  const busy = $derived(runsBusy());
  const ready = $derived(totalReady());
  const unseen = $derived(hasUnseenEvents());
  // The pill appears in place on the first paint, and only slides after that.
  let settled = $state(false);
  $effect(() => {
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => (settled = true)));
    return () => cancelAnimationFrame(raf);
  });
</script>

<nav class="tabbar" class:wide class:settled aria-label="Main" style="--idx: {Math.max(0, idx)}">
  <div class="track">
    <span class="pill-col" class:off={idx < 0} aria-hidden="true"><span class="pill"></span></span>
    {#each dock as item, i (item.id)}
      {@const active = i === idx}
      <a href={item.href} class="tab" class:active aria-current={active ? 'page' : undefined}>
        <span class="ico">
          {#key active}<span class="glyph" class:bounce={active && settled}><Icon name={item.icon} size={21} /></span>{/key}
          <span class="badge-pos">
            {#if item.id === 'history' && unseen}
              <span class="newdot" role="img" aria-label="New board activity"></span>
            {:else if item.id === 'history' && busy}
              <Spinner size={12} label="A run is in progress" />
            {:else if item.id === 'projects' && ready > 0}
              <span class="badge badge-usage tabular" aria-label="{ready} ready to push">{ready}</span>
            {/if}
          </span>
        </span>
        <span class="lbl">{item.short}</span>
      </a>
    {/each}
  </div>
</nav>

<style>
  /* The big pill. --tabbar-gap (AppShell) is how far it floats above the bottom edge. */
  .tabbar {
    position: fixed;
    left: calc(10px + env(safe-area-inset-left));
    right: calc(10px + env(safe-area-inset-right));
    bottom: var(--tabbar-gap, 12px);
    z-index: 40;
    height: var(--tabbar-size, 64px);
    padding: 5px;
    border: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
    border-radius: var(--r-full);
    background: var(--glass-raised);
    -webkit-backdrop-filter: var(--glass-blur) saturate(1.5);
    backdrop-filter: var(--glass-blur) saturate(1.5);
    box-shadow:
      inset 0 1px 0 var(--highlight),
      0 10px 30px -10px rgb(0 0 0 / 0.45),
      0 2px 6px rgb(0 0 0 / 0.12);
    transition: transform var(--dur-4) var(--ease-sheet);
    /* Its own layer in a page change (styles/motion.css). */
    view-transition-name: tabbar;
  }
  /* A tablet: narrower than the screen, in the middle. */
  .tabbar.wide {
    left: 50%;
    right: auto;
    width: min(460px, calc(100vw - 48px));
    transform: translateX(-50%);
  }
  .track {
    position: relative;
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    height: 100%;
  }
  /* The current page's pill: one column wide, moved by transform, so it glides from tab to tab with a little overshoot. */
  .pill-col {
    position: absolute;
    inset: 0 auto 0 0;
    width: 20%;
    padding: 0 2px;
    transform: translateX(calc(var(--idx) * 100%));
    pointer-events: none;
    transition: opacity var(--dur-2);
  }
  .settled .pill-col {
    transition:
      transform 460ms var(--ease-spring),
      opacity var(--dur-2);
  }
  .pill-col.off {
    opacity: 0;
  }
  .pill {
    display: block;
    height: 100%;
    border-radius: var(--r-full);
    background: linear-gradient(180deg, color-mix(in srgb, var(--usage) 20%, var(--surface-raised)), color-mix(in srgb, var(--usage) 12%, var(--surface-raised)));
    box-shadow:
      inset 0 1px 0 var(--highlight),
      inset 0 0 0 1px color-mix(in srgb, var(--usage) 30%, transparent),
      0 2px 8px -3px color-mix(in srgb, var(--usage) 45%, transparent);
  }
  /* Each destination is a smaller pill of its own: a faint one shows under a hovering pointer and while pressed. */
  .tab {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-width: 0;
    margin: 0 2px;
    border-radius: var(--r-full);
    color: var(--ink-3);
    transition:
      color var(--dur-2),
      background-color var(--dur-2);
  }
  @media (hover: hover) {
    .tab:not(.active):hover {
      background: var(--hover);
      color: var(--ink-1);
    }
  }
  .tab:not(.active):active {
    background: var(--pressed);
  }
  .tab.active {
    color: var(--usage-ink);
  }
  .tab:active .glyph {
    transform: scale(0.88);
  }
  .tab:focus-visible {
    outline-offset: -2px;
  }
  .ico {
    position: relative;
    display: inline-flex;
  }
  .glyph {
    display: inline-flex;
    transition: transform var(--dur-2) var(--ease-out);
  }
  /* The tab just chosen: its icon gives one small hop. */
  .glyph.bounce {
    animation: tab-hop 420ms var(--ease-spring);
  }
  @keyframes tab-hop {
    0% {
      transform: scale(0.82);
    }
    60% {
      transform: scale(1.08);
    }
  }
  .badge-pos {
    position: absolute;
    top: -4px;
    left: 14px;
    display: inline-flex;
  }
  .newdot {
    width: 8px;
    height: 8px;
    margin-top: 2px;
    border-radius: 999px;
    background: var(--usage);
    box-shadow: 0 0 0 2px var(--surface-raised);
    animation: pop-in var(--dur-3) var(--ease-spring);
  }
  @media (max-height: 500px) {
    .tabbar {
      padding: 4px;
    }
    .tabbar.wide {
      width: min(560px, calc(100vw - 48px));
    }
    .tab {
      flex-direction: row;
      gap: 6px;
    }
    .glyph :global(svg) {
      width: 19px;
      height: 19px;
    }
  }
  .lbl {
    /* five equal columns: the labels follow the text size only up to 120% */
    font-size: calc(10.5px * min(var(--fs, 1), 1.2));
    line-height: calc(13px * min(var(--fs, 1), 1.2));
    font-weight: 550;
    white-space: nowrap;
  }
  .tab.active .lbl {
    font-weight: 650;
  }
  @media (max-height: 500px) {
    .lbl {
      font-size: calc(12px * min(var(--fs, 1), 1.2));
    }
  }
  @media (pointer: coarse) {
    :global(body:has(:is(textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='range'])):focus)) .tabbar {
      transform: translateY(calc(100% + 24px + env(safe-area-inset-bottom)));
    }
    :global(body:has(:is(textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='range'])):focus)) .tabbar.wide {
      transform: translate(-50%, calc(100% + 24px + env(safe-area-inset-bottom)));
    }
  }
  @media (forced-colors: active) {
    .tabbar {
      border: 1px solid CanvasText;
    }
    .pill {
      border: 2px solid Highlight;
    }
  }
</style>
