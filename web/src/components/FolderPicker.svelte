<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { api } from '../lib/api.ts';
  import { media } from '../lib/media.svelte.ts';
  import Dialog from '../ui/Dialog.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import Toggle from './Toggle.svelte';
  import Icon from './Icon.svelte';

  let {
    start = '',
    files = false,
    title = 'Choose a folder',
    onpick,
    onclose,
  }: { start?: string; files?: boolean; title?: string; onpick: (path: string) => void; onclose: () => void } = $props();

  type Listing = {
    path: string;
    parent: string | null;
    home: string;
    root: string;
    isRepo: boolean;
    entries: { name: string; path: string; dir: boolean }[];
    error: string | null;
  };

  let open = $state(true);
  let view = $state<Listing | null>(null);
  let failed = $state<string | null>(null);
  let loading = $state(true);
  let hidden = $state(false);
  let typed = $state('');
  let active = $state(-1);
  let listEl = $state<HTMLElement | null>(null);
  let crumbsEl = $state<HTMLElement | null>(null);
  let seq = 0;

  onMount(() => {
    load(start);
  });

  async function load(path: string, select?: string) {
    const mine = ++seq;
    loading = true;
    try {
      const q = new URLSearchParams({ path, files: files ? '1' : '0', hidden: hidden ? '1' : '0' });
      const v = await api.get<Listing>(`/fs?${q}`);
      if (mine !== seq) return;
      view = v;
      typed = v.path;
      failed = null;
      const i = select ? v.entries.findIndex((e) => e.path === select) : -1;
      active = i >= 0 ? i : v.entries.length ? 0 : -1;
    } catch (e) {
      if (mine !== seq) return;
      failed = (e as Error).message;
    } finally {
      if (mine === seq) loading = false;
    }
    await tick();
    if (crumbsEl) crumbsEl.scrollLeft = crumbsEl.scrollWidth;
    scrollActive();
    // Keyboard first on desktop: the list takes focus once it is there (not on touch: no keyboard pop-up).
    if (!media.coarse && listEl && view?.entries.length && (document.activeElement === document.body || dlgHas(document.activeElement))) listEl.focus({ preventScroll: true });
  }
  const dlgHas = (el: Element | null) => !!el && (el.closest('dialog') !== null && !el.matches('input'));

  const crumbs = $derived.by(() => {
    if (!view) return [];
    const sep = view.path.includes('\\') ? '\\' : '/';
    const rest = view.path.slice(view.root.length).split(sep).filter(Boolean);
    let acc = view.root;
    return [{ name: view.root, path: view.root }, ...rest.map((n) => ({ name: n, path: (acc = acc.endsWith(sep) ? acc + n : acc + sep + n) }))];
  });

  function pick(path: string) {
    onpick(path);
    open = false;
  }
  function go(e: { path: string; dir: boolean }) {
    if (e.dir) load(e.path);
    else pick(e.path);
  }
  function up() {
    if (view?.parent) load(view.parent, view.path);
  }
  function scrollActive() {
    listEl?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  let typeahead = '';
  let typeTimer: ReturnType<typeof setTimeout> | null = null;
  function key(e: KeyboardEvent) {
    const n = view?.entries.length ?? 0;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!n) return;
      active = e.key === 'ArrowDown' ? Math.min(n - 1, active + 1) : Math.max(0, active - 1);
      scrollActive();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      active = e.key === 'Home' ? 0 : n - 1;
      scrollActive();
    } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
      if (view && active >= 0 && view.entries[active]) {
        e.preventDefault();
        go(view.entries[active]);
      }
    } else if (e.key === 'Backspace' || e.key === 'ArrowLeft') {
      e.preventDefault();
      up();
    } else if (e.key.length === 1 && e.key !== ' ' && view) {
      typeahead += e.key.toLowerCase();
      if (typeTimer) clearTimeout(typeTimer);
      typeTimer = setTimeout(() => (typeahead = ''), 700);
      const i = view.entries.findIndex((x) => x.name.toLowerCase().startsWith(typeahead));
      if (i >= 0) {
        active = i;
        scrollActive();
      }
    }
  }
</script>

<Dialog bind:open {title} size="md" full {onclose} id="folder">
  <div class="fp">
    <div class="bar">
      <form
        class="goto"
        onsubmit={(e) => {
          e.preventDefault();
          load(typed);
        }}
      >
        <input class="input input-mono" bind:value={typed} spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Path" />
        <button type="submit" class="btn btn-secondary">Go</button>
      </form>
      <div class="tools">
        <button type="button" class="chip" disabled={!view} onclick={() => view && load(view.home)}><Icon name="home" size={14} />Home</button>
        <button type="button" class="chip" disabled={!view?.parent} onclick={up}><Icon name="arrow-up" size={14} />Up</button>
        <span class="grow"></span>
        <Toggle bind:checked={hidden} label="Show hidden" onchange={() => view && load(view.path)} />
      </div>
      <nav class="crumbs scroll-fade-x" aria-label="Path" bind:this={crumbsEl}>
        {#each crumbs as c, i (c.path)}
          {#if i > 0 && !(i === 1 && c.path.length > 1 && crumbs[0].name.endsWith('/'))}<span class="sep" aria-hidden="true">/</span>{/if}
          <button type="button" class="crumb" aria-current={i === crumbs.length - 1 ? 'location' : undefined} onclick={() => load(c.path)}>{c.name}</button>
        {/each}
      </nav>
    </div>

    <div class="list-wrap" aria-busy={loading}>
      {#if failed}
        <p class="msg err"><Icon name="alert" size={15} />{failed}</p>
      {:else if !view}
        <p class="msg"><Spinner size={16} label="Loading" /> Loading…</p>
      {:else if view.error}
        <p class="msg">Can't read this folder: {view.error}</p>
      {:else if !view.entries.length}
        <p class="msg">{files ? 'No subfolders or .md files here.' : 'No subfolders here.'}</p>
      {:else}
        <div
          bind:this={listEl}
          class="list"
          class:dim={loading}
          role="listbox"
          tabindex="0"
          aria-label="{files ? 'Folders and board files' : 'Folders'} in {view.path}"
          aria-activedescendant={active >= 0 ? `fp-opt-${active}` : undefined}
          onkeydown={key}
        >
          {#each view.entries as e, i (e.path)}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div id="fp-opt-{i}" class="opt" role="option" tabindex="-1" aria-selected={i === active} onclick={() => ((active = i), go(e))}>
              <span class="oi" class:md={!e.dir}><Icon name={e.dir ? 'folder' : 'board'} size={16} /></span>
              <span class="on">{e.name}</span>
              {#if e.dir}<Icon name="chevron" size={14} class="oc" />{:else}<span class="tag">board</span>{/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  {#snippet footer()}
    <div class="where">
      <span class="path" title={view?.path}><bdi>{view?.path ?? ''}</bdi></span>
      {#if view?.isRepo}<span class="tag tag-good"><Icon name="git-merge" size={12} />git repo</span>{/if}
    </div>
    <button type="button" class="btn btn-ghost" onclick={() => (open = false)}>Cancel</button>
    <button type="button" class="btn btn-primary" disabled={!view} onclick={() => view && pick(view.path)}>Select this folder</button>
  {/snippet}
</Dialog>

<style>
  /* Tailwind's reset zeroes the UA `margin: auto` that centres a modal <dialog> (see foundationRequests). */
  :global(dialog.dlg:not(.sheet)) {
    margin: auto;
  }
  .fp {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .bar {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 4px 0 10px;
    background: var(--surface-raised);
  }
  .goto {
    display: flex;
    gap: 8px;
  }
  .goto .input {
    flex: 1;
    min-width: 0;
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .grow {
    flex: 1;
  }
  .tools :global(.toggle-row) {
    padding: 0;
    gap: 10px;
  }
  .tools :global(.chip) {
    gap: 4px;
  }
  .crumbs {
    display: flex;
    align-items: center;
    gap: 2px;
    overflow-x: auto;
    white-space: nowrap;
    scrollbar-width: none;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .crumbs::-webkit-scrollbar {
    display: none;
  }
  .crumb {
    flex-shrink: 0;
    padding: 4px 6px;
    border-radius: var(--r-xs);
    color: var(--ink-2);
  }
  .crumb:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .crumb[aria-current='location'] {
    color: var(--ink-1);
    font-weight: 600;
  }
  .sep {
    flex-shrink: 0;
    opacity: 0.6;
  }
  .list-wrap {
    min-height: 15rem;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface-1);
    overflow: hidden;
  }
  .list {
    display: flex;
    flex-direction: column;
    padding: 4px;
    outline: none;
    transition: opacity var(--dur-2);
  }
  .list.dim {
    opacity: 0.55;
  }
  .list:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
    border-radius: var(--r-md);
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    font-size: calc(14px * var(--fs, 1));
    cursor: pointer;
    scroll-margin: 4px;
  }
  .opt:hover {
    background: var(--hover);
  }
  .opt[aria-selected='true'] {
    background: var(--usage-wash);
  }
  .list:focus-visible .opt[aria-selected='true'] {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
  .oi {
    display: inline-flex;
    color: var(--ink-3);
  }
  .oi.md {
    color: var(--usage-ink);
  }
  .on {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .opt :global(.oc) {
    color: var(--ink-3);
  }
  .msg {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 16px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .msg.err {
    color: var(--critical-ink);
  }
  .where {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1 1 180px;
    min-width: 0;
    margin-right: auto;
  }
  .path {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  @media (pointer: coarse) {
    .opt {
      min-height: 48px;
    }
    .tools :global(.chip) {
      min-height: 36px;
    }
  }
  @media (max-width: 767.98px) {
    .list-wrap {
      min-height: 0;
    }
    .where {
      flex-basis: 100%;
    }
  }
</style>
