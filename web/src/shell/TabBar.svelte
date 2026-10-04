<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { NAV, activeIndex } from './nav.ts';
  import { runsBusy, totalReady } from './status.svelte.ts';
  import { hasUnseenEvents } from './seen.svelte.ts';
  import { route } from '../lib/router.svelte.ts';

  // Phone navigation: five destinations. It slides away while a text field has focus (see the :global rule).
  const idx = $derived(activeIndex(route.parts[0]));
  const busy = $derived(runsBusy());
  const ready = $derived(totalReady());
  const unseen = $derived(hasUnseenEvents());
</script>

<nav class="tabbar" aria-label="Main" style="--idx: {idx}">
  <span class="bar" class:off={idx < 0} aria-hidden="true"></span>
  {#each NAV as item (item.id)}
    {@const active = route.parts[0] === item.match || (!route.parts[0] && item.match === '')}
    <a href={item.href} class="tab" class:active aria-current={active ? 'page' : undefined}>
      <span class="ico">
        <Icon name={item.icon} size={22} />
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
</nav>

<style>
  .tabbar {
    position: fixed;
    inset: auto 0 0 0;
    z-index: 40;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    height: calc(56px + env(safe-area-inset-bottom));
    padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    background: var(--surface-1);
    border-top: 1px solid var(--line);
    transition: transform var(--dur-4) var(--ease-out);
  }
  .bar {
    position: absolute;
    top: -1px;
    left: env(safe-area-inset-left);
    width: calc((100% - env(safe-area-inset-left) - env(safe-area-inset-right)) / 5);
    height: 3px;
    display: flex;
    justify-content: center;
    transform: translateX(calc(var(--idx) * 100%));
    transition:
      transform 260ms var(--ease-in-out),
      opacity var(--dur-2);
    pointer-events: none;
  }
  .bar::after {
    content: '';
    width: 28px;
    height: 3px;
    border-radius: 0 0 3px 3px;
    background: var(--focus);
  }
  .bar.off {
    opacity: 0;
  }
  .tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-width: 0;
    color: var(--ink-3);
    transition: color var(--dur-2);
  }
  .tab.active {
    color: var(--ink-1);
  }
  .ico {
    position: relative;
    display: inline-flex;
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
    box-shadow: 0 0 0 2px var(--surface-1);
    animation: pop-in var(--dur-3) var(--ease-spring);
  }
  .lbl {
    /* five equal columns: the labels follow the text size only up to 120% */
    font-size: calc(11px * min(var(--fs, 1), 1.2));
    line-height: calc(13px * min(var(--fs, 1), 1.2));
    font-weight: 550;
  }
  @media (pointer: coarse) {
    :global(body:has(:is(textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='range'])):focus)) .tabbar {
      transform: translateY(100%);
    }
  }
</style>
