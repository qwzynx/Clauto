<script lang="ts">
  import type { Snippet } from 'svelte';
  import { media } from '../lib/media.svelte.ts';
  import { route } from '../lib/router.svelte.ts';
  import Dialog from './Dialog.svelte';

  // A surface anchored to a trigger. Top layer (popover="manual"), placed from the anchor's rect at
  // open, flips when out of room. Closes on outside pointerdown, Esc and route change.
  // sheetOnPhone: below 768px it is a bottom sheet instead (give it a `title`).
  let {
    open = $bindable(false),
    anchor,
    placement = 'bottom-start',
    width = undefined,
    sheetOnPhone = false,
    title = '',
    label = undefined,
    onclose = undefined,
    children,
  }: {
    open: boolean;
    anchor: HTMLElement | null | undefined;
    placement?: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';
    width?: number;
    sheetOnPhone?: boolean;
    title?: string;
    label?: string;
    onclose?: () => void;
    children: Snippet;
  } = $props();

  const asSheet = $derived(sheetOnPhone && media.phone);
  let el: HTMLDivElement | undefined = $state();
  let pos = $state({ x: 0, y: 0, up: false, end: false });

  function place() {
    if (!el || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    const gap = 6;
    let up = placement.startsWith('top');
    if (!up && a.bottom + gap + b.height > innerHeight - 8 && a.top - gap - b.height > 8) up = true;
    else if (up && a.top - gap - b.height < 8 && a.bottom + gap + b.height < innerHeight - 8) up = false;
    const end = placement.endsWith('end');
    let x = end ? a.right - b.width : a.left;
    x = Math.max(8, Math.min(innerWidth - b.width - 8, x));
    const y = up ? a.top - gap - b.height : a.bottom + gap;
    pos = { x: Math.round(x), y: Math.round(Math.max(8, y)), up, end };
  }

  function close(refocus = false) {
    if (!open) return;
    open = false;
    onclose?.();
    if (refocus) anchor?.focus({ preventScroll: true });
  }

  $effect(() => {
    if (asSheet || !el) return;
    if (!open) {
      if (el.matches(':popover-open')) el.hidePopover();
      return;
    }
    el.showPopover();
    place();
    const first = el.querySelector<HTMLElement>('[role=menuitem]:not([aria-disabled=true]),[role=option],[role=menuitemradio],input,button,[tabindex="0"]');
    (first ?? el).focus({ preventScroll: true });
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (el?.contains(t) || anchor?.contains(t)) return;
      close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(true);
      }
    };
    const re = () => place();
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', re);
    window.addEventListener('scroll', re, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', re);
      window.removeEventListener('scroll', re, true);
    };
  });

  // Navigating away closes it.
  let lastPath = route.path;
  $effect(() => {
    if (route.path !== lastPath) {
      lastPath = route.path;
      close();
    }
  });
</script>

{#if asSheet}
  <Dialog bind:open title={title || label || 'Menu'} sheet="always" {onclose}>{@render children()}</Dialog>
{:else}
  <div
    bind:this={el}
    popover="manual"
    class="pop"
    class:up={pos.up}
    class:end={pos.end}
    role="dialog"
    aria-label={label ?? title ?? undefined}
    tabindex="-1"
    style="left: {pos.x}px; top: {pos.y}px;{width ? ` width: ${width}px;` : ''}"
  >
    {#if open}{@render children()}{/if}
  </div>
{/if}

<style>
  .pop {
    position: fixed;
    inset: auto;
    margin: 0;
    min-width: 220px;
    max-width: calc(100vw - 16px);
    max-height: 60dvh;
    overflow: auto;
    padding: 4px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--surface-raised);
    color: var(--ink-1);
    box-shadow: var(--e2);
    outline: none;
    transform-origin: top left;
  }
  .pop.end {
    transform-origin: top right;
  }
  .pop.up {
    transform-origin: bottom left;
  }
  .pop.up.end {
    transform-origin: bottom right;
  }
  .pop:popover-open {
    animation: pop-open 160ms var(--ease-out);
  }
  @media (forced-colors: active) {
    .pop {
      border: 1px solid CanvasText;
    }
  }
</style>
