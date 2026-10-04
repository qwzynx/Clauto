<script lang="ts">
  import { tick } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import Keys from './Keys.svelte';
  import { ui } from '../lib/store.svelte.ts';
  import { DUR, dur } from '../lib/motion.svelte.ts';
  import { buildCommands, filterCommands, type Command } from '../lib/commands.svelte.ts';

  // ⌘K: a native <dialog> (focus trap, Esc, focus restore) with a combobox input and a listbox of commands.
  let dlg = $state<HTMLDialogElement>();
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLDivElement>();
  let query = $state('');
  let active = $state(0);
  let rendered = $state(false);
  let closing = $state(false);
  let returnTo: HTMLElement | null = null;

  const all = $derived(rendered ? buildCommands(query) : []);
  const results = $derived(filterCommands(all, query));
  const grouped = $derived(!query.trim());
  $effect(() => {
    void query;
    active = 0;
  });

  // Closing plays its exit (the `closing` class) and only then closes the <dialog>, so every way out (Esc, the scrim, ⌘K
  // again, picking a command) fades the same way. With reduced motion dur() is 0 and it closes at once.
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let chosen: Command | null = null;
  $effect(() => {
    if (!dlg) return;
    if (ui.paletteOpen && !dlg.open) {
      returnTo = document.activeElement as HTMLElement | null;
      query = '';
      closing = false;
      rendered = true;
      dlg.showModal();
      tick().then(() => input?.focus());
    } else if (ui.paletteOpen && closing) {
      // Asked to open again while it was still leaving: stay.
      clearTimeout(closeTimer);
      closing = false;
    } else if (!ui.paletteOpen && dlg.open && !closing) {
      closing = true;
      closeTimer = setTimeout(() => dlg?.open && dlg.close(), dur(DUR.d2));
    }
  });
  $effect(() => () => clearTimeout(closeTimer));

  function onNativeClose() {
    clearTimeout(closeTimer);
    closing = false;
    ui.paletteOpen = false;
    rendered = false;
    if (returnTo?.isConnected && (document.activeElement === document.body || !document.activeElement)) returnTo.focus({ preventScroll: true });
    returnTo = null;
    // The chosen command runs once the dialog has handed focus back (it may move focus itself).
    const run = chosen;
    chosen = null;
    if (run) setTimeout(() => run.run(), 0);
  }

  function choose(c: Command | undefined) {
    if (!c) return;
    chosen = c;
    ui.paletteOpen = false;
  }
  // Esc would close the dialog on the spot; route it through the exit instead.
  function onCancel(e: Event) {
    e.preventDefault();
    ui.paletteOpen = false;
  }

  function key(e: KeyboardEvent) {
    const n = results.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      active = n ? (active + 1) % n : 0;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      active = n ? (active - 1 + n) % n : 0;
    } else if (e.key === 'Home' && e.ctrlKey) {
      active = 0;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(results[active]);
    }
  }

  $effect(() => {
    void active;
    list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  });

  function onClick(e: MouseEvent) {
    if (e.target === dlg) ui.paletteOpen = false;
  }
</script>

<dialog bind:this={dlg} class="pal" class:closing aria-label="Command palette" onclose={onNativeClose} oncancel={onCancel} onclick={onClick}>
  {#if rendered}
    <div class="box">
      <div class="search">
        <Icon name="search" size={18} />
        <input
          bind:this={input}
          bind:value={query}
          class="q"
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="pal-list"
          aria-activedescendant={results[active] ? `pal-${results[active].id}` : undefined}
          aria-autocomplete="list"
          aria-label="Search commands"
          placeholder="Search pages, projects and actions…"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          onkeydown={key}
        />
        <Keys keys="escape" />
      </div>
      <div class="list" id="pal-list" role="listbox" aria-label="Commands" bind:this={list}>
        {#each results as c, i (c.id)}
          {#if grouped && (i === 0 || results[i - 1].group !== c.group)}
            <div class="grp" role="presentation">{c.group}</div>
          {/if}
          <div
            id="pal-{c.id}"
            class="opt"
            class:danger={c.danger}
            role="option"
            aria-selected={i === active}
            tabindex="-1"
            onpointermove={() => active !== i && (active = i)}
            onclick={() => choose(c)}
            onkeydown={() => {}}
          >
            <span class="oi"><Icon name={c.icon} size={16} /></span>
            <span class="ot">{c.title}</span>
            {#if c.keys}<Keys keys={c.keys} />{:else if !grouped}<span class="og">{c.group}</span>{/if}
          </div>
        {:else}
          <p class="none">Nothing matches “{query}”.</p>
        {/each}
      </div>
      <div class="foot" aria-hidden="true"><span><Keys keys="arrowup" /><Keys keys="arrowdown" /> move</span><span><Keys keys="enter" /> run</span><span><Keys keys="escape" /> close</span></div>
    </div>
  {/if}
</dialog>

<style>
  .pal {
    width: min(560px, calc(100vw - 24px));
    max-width: none;
    margin: 14vh auto auto;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-2xl);
    background: var(--surface-raised);
    color: var(--ink-1);
    box-shadow: var(--e3);
    overflow: hidden;
  }
  .pal:focus,
  .pal:focus-visible {
    outline: none;
  }
  .pal[open] {
    animation: dialog-in var(--dur-3) var(--ease-out);
  }
  .pal.closing {
    animation: dialog-out var(--dur-2) var(--ease-in) forwards;
  }
  .pal::backdrop {
    background: var(--scrim, rgb(20 20 18 / 0.4));
    animation: fade-in var(--dur-3) var(--ease-out);
  }
  .pal.closing::backdrop {
    animation: fade-out var(--dur-2) var(--ease-in) forwards;
  }
  @media (min-width: 768px) {
    .pal::backdrop {
      backdrop-filter: var(--glass-blur-sm);
    }
  }
  @media (max-width: 767.98px) {
    .pal {
      margin-top: 8vh;
    }
  }
  .box {
    display: flex;
    flex-direction: column;
    max-height: 72dvh;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 0 16px;
    border-bottom: 1px solid var(--line-subtle);
    color: var(--ink-3);
  }
  .q {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    border: 0;
    background: transparent;
    color: var(--ink-1);
    font: inherit;
    font-size: calc(15px * var(--fs, 1));
    outline: none;
  }
  .q::placeholder {
    color: var(--ink-3);
  }
  @media (pointer: coarse) {
    .q {
      font-size: max(16px, calc(15px * var(--fs, 1))); /* iOS zooms the page on focus below 16px */
    }
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 6px;
  }
  .grp {
    padding: 10px 10px 4px;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    padding: 0 10px;
    border-radius: var(--r-md);
    font-size: calc(14px * var(--fs, 1));
    cursor: pointer;
  }
  .opt[aria-selected='true'] {
    background: var(--hover);
    box-shadow: inset 2px 0 0 var(--focus);
  }
  .oi {
    display: inline-flex;
    color: var(--ink-3);
  }
  .opt.danger .oi,
  .opt.danger .ot {
    color: var(--critical-ink);
  }
  .ot {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .og {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .none {
    padding: 28px 12px;
    text-align: center;
    color: var(--ink-3);
    font-size: calc(14px * var(--fs, 1));
  }
  .foot {
    display: flex;
    gap: 16px;
    padding: 8px 14px;
    border-top: 1px solid var(--line-subtle);
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .foot span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  @media (pointer: coarse) {
    .foot {
      display: none;
    }
    .opt {
      min-height: 44px;
    }
  }
</style>
