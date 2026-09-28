<script lang="ts">
  import { onMount } from 'svelte';
  import { app, connect } from './lib/store.svelte.ts';
  import { route, go } from './lib/router.svelte.ts';
  import Icon from './components/Icon.svelte';
  import Sidebar from './components/Sidebar.svelte';
  import Toasts from './components/Toasts.svelte';
  import AutopilotPill from './components/AutopilotPill.svelte';
  import Login from './routes/Login.svelte';
  import Dashboard from './routes/Dashboard.svelte';
  import History from './routes/History.svelte';
  import Runs from './routes/Runs.svelte';
  import RunDetail from './routes/RunDetail.svelte';
  import Projects from './routes/Projects.svelte';
  import ProjectEdit from './routes/ProjectEdit.svelte';
  import Settings from './routes/Settings.svelte';

  let sidebarOpen = $state(false);
  let theme = $state<'light' | 'dark' | 'system'>('system');

  onMount(() => {
    try {
      const t = localStorage.getItem('clauto-theme');
      if (t === 'light' || t === 'dark') theme = t;
    } catch {}
    connect();
  });

  function cycleTheme() {
    theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('clauto-theme', theme);
    } catch {}
  }

  $effect(() => {
    void route.path;
    sidebarOpen = false;
  });

  const page = $derived(route.parts[0] ?? '');
  const titles: Record<string, string> = { history: 'Board history', runs: 'Runs', projects: 'Projects', settings: 'Settings' };
</script>

{#if app.auth.needed}
  <Login />
{:else}
  <div class="backdrop" aria-hidden="true"></div>
  <div class="min-h-dvh">
    <header class="sticky top-0 z-30 border-b border-line/70 bg-bg/70 backdrop-blur-xl backdrop-saturate-150">
      <div class="mx-auto flex h-16 max-w-[1320px] items-center gap-2 px-4 sm:px-6">
        <button class="btn btn-ghost group -ml-2 h-10 w-10 rounded-xl px-0" onclick={() => (sidebarOpen = true)} aria-label="Open menu" aria-expanded={sidebarOpen}>
          <span class="transition-transform duration-300 ease-[var(--ease-spring)] group-hover:scale-110"><Icon name="menu" size={20} /></span>
        </button>
        <button class="group flex items-center gap-2.5 font-semibold tracking-tight" onclick={() => go('/')}>
          <img src="/icon.svg" alt="" class="h-8 w-8 rounded-[10px] shadow-md ring-1 ring-line transition-transform duration-500 ease-[var(--ease-spring)] group-hover:rotate-[-8deg] group-hover:scale-105" />
          <span class="text-[16px]">Clauto</span>
        </button>
        {#if titles[page]}
          <span class="hidden text-ink-3 sm:inline" aria-hidden="true">/</span>
          <a href="#/{page}" class="hidden text-[14px] font-medium text-ink-2 hover:text-ink sm:inline">{titles[page]}</a>
        {/if}
        <div class="flex-1"></div>
        {#if app.state}
          <AutopilotPill status={app.state.autopilot} />
        {/if}
        {#if !app.connected}
          <span class="flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-ink-3" title="Reconnecting to the server">
            <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-serious"></span> offline
          </span>
        {/if}
        <button class="btn btn-ghost group h-10 w-10 rounded-xl px-0" onclick={cycleTheme} aria-label="Toggle theme">
          <span class="transition-transform duration-500 ease-[var(--ease-spring)] group-hover:rotate-45">
            <Icon name="sun" class="hidden dark:block" />
            <Icon name="moon" class="block dark:hidden" />
          </span>
        </button>
      </div>
    </header>

    <Sidebar bind:open={sidebarOpen} />

    <main class="mx-auto max-w-[1320px] px-4 pt-6 pb-16 sm:px-6">
      {#if !app.state}
        <div class="grid gap-4 md:grid-cols-3">
          {#each [1, 2, 3] as _}
            <div class="card h-40 animate-pulse"></div>
          {/each}
        </div>
      {:else}
        {#key page + (route.parts[1] ?? '')}
          <div class="page-enter">
            {#if page === ''}
              <Dashboard />
            {:else if page === 'history'}
              <History />
            {:else if page === 'runs' && route.parts[1]}
              <RunDetail id={Number(route.parts[1])} />
            {:else if page === 'runs'}
              <Runs />
            {:else if page === 'projects' && route.parts[1]}
              <ProjectEdit id={route.parts[1] === 'new' ? null : Number(route.parts[1])} />
            {:else if page === 'projects'}
              <Projects />
            {:else if page === 'settings'}
              <Settings />
            {:else}
              <p class="text-ink-2">Not found. <a class="underline" href="#/">Back to the dashboard</a></p>
            {/if}
          </div>
        {/key}
      {/if}
    </main>
  </div>
{/if}

<Toasts />
