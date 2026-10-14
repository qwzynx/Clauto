<script lang="ts">
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { dur } from '../lib/motion.svelte.ts';
  import { shortcut } from '../lib/shortcuts.svelte.ts';
  import Icon from '../components/Icon.svelte';
  import Spinner from './Spinner.svelte';
  import Kbd from './Kbd.svelte';

  // Sticky "Unsaved changes" bar for forms. ⌘/Ctrl+S saves while it is visible.
  //   blocked: why the form can't be saved yet (a field is invalid). Save is off; `onfix` offers to jump to the field.
  //   error:   why the last save failed (the server said no). Save stays on, to try again.
  let {
    visible,
    count = undefined,
    saving = false,
    onsave,
    ondiscard,
    saveLabel = 'Save',
    message = 'Unsaved changes',
    blocked = '',
    error = '',
    onfix = undefined,
  }: {
    visible: boolean;
    count?: number;
    saving?: boolean;
    onsave: () => void;
    ondiscard: () => void;
    saveLabel?: string;
    message?: string;
    blocked?: string;
    error?: string;
    onfix?: () => void;
  } = $props();

  $effect(() => {
    if (!visible) return;
    return shortcut({ keys: 'mod+s', allowInInput: true, label: 'Save changes', group: 'Forms', run: () => !saving && !blocked && onsave() });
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
        <button type="button" class="btn btn-primary" onclick={onsave} disabled={saving || !!blocked} aria-busy={saving || undefined}>
          {#if saving}<Spinner size={16} />{/if}{saveLabel}
          <Kbd keys={['mod', 's']} />
        </button>
      </div>
      {#if blocked || error}
        <p class="sb-note" role={error ? 'alert' : 'status'}>
          <Icon name="alert" size={15} />
          <span>{error ? `Could not save: ${error}` : blocked}</span>
          {#if !error && onfix}<button type="button" class="btn btn-ghost btn-sm" onclick={onfix}>Show me</button>{/if}
        </p>
      {/if}
    </div>
  </div>
{/if}

<style>
  .savebar {
    position: sticky;
    bottom: calc(max(var(--tabbar-h, 0px), env(safe-area-inset-bottom)) + 12px);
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
    background: var(--glass-raised);
    backdrop-filter: var(--glass-blur);
    box-shadow: var(--e2);
  }
  .sb-msg {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: calc(14px * var(--fs, 1));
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
  .sb-note {
    display: flex;
    flex: 1 0 100%;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    margin: 0;
    padding-top: 8px;
    border-top: 1px solid var(--line-subtle);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--critical-ink);
    overflow-wrap: anywhere;
  }
  .sb-note > span {
    flex: 1 1 12rem;
    min-width: 0;
  }
  .sb-note :global(svg) {
    flex-shrink: 0;
  }
</style>
