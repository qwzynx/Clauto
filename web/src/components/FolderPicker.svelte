<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api.ts';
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

  let dlg: HTMLDialogElement;
  let view = $state<Listing | null>(null);
  let failed = $state<string | null>(null);
  let hidden = $state(false);
  let typed = $state('');

  onMount(() => {
    dlg.showModal();
    load(start);
  });

  async function load(path: string) {
    try {
      const q = new URLSearchParams({ path, files: files ? '1' : '0', hidden: hidden ? '1' : '0' });
      view = await api.get<Listing>(`/fs?${q}`);
      typed = view.path;
      failed = null;
    } catch (e) {
      failed = (e as Error).message;
    }
  }

  const crumbs = $derived.by(() => {
    if (!view) return [];
    const sep = view.path.includes('\\') ? '\\' : '/';
    const rest = view.path.slice(view.root.length).split(sep).filter(Boolean);
    let acc = view.root;
    return [{ name: view.root, path: view.root }, ...rest.map((n) => ({ name: n, path: (acc = acc.endsWith(sep) ? acc + n : acc + sep + n) }))];
  });

  function pick(path: string) {
    onpick(path);
    dlg.close();
  }
</script>

<dialog
  bind:this={dlg}
  {onclose}
  aria-labelledby="folder-title"
  class="card m-auto max-h-[88dvh] w-[min(36rem,calc(100vw-2rem))] flex-col open:flex overflow-hidden p-0 text-ink backdrop:bg-black/40 backdrop:backdrop-blur-[2px]"
>
  <header class="flex items-center gap-3 border-b border-line p-4">
    <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2"><Icon name="folder" /></span>
    <h2 id="folder-title" class="flex-1 font-semibold">{title}</h2>
    <button type="button" class="text-ink-3 hover:text-ink" onclick={() => dlg.close()} aria-label="Close"><Icon name="close" /></button>
  </header>

  <div class="space-y-2 border-b border-line p-3">
    <form
      class="flex gap-2"
      onsubmit={(e) => {
        e.preventDefault();
        load(typed);
      }}
    >
      <input class="input mono h-9 flex-1 text-sm" bind:value={typed} spellcheck="false" aria-label="Path" />
      <button type="submit" class="btn h-9 text-[13px]">Go</button>
    </form>
    <div class="flex flex-wrap items-center gap-1.5 text-[13px]">
      {#if view}
        <button type="button" class="chip" onclick={() => load(view!.home)}>Home</button>
        <button type="button" class="chip" disabled={!view.parent} onclick={() => load(view!.parent!)}>Up</button>
        <label class="ml-auto flex items-center gap-1.5 text-ink-3">
          <input type="checkbox" class="accent-[var(--accent)]" bind:checked={hidden} onchange={() => load(view!.path)} /> Hidden
        </label>
      {/if}
    </div>
    <div class="flex flex-wrap items-center gap-0.5 font-mono text-xs text-ink-3">
      {#each crumbs as c, i}
        {#if i > 0}<span>/</span>{/if}
        <button type="button" class="rounded px-1 hover:bg-surface-2 hover:text-ink" onclick={() => load(c.path)}>{c.name}</button>
      {/each}
    </div>
  </div>

  <div class="min-h-[16rem] flex-1 overflow-y-auto p-2">
    {#if failed}
      <p class="p-3 text-sm text-critical">{failed}</p>
    {:else if view?.error}
      <p class="p-3 text-sm text-ink-2">Can't read this folder: {view.error}</p>
    {:else if view && !view.entries.length}
      <p class="p-3 text-sm text-ink-3">{files ? 'No subfolders or .md files here.' : 'No subfolders here.'}</p>
    {:else if view}
      <ul>
        {#each view.entries as e (e.path)}
          <li>
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-2"
              onclick={() => (e.dir ? load(e.path) : pick(e.path))}
            >
              <span class="text-ink-3"><Icon name={e.dir ? 'folder' : 'board'} size={15} /></span>
              <span class="min-w-0 flex-1 truncate">{e.name}</span>
              {#if e.dir}<Icon name="chevron" size={14} class="text-ink-3" />{/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  <footer class="flex items-center gap-3 border-t border-line p-4">
    <div class="min-w-0 flex-1 truncate font-mono text-xs text-ink-3" title={view?.path}>
      {view?.path ?? ''}{#if view?.isRepo} · git repo{/if}
    </div>
    <button type="button" class="btn btn-ghost" onclick={() => dlg.close()}>Cancel</button>
    <button type="button" class="btn btn-primary" disabled={!view} onclick={() => view && pick(view.path)}>Select this folder</button>
  </footer>
</dialog>
