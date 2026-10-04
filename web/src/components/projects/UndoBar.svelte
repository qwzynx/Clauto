<script lang="ts">
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Icon from '../Icon.svelte';
  import { dur } from '../../lib/motion.svelte.ts';

  // A toast-shaped "x paused · Undo" bar. The shared toast store has no action button yet,
  // so the Projects list shows this one itself. Lives 6s; hovering or focusing holds it.
  // It sits above the toast stack (Toasts publishes its height as --toasts-h), so the two never overlap.
  let { message, onundo, onclose }: { message: string; onundo: () => void; onclose: () => void } = $props();

  let timer: ReturnType<typeof setTimeout> | null = null;
  function arm() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(onclose, 6000);
  }
  function hold() {
    if (timer) clearTimeout(timer);
    timer = null;
  }
  $effect(() => {
    message;
    arm();
    return hold;
  });
</script>

<div class="undo" role="status" transition:fly={{ y: 12, duration: dur(220), easing: cubicOut }} onpointerenter={hold} onpointerleave={arm} onfocusin={hold} onfocusout={arm}>
  <span class="ico"><Icon name="circle-check" size={18} /></span>
  <span class="msg">{message}</span>
  <button type="button" class="btn btn-ghost btn-sm" onclick={onundo}><Icon name="undo" size={15} />Undo</button>
  <button type="button" class="btn btn-ghost btn-icon btn-xs" aria-label="Dismiss" onclick={onclose}><Icon name="close" size={16} /></button>
</div>

<style>
  .undo {
    position: fixed;
    z-index: 59;
    left: 12px;
    right: 12px;
    bottom: calc(var(--tabbar-h, 0px) + 12px + env(safe-area-inset-bottom) + var(--toasts-h, 0px));
    transition: bottom var(--dur-3) var(--ease-out);
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: 360px;
    margin-inline: auto;
    padding: 8px 8px 8px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--surface-raised);
    box-shadow: var(--e2);
    font-size: calc(14px * var(--fs, 1));
  }
  @media (min-width: 768px) {
    .undo {
      left: auto;
      right: 24px;
      bottom: calc(24px + var(--toasts-h, 0px));
      margin-inline: 0;
      width: 360px;
    }
  }
  .ico {
    display: inline-flex;
    color: var(--good-ink);
  }
  .msg {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    font-weight: 550;
  }
</style>
