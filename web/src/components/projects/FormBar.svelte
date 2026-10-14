<script lang="ts">
  import { untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { dur } from '../../lib/motion.svelte.ts';
  import { shortcut } from '../../lib/shortcuts.svelte.ts';
  import Spinner from '../../ui/Spinner.svelte';
  import Kbd from '../../ui/Kbd.svelte';

  // The sticky bar of the project form, looking like the shared SaveBar:
  //  new:  always visible, [Cancel] [Add project] (disabled until valid)
  //  edit: visible while dirty, "Unsaved changes · N" [Discard] [Save changes]
  // (The shared SaveBar registers its shortcut inside an effect without untrack, which loops; see
  // foundationRequests. This one registers it safely.)
  let {
    mode,
    valid = true,
    visible = true,
    count = undefined,
    saving = false,
    onsave,
    onback,
    hint = 'Name, folder and board are required.',
    maxWidth = undefined,
  }: {
    mode: 'new' | 'edit';
    valid?: boolean;
    visible?: boolean;
    count?: number;
    saving?: boolean;
    onsave: () => void;
    onback: () => void;
    hint?: string;
    /** As wide as the form it saves, when that is narrower than the page. */
    maxWidth?: string;
  } = $props();

  const isNew = $derived(mode === 'new');

  $effect(() => {
    if (!visible) return;
    return untrack(() =>
      shortcut({ keys: 'mod+s', allowInInput: true, label: 'Save changes', group: 'Forms', run: () => (isNew ? valid : true) && !saving && onsave() }),
    );
  });
</script>

{#if visible}
  <div class="bar" style:max-width={maxWidth} role="region" aria-label={isNew ? 'Add project' : 'Unsaved changes'} transition:fly={{ y: 24, duration: dur(320), easing: cubicOut }}>
    <div class="inner">
      <span class="msg" class:plain={isNew}>
        {#if isNew}{valid ? 'Ready to add' : hint}
        {:else}<span class="dot"></span>Unsaved changes{#if count}<span class="tabular cnt"> · {count}</span>{/if}{/if}
      </span>
      <div class="acts">
        <button type="button" class="btn btn-ghost" onclick={onback} disabled={saving}>{isNew ? 'Cancel' : 'Discard'}</button>
        <button type="button" class="btn btn-primary" onclick={onsave} disabled={(isNew && !valid) || saving} aria-busy={saving || undefined}>
          {#if saving}<Spinner size={16} />{/if}{isNew ? 'Add project' : 'Save changes'}
          <Kbd keys={['mod', 's']} />
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .bar {
    position: sticky;
    bottom: calc(max(var(--tabbar-h, 0px), env(safe-area-inset-bottom)) + 12px);
    z-index: 20;
    margin-top: 16px;
  }
  .inner {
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
  .msg {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: calc(14px * var(--fs, 1));
    font-weight: 550;
  }
  .msg.plain {
    font-weight: 450;
    color: var(--ink-2);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--warning);
  }
  .cnt {
    color: var(--ink-3);
  }
  .acts {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
</style>
