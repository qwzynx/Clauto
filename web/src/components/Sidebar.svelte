<script lang="ts">
  import { fade } from 'svelte/transition';
  import Icon from './Icon.svelte';
  import { route } from '../lib/router.svelte.ts';
  import { app } from '../lib/store.svelte.ts';
  import { pct } from '../lib/format.ts';
  import { weekCapToday } from '../../../shared/limits.ts';

  let { open = $bindable(false) }: { open: boolean } = $props();

  const items = [
    { href: '#/', icon: 'home', label: 'Dashboard', match: '' },
    { href: '#/history', icon: 'history', label: 'Board history', match: 'history' },
    { href: '#/runs', icon: 'runs', label: 'Runs', match: 'runs' },
    { href: '#/projects', icon: 'folder', label: 'Projects', match: 'projects' },
    { href: '#/settings', icon: 'settings', label: 'Settings', match: 'settings' },
  ];

  const meters = $derived(
    app.state
      ? [
          { label: '5-hour window', value: app.state.usage.window.usedPct, limit: app.state.settings.windowBudgetPct },
          { label: 'This week', value: app.state.usage.week.usedPct, limit: weekCapToday(app.state.settings, new Date(app.now)) },
        ]
      : [],
  );

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') open = false;
  }
</script>

<svelte:window onkeydown={onKey} />

{#if open}
  <button class="fixed inset-0 z-40 bg-black/35 backdrop-blur-[3px]" aria-label="Close menu" onclick={() => (open = false)} transition:fade={{ duration: 200 }}></button>
{/if}

<nav
  class="sidebar fixed inset-y-2 left-2 z-50 flex w-72 max-w-[calc(100vw-1rem)] flex-col rounded-[24px] border border-line bg-surface/95 p-3 shadow-2xl backdrop-blur-xl sm:inset-y-3 sm:left-3"
  class:open
  aria-hidden={!open}
  inert={!open}
>
  <div class="flex h-12 items-center justify-between pl-2">
    <span class="flex items-center gap-2.5 font-semibold tracking-tight"><img src="/icon.svg" alt="" class="h-8 w-8 rounded-[10px] shadow-md" /> Clauto</span>
    <button class="btn btn-ghost h-9 w-9 rounded-xl px-0" onclick={() => (open = false)} aria-label="Close menu"><Icon name="close" /></button>
  </div>

  <ul class="mt-4 space-y-1">
    {#each items as item, i}
      {@const active = (route.parts[0] ?? '') === item.match}
      <li class="item" style="--i: {i}">
        <a
          href={item.href}
          class="group relative flex h-11 items-center gap-3 rounded-2xl px-2 text-[14px] font-medium transition-colors {active ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:bg-surface-2/70 hover:text-ink'}"
          aria-current={active ? 'page' : undefined}
        >
          {#if active}<span class="absolute top-3 bottom-3 -left-2 w-1 rounded-full bg-series-1"></span>{/if}
          <span
            class="flex h-8 w-8 items-center justify-center rounded-[10px] transition-all duration-300 ease-[var(--ease-spring)] group-hover:scale-105 {active
              ? 'bg-accent text-ink-inverse shadow-md'
              : 'bg-surface-2 text-ink-2 group-hover:bg-surface-3'}"
          >
            <Icon name={item.icon} size={17} />
          </span>
          {item.label}
          <span class="ml-auto text-ink-3 opacity-0 transition-all duration-200 group-hover:translate-x-0.5 group-hover:opacity-100"><Icon name="chevron" size={15} /></span>
        </a>
      </li>
    {/each}
  </ul>

  {#if app.state?.projects.length}
    <div class="item label mt-6 px-3" style="--i: {items.length}">Projects by priority</div>
    <ol class="mt-2 space-y-0.5 overflow-y-auto">
      {#each app.state.projects as p, i}
        <li class="item" style="--i: {items.length + 1 + i}">
          <a href="#/projects/{p.id}" class="flex h-9 items-center gap-3 rounded-xl px-3 text-[13px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink">
            <span class="tabular flex h-5 w-5 items-center justify-center rounded-md bg-surface-2 text-[11px] text-ink-3">{i + 1}</span>
            <span class="truncate" class:line-through={!p.enabled}>{p.name}</span>
          </a>
        </li>
      {/each}
    </ol>
  {/if}

  {#if meters.length}
    <div class="item mt-auto space-y-3 rounded-2xl border border-line bg-surface-2/60 p-3.5" style="--i: {items.length + 1}">
      {#each meters as m}
        {@const over = m.value !== null && m.value >= m.limit}
        <div>
          <div class="flex items-baseline justify-between text-xs">
            <span class="text-ink-2">{m.label}</span>
            <span class="tabular font-semibold {over ? 'text-critical' : ''}">{pct(m.value)}</span>
          </div>
          <div class="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div class="meter absolute inset-y-0 left-0 rounded-full bg-series-1" style="width: {Math.min(100, m.value ?? 0)}%"></div>
            <div class="absolute inset-y-0 w-0.5 bg-ink/60" style="left: {m.limit}%" title="limit {m.limit}%"></div>
          </div>
        </div>
      {/each}
    </div>
  {/if}
  <div class="px-3 pt-3 pb-1 text-[11px] text-ink-3" class:mt-auto={!meters.length}>v{app.state?.version ?? ''} · data stays on this machine</div>
</nav>

<style>
  .sidebar {
    transform: translateX(calc(-100% - 1rem));
    opacity: 0.6;
    transition:
      transform 0.45s var(--ease-out),
      opacity 0.3s;
  }
  .sidebar.open {
    transform: none;
    opacity: 1;
  }
  .item {
    opacity: 0;
    transform: translateX(-12px);
    transition:
      opacity 0.3s,
      transform 0.4s var(--ease-out);
  }
  .open .item {
    opacity: 1;
    transform: none;
    transition-delay: calc(80ms + var(--i) * 35ms);
  }
  .meter {
    transition: width 0.8s var(--ease-out);
  }
</style>
