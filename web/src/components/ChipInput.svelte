<script lang="ts">
  import { scale } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import { cubicOut } from 'svelte/easing';
  import { dur } from '../lib/motion.svelte.ts';
  import Icon from './Icon.svelte';

  // Rule list editor: locked defaults (always on), removable custom rules, a text box that adds on
  // Enter / comma / blur, and suggestion chips filtered by what is being typed.
  let {
    value = $bindable([]),
    locked = [],
    suggestions = [],
    placeholder = 'Add…',
    id = undefined,
    label = 'Add a rule',
  }: { value: string[]; locked?: string[]; suggestions?: string[]; placeholder?: string; id?: string; label?: string } = $props();

  let draft = $state('');
  let focused = $state(false);
  const open = $derived(suggestions.filter((s) => !value.includes(s) && !locked.includes(s) && s.toLowerCase().includes(draft.trim().toLowerCase())).slice(0, 6));
  const showSuggestions = $derived((focused || !!draft) && open.length > 0);

  function add(v = draft) {
    const t = v.trim();
    if (t && !value.includes(t) && !locked.includes(t)) value = [...value, t];
    draft = '';
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    } else if (e.key === 'Backspace' && !draft && value.length) value = value.slice(0, -1);
  }
</script>

<div class="ci" class:focused>
  {#if locked.length}
    <ul class="pills" aria-label="Always allowed">
      {#each locked as l (l)}
        <li class="pill locked" title="Always allowed"><Icon name="lock" size={12} /><span class="txt">{l}</span></li>
      {/each}
    </ul>
  {/if}
  <ul class="pills" aria-label="Custom rules">
    {#each value as v (v)}
      <li class="pill" animate:flip={{ duration: dur(200) }} in:scale={{ start: 0.85, duration: dur(160), easing: cubicOut }} out:scale={{ start: 0.85, duration: dur(120) }}>
        <span class="txt">{v}</span>
        <button type="button" class="x" onclick={() => (value = value.filter((x) => x !== v))} aria-label="Remove {v}"><Icon name="close" size={12} /></button>
      </li>
    {/each}
    <li class="entry">
      <input
        {id}
        class="box"
        bind:value={draft}
        onkeydown={key}
        onfocus={() => (focused = true)}
        onblur={() => {
          focused = false;
          add();
        }}
        {placeholder}
        aria-label={label}
        autocapitalize="off"
        autocomplete="off"
        spellcheck="false"
      />
    </li>
  </ul>
  {#if showSuggestions}
    <div class="sugg" role="group" aria-label="Suggestions">
      {#each open as s (s)}
        <button type="button" class="chip mono" onmousedown={(e) => (e.preventDefault(), add(s))} onclick={() => add(s)}><Icon name="plus" size={12} />{s}</button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .ci {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    padding: 8px;
    border: 1px solid var(--line-control);
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .ci:hover {
    border-color: color-mix(in srgb, var(--line-control), var(--ink-1) 30%);
  }
  .ci.focused {
    background: var(--surface-raised);
    border-color: var(--focus);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 22%, transparent);
  }
  .pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 100%;
    min-height: 28px;
    padding: 0 4px 0 9px;
    border-radius: var(--r-xs);
    border: 1px solid var(--line);
    background: var(--surface-raised);
    color: var(--ink-1);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: calc(12px * var(--fs, 1));
  }
  .pill.locked {
    padding-right: 9px;
    border-color: var(--line-subtle);
    background: var(--surface-3);
    color: var(--ink-2);
  }
  .pill.locked :global(svg) {
    flex-shrink: 0;
    color: var(--ink-3);
  }
  .txt {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .x {
    display: inline-grid;
    place-items: center;
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    border-radius: var(--r-xs);
    color: var(--ink-3);
  }
  .x:hover {
    background: var(--critical-wash);
    color: var(--critical-ink);
  }
  .x:focus-visible {
    outline: 2px solid var(--focus);
  }
  .entry {
    flex: 1 1 160px;
    min-width: 0;
  }
  .box {
    width: 100%;
    min-height: 28px;
    padding: 0 4px;
    background: transparent;
    border: 0;
    outline: none;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-1);
  }
  .box::placeholder {
    font-family: inherit;
    color: var(--ink-3);
  }
  .sugg {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding-top: 8px;
    border-top: 1px solid var(--line-subtle);
  }
  .sugg :global(.chip) {
    max-width: 100%;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: calc(12px * var(--fs, 1));
    gap: 4px;
  }
  @media (pointer: coarse) {
    .pill {
      min-height: 36px;
    }
    .x {
      position: relative;
      width: 30px;
      height: 30px;
    }
    /* A 44px target around the 30px button. */
    .x::before {
      content: '';
      position: absolute;
      inset: -7px;
    }
    .box {
      min-height: 36px;
      /* 16px or more: iOS zooms the page on focus below that */
      font-size: max(16px, calc(12.5px * var(--fs, 1)));
    }
  }
</style>
