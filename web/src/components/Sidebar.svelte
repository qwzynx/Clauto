<script lang="ts">
  import Icon from './Icon.svelte';
  import { route } from '../lib/router.svelte.ts';
  import { app } from '../lib/store.svelte.ts';

  let { open = $bindable(false) }: { open: boolean } = $props();

  const items = [
    { href: '#/', icon: 'home', label: 'Dashboard', match: '' },
    { href: '#/history', icon: 'history', label: 'Board history', match: 'history' },
    { href: '#/runs', icon: 'runs', label: 'Runs', match: 'runs' },
    { href: '#/projects', icon: 'folder', label: 'Projects', match: 'projects' },
    { href: '#/settings', icon: 'settings', label: 'Settings', match: 'settings' },
  ];

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') open = false;
  }
</script>

<svelte:window onkeydown={onKey} />

{#if open}
  <button class="fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px]" aria-label="Close menu" onclick={() => (open = false)}></button>
{/if}

<nav
  class="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-line bg-surface p-3 transition-transform duration-200 ease-out"
  class:-translate-x-full={!open}
  aria-hidden={!open}
  inert={!open}
>
  <div class="flex h-11 items-center justify-between px-2">
    <span class="flex items-center gap-2 font-semibold"><img src="/icon.svg" alt="" class="h-6 w-6" /> Clauto</span>
    <button class="btn btn-ghost px-2" onclick={() => (open = false)} aria-label="Close menu"><Icon name="close" /></button>
  </div>
  <ul class="mt-3 space-y-0.5">
    {#each items as item}
      {@const active = (route.parts[0] ?? '') === item.match}
      <li>
        <a
          href={item.href}
          class="flex h-10 items-center gap-3 rounded-lg px-3 text-[14px] font-medium transition-colors {active ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink'}"
        >
          <Icon name={item.icon} />
          {item.label}
        </a>
      </li>
    {/each}
  </ul>

  {#if app.state?.projects.length}
    <div class="label mt-6 px-3">Projects by priority</div>
    <ol class="mt-2 space-y-0.5">
      {#each app.state.projects as p, i}
        <li>
          <a href="#/projects/{p.id}" class="flex h-9 items-center gap-3 rounded-lg px-3 text-[13px] text-ink-2 hover:bg-surface-2 hover:text-ink">
            <span class="tabular w-4 text-ink-3">{i + 1}</span>
            <span class="h-2 w-2 shrink-0 rounded-full" style="background: {p.provider === 'antigravity' ? 'var(--series-2)' : 'var(--series-1)'}"></span>
            <span class="truncate" class:line-through={!p.enabled}>{p.name}</span>
          </a>
        </li>
      {/each}
    </ol>
  {/if}

  <div class="mt-auto px-3 pb-1 text-xs text-ink-3">v{app.state?.version ?? ''} · data stays on this machine</div>
</nav>
