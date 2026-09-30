<script lang="ts">
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { dur } from '../lib/motion.svelte.ts';
  import { shortcut } from '../lib/shortcuts.svelte.ts';
  import Spinner from './Spinner.svelte';
  import Kbd from './Kbd.svelte';

  // Sticky "Unsaved changes" bar for forms. ⌘/Ctrl+S saves while it is visible.
  let {
    visible,
    count = undefined,
    saving = false,
    onsave,
    ondiscard,
    saveLabel = 'Save',
    message = 'Unsaved changes',
  }: {
    visible: boolean;
    count?: number;
    saving?: boolean;
    onsave: () => void;
    ondiscard: () => void;
    saveLabel?: string;
    message?: string;
  } = $props();

  $effect(() => {
    if (!visible) return;
    return shortcut({ keys: 'mod+s', allowInInput: true, label: 'Save changes', group: 'Forms', run: () => !saving && onsave() });
  });
</script>

{#if visible}
  <div class="savebar" role="region" aria-label="Unsaved changes" transition:fly={{ y: 24, duration: dur(320), easing: cubicOut }}>
    <div class="sb-inner">
      <span class="sb-msg">
        <span class="sb-dot"></span>{message}{#if count}<span class="tabular text-ink-3"> · {count}</span>{/if}
      </span>
      <div class="sb-actions">
        <button type="button" class="btn btn-ghost" onclick={ondiscard} disabled={saving}>Discard</button>
        <button type="button" class="btn btn-primary" onclick={onsave} disabled={saving} aria-busy={saving || undefined}>
          {#if saving}<Spinner size={16} />{/if}{saveLabel}
          <Kbd keys={['mod', 's']} />
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .savebar {
    position: sticky;
    bottom: calc(var(--tabbar-h, 0px) + 12px);
    z-index: 20;
    margin-top: 16px;
  }
  .sb-inner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 10px 12px 10px 16px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: color-mix(in srgb, var(--surface-raised) 92%, transparent);
    backdrop-filter: blur(12px);
    box-shadow: var(--e2);
  }
  .sb-msg {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    font-weight: 550;
  }
  .sb-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--warning);
  }
  .sb-actions {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
</style>
