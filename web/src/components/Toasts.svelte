<script lang="ts">
  import { fly, scale } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { app, dismiss, pauseToast, resumeToast, type Toast } from '../lib/store.svelte.ts';
  import { dur } from '../lib/motion.svelte.ts';
  import { copyText } from '../lib/clipboard.ts';
  import Icon from './Icon.svelte';

  // Newest on top, at most 3. Bottom-right on desktop, full width above the tab bar on phones.
  // Lifetime 5s (errors 9s) held while hovered or focused; toasts never take focus.
  const icon = { info: 'circle-check', warn: 'alert', error: 'circle-x' } as const;
  const shown = $derived(app.toasts.slice(-3).reverse());
  let copied = $state<number | null>(null);

  async function copy(t: Toast) {
    if (await copyText(`${t.title}${t.body ? `\n${t.body}` : ''}`)) {
      copied = t.id;
      setTimeout(() => (copied = null), 1500);
    }
  }
</script>

<div class="toasts" aria-live="polite">
  {#each shown as t (t.id)}
    <div
      class="toast toast-{t.level}"
      role={t.level === 'error' ? 'alert' : 'status'}
      onpointerenter={() => pauseToast(t.id)}
      onpointerleave={() => resumeToast(t.id)}
      onfocusin={() => pauseToast(t.id)}
      onfocusout={() => resumeToast(t.id)}
      in:fly={{ y: 12, duration: dur(220), easing: cubicOut }}
      out:scale={{ start: 0.98, duration: dur(160), opacity: 0 }}
    >
      <span class="ticon"><Icon name={icon[t.level]} size={18} /></span>
      <div class="tbody">
        <div class="ttitle">{t.title}</div>
        {#if t.body}<div class="ttext">{t.body}</div>{/if}
        {#if t.level === 'error'}
          <div class="tactions">
            <button type="button" class="tact" onclick={() => copy(t)}>{copied === t.id ? 'Copied' : 'Copy'}</button>
          </div>
        {/if}
      </div>
      <button type="button" class="btn btn-ghost btn-icon btn-xs tclose" onclick={() => dismiss(t.id)} aria-label="Dismiss"><Icon name="close" size={16} /></button>
      <span class="life" class:paused={t.paused} style="animation-duration: {t.ttl}ms" aria-hidden="true"></span>
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    right: 12px;
    left: 12px;
    bottom: calc(var(--tabbar-h, 0px) + 12px + env(safe-area-inset-bottom));
    z-index: 60;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    pointer-events: none;
  }
  @media (min-width: 768px) {
    .toasts {
      left: auto;
      right: 24px;
      bottom: 24px;
      width: 360px;
    }
  }
  .toast {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px 8px 12px 14px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--surface-raised);
    box-shadow: var(--e2);
    pointer-events: auto;
  }
  .ticon {
    display: inline-flex;
    margin-top: 1px;
  }
  .toast-info .ticon {
    color: var(--good-ink);
  }
  .toast-warn .ticon {
    color: var(--warning-ink);
  }
  .toast-error .ticon {
    color: var(--critical-ink);
  }
  .tbody {
    flex: 1;
    min-width: 0;
  }
  .ttitle {
    font-size: 14px;
    line-height: 20px;
    font-weight: 600;
  }
  .ttext {
    margin-top: 2px;
    font-size: 13px;
    line-height: 19px;
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .tactions {
    display: flex;
    gap: 12px;
    margin-top: 6px;
  }
  .tact {
    font-size: 13px;
    font-weight: 550;
    color: var(--usage-ink);
  }
  .tact:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .tclose {
    margin: -4px 0 -4px;
    color: var(--ink-3);
  }
  .life {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
    background: var(--line-strong);
    transform-origin: left center;
    animation: lifetime linear forwards;
  }
  .life.paused {
    animation-play-state: paused;
  }
  @media (prefers-reduced-motion: reduce) {
    .life {
      display: none;
    }
  }
</style>
