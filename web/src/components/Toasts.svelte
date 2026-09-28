<script lang="ts">
  import { fly } from 'svelte/transition';
  import { app, dismiss } from '../lib/store.svelte.ts';
  import Icon from './Icon.svelte';

  const icon = { info: 'check', warn: 'alert', error: 'block' } as const;
  const color = { info: 'var(--good)', warn: 'var(--warning)', error: 'var(--critical)' } as const;
</script>

<div class="pointer-events-none fixed right-3 bottom-3 left-3 z-[60] flex flex-col items-end gap-2 sm:left-auto sm:w-96" aria-live="polite">
  {#each app.toasts as t (t.id)}
    <div class="card pointer-events-auto flex w-full items-start gap-3 p-3.5" transition:fly={{ y: 12, duration: 180 }}>
      <span class="mt-0.5" style="color: {color[t.level]}"><Icon name={icon[t.level]} /></span>
      <div class="min-w-0 flex-1">
        <div class="text-sm font-semibold">{t.title}</div>
        {#if t.body}<div class="mt-0.5 text-[13px] break-words text-ink-2">{t.body}</div>{/if}
      </div>
      <button class="text-ink-3 hover:text-ink" onclick={() => dismiss(t.id)} aria-label="Dismiss"><Icon name="close" size={16} /></button>
    </div>
  {/each}
</div>
