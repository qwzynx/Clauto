<script lang="ts">
  import { motion } from '../../lib/motion.svelte.ts';

  // Settings section index. >=1024: a sticky column with a sliding 3px bar. Below: a sticky, scrolling chip strip.
  let {
    items,
    active,
    onselect,
  }: {
    items: readonly { id: string; label: string; group?: string }[];
    active: string;
    onselect: (id: string) => void;
  } = $props();

  let list: HTMLUListElement;
  let bar = $state({ y: 0, h: 0 });

  function measure(center: boolean) {
    const el = list?.querySelector<HTMLElement>(`[data-id="${active}"]`);
    if (!el) return;
    bar = { y: el.offsetTop, h: el.offsetHeight };
    if (center && list.scrollWidth > list.clientWidth + 1) {
      const left = el.offsetLeft - (list.clientWidth - el.offsetWidth) / 2;
      list.scrollTo({ left, behavior: motion.reduced ? 'auto' : 'smooth' });
    }
  }
  $effect(() => {
    void active;
    void items;
    measure(true);
  });

  function click(e: MouseEvent, id: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onselect(id);
  }
</script>

<svelte:window onresize={() => measure(false)} />

<nav class="snav" aria-label="Settings sections">
  <ul bind:this={list}>
    <li class="ind-li" aria-hidden="true"><span class="ind" style="height: {bar.h}px; transform: translateY({bar.y}px)"></span></li>
    {#each items as it, i (it.id)}
      {#if it.group && it.group !== items[i - 1]?.group}<li class="grp" aria-hidden="true">{it.group}</li>{/if}
      <li>
        <a href="#/settings/{it.id}" data-id={it.id} aria-current={active === it.id ? 'location' : undefined} onclick={(e) => click(e, it.id)}>{it.label}</a>
      </li>
    {/each}
  </ul>
</nav>

<style>
  .snav {
    position: sticky;
    top: var(--topbar-h, 64px);
    z-index: 6;
    margin-inline: -4px;
    padding: 8px 4px;
    background: var(--glass-nav);
    backdrop-filter: var(--glass-blur);
    min-width: 0;
  }
  ul {
    position: relative;
    display: flex;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
    overflow-x: auto;
    scrollbar-width: none;
  }
  ul::-webkit-scrollbar {
    display: none;
  }
  li {
    flex: none;
  }
  .ind-li {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .ind {
    display: none;
  }
  /* Group names head the column on a wide window; the chip strip below that goes without them. */
  .grp {
    display: none;
  }
  a {
    display: inline-flex;
    align-items: center;
    min-height: var(--ctl-sm);
    padding: 0 14px;
    border-radius: var(--r-full);
    border: 1px solid var(--line);
    background: var(--surface-1);
    color: var(--ink-2);
    font-size: calc(13px * var(--fs, 1));
    font-weight: 500;
    white-space: nowrap;
    text-decoration: none;
    transition:
      background-color var(--dur-2),
      border-color var(--dur-2),
      color var(--dur-2);
  }
  a:hover {
    border-color: var(--line-strong);
    color: var(--ink-1);
  }
  a[aria-current='location'] {
    background: var(--ink-1);
    border-color: var(--ink-1);
    color: var(--ink-inverse);
  }
  a:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  @media (pointer: coarse) {
    a {
      min-height: 40px;
    }
  }
  @media (min-width: 1024px) {
    .snav {
      top: calc(var(--topbar-h, 64px) + 16px);
      align-self: start;
      margin: 0;
      padding: 0;
      background: none;
      backdrop-filter: none;
    }
    ul {
      flex-direction: column;
      gap: 2px;
      overflow: visible;
      padding-left: 0;
    }
    .grp {
      display: block;
      padding: 14px 12px 4px;
      font-size: calc(11px * var(--fs, 1));
      font-weight: 650;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--ink-3);
    }
    .ind-li + .grp {
      padding-top: 0;
    }
    .ind {
      display: none;
      position: absolute;
      left: 0;
      top: 0;
      width: 3px;
      border-radius: 2px;
      background: var(--usage);
      transition:
        transform var(--dur-3) var(--ease-out),
        height var(--dur-3) var(--ease-out);
    }
    a {
      height: auto;
      min-height: 34px;
      padding: 6px 12px 6px 16px;
      border: 0;
      border-radius: var(--r-md);
      background: none;
      font-size: calc(14px * var(--fs, 1));
    }
    a:hover {
      background: var(--hover);
    }
    a[aria-current='location'] {
      background: var(--surface-3);
      color: var(--ink-1);
      font-weight: 600;
    }
  }
</style>
