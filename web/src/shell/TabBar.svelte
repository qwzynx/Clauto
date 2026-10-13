<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { NAV, activeIndex } from './nav.ts';
  import { runsBusy, totalReady } from './status.svelte.ts';
  import { hasUnseenEvents } from './seen.svelte.ts';
  import { route } from '../lib/router.svelte.ts';

  // Bottom navigation: five destinations under the thumb. Edge to edge on a phone; a floating dock on a touch tablet
  // (`floating`). A pill slides behind the current icon. It slides away while a text field has focus (see the :global rule).
  let { floating = false }: { floating?: boolean } = $props();

  const idx = $derived(activeIndex(route.parts[0]));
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

<nav class="tabbar" class:floating class:settled aria-label="Main" style="--idx: {Math.max(0, idx)}">
  <div class="track">
    <span class="pill-col" class:off={idx < 0} aria-hidden="true"><span class="pill"></span></span>
    {#each NAV as item, i (item.id)}
      {@const active = i === idx}
      <a href={item.href} class="tab" class:active aria-current={active ? 'page' : undefined}>
        <span class="ico">
          {#key active}<span class="glyph" class:bounce={active && settled}><Icon name={item.icon} size={22} /></span>{/key}
          <span class="badge-pos">
            {#if item.id === 'history' && unseen}
              <span class="newdot" role="img" aria-label="New board activity"></span>
            {:else if item.id === 'runs' && busy}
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
  .tabbar {
    position: fixed;
    inset: auto 0 0 0;
    z-index: 40;
    height: calc(58px + env(safe-area-inset-bottom));
    padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    background: var(--glass-nav);
    -webkit-backdrop-filter: var(--glass-blur) saturate(1.4);
    backdrop-filter: var(--glass-blur) saturate(1.4);
    border-top: 1px solid var(--line-subtle);
    transition: transform var(--dur-4) var(--ease-sheet);
    /* Its own layer in a page change (styles/motion.css). */
    view-transition-name: tabbar;
  }
  /* A touch tablet: a dock floating over the page, clear of the edges. */
  .tabbar.floating {
    left: 50%;
    right: auto;
    bottom: calc(14px + env(safe-area-inset-bottom));
    width: min(500px, calc(100vw - 48px));
    height: 62px;
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: 22px;
    background: var(--glass-raised);
    box-shadow: var(--e3);
    transform: translateX(-50%);
  }
  .track {
    position: relative;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    height: 100%;
  }
  /* One column wide, moved by transform: the pill glides from tab to tab with a little overshoot. */
  .pill-col {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 20%;
    display: flex;
    justify-content: center;
    padding-top: 6px;
    transform: translateX(calc(var(--idx) * 100%));
    pointer-events: none;
    transition: opacity var(--dur-2);
  }
  .settled .pill-col {
    transition:
      transform 440ms var(--ease-spring),
      opacity var(--dur-2);
  }
  .pill-col.off {
    opacity: 0;
  }
  .pill {
    width: 56px;
    height: 30px;
    border-radius: var(--r-full);
    background: var(--usage-wash);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--usage) 22%, transparent);
  }
  .floating .pill-col {
    padding-top: 7px;
  }
  .tab {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: 3px;
    min-width: 0;
    padding-top: 9px;
    color: var(--ink-3);
    transition: color var(--dur-2);
  }
  .floating .tab {
    padding-top: 10px;
  }
  .tab.active {
    color: var(--usage-ink);
  }
  .tab:active .glyph {
    transform: scale(0.88);
  }
  .tab:focus-visible {
    outline-offset: -4px;
    border-radius: var(--r-lg);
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
    left: 15px;
    display: inline-flex;
  }
  .newdot {
    width: 8px;
    height: 8px;
    margin-top: 2px;
    border-radius: 999px;
    background: var(--usage);
    box-shadow: 0 0 0 2px var(--surface-1);
    animation: pop-in var(--dur-3) var(--ease-spring);
  }
  .lbl {
    /* five equal columns: the labels follow the text size only up to 120% */
    font-size: calc(11px * min(var(--fs, 1), 1.2));
    line-height: calc(13px * min(var(--fs, 1), 1.2));
    font-weight: 550;
    transition: font-weight var(--dur-2);
  }
  .tab.active .lbl {
    font-weight: 650;
    color: var(--ink-1);
  }
  @media (pointer: coarse) {
    :global(body:has(:is(textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='range'])):focus)) .tabbar {
      transform: translateY(110%);
    }
    :global(body:has(:is(textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='range'])):focus)) .tabbar.floating {
      transform: translate(-50%, calc(100% + 24px));
    }
  }
  @media (forced-colors: active) {
    .pill {
      border: 2px solid Highlight;
    }
  }
</style>
