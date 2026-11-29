<script lang="ts">
  import { onMount, type Component } from 'svelte';
  import { app, connect, simple } from './lib/store.svelte.ts';
  import { route } from './lib/router.svelte.ts';
  import Toasts from './components/Toasts.svelte';
  import SvgDefs from './ui/SvgDefs.svelte';
  import TooltipLayer from './ui/TooltipLayer.svelte';
  import AppShell from './shell/AppShell.svelte';
  import Login from './routes/Login.svelte';
  import NotFound from './routes/NotFound.svelte';
  import ErrorState from './ui/ErrorState.svelte';
  import Dashboard from './routes/Dashboard.svelte';
  import History from './routes/History.svelte';
  import RunDetail from './routes/RunDetail.svelte';
  import Projects from './routes/Projects.svelte';
  import ProjectEdit from './routes/ProjectEdit.svelte';
  import Settings from './routes/Settings.svelte';
  import Insights from './routes/Insights.svelte';
  import Queue from './routes/Queue.svelte';
  import Project from './routes/Project.svelte';
  import Privacy from './routes/Privacy.svelte';
  import RouteSkeleton from './ui/RouteSkeleton.svelte';
  import { announceUpdate, checkUpdates, observeUpdate } from './lib/updates.svelte.ts';
  import { findSecureAddress, install, offerInstall } from './lib/install.svelte.ts';

  onMount(() => {
    announceUpdate();
    return connect();
  });

  // The hidden primitives page exists only in dev: the dynamic import is dead code in production, so Vite drops the chunk.
  let Kit = $state<Component | null>(null);
  if (import.meta.env.DEV) void import('./ui/dev/Kit.svelte').then((m) => (Kit = m.default));

  // The terminal (and xterm with it) loads the first time it is opened: most visits never need it. The service worker
  // caches the chunk like every other hashed asset.
  let TerminalPage = $state<Component<{ projectId: number }> | null>(null);
  let terminalError = $state('');
  function loadTerminalPage() {
    terminalError = '';
    import('./routes/Terminal.svelte').then((m) => (TerminalPage = m.default), (e: Error) => (terminalError = e.message));
  }

  // The widget page is only ever shown in the widget's own window, so the main window never loads it.
  let WidgetPage = $state<Component | null>(null);
  let widgetError = $state('');
  function loadWidgetPage() {
    widgetError = '';
    import('./routes/Widget.svelte').then((m) => (WidgetPage = m.default), (e: Error) => (widgetError = e.message));
  }

  const page = $derived(route.parts[0] ?? '');
  const arg = $derived(route.parts[1]);
  const isId = (s: string | undefined) => !!s && /^\d+$/.test(s);
  // The dev kit mounts its own copy of the shared defs and tooltip bubble.
  const shared = $derived(page !== '_kit');
  $effect(() => {
    if (page === 'terminal' && !TerminalPage && !terminalError) loadTerminalPage();
    if (page === 'widget' && !WidgetPage && !widgetError) loadWidgetPage();
  });

  let checkedUpdates = false;
  $effect(() => {
    if (app.state && !app.auth.needed && page !== 'widget' && !checkedUpdates) {
      checkedUpdates = true;
      void checkUpdates(true);
    }
    if (app.state?.update && page !== 'widget') observeUpdate(app.state.update);
  });

  // Installing on a phone: find the secure address if this one isn't, then offer it once the page has settled.
  const signedIn = $derived(!!app.state && !app.auth.needed && page !== 'widget');
  $effect(() => {
    if (!signedIn) return;
    void findSecureAddress();
    if (!install.canPrompt && !install.secureUrl) return;
    const t = setTimeout(offerInstall, 3000);
    return () => clearTimeout(t);
  });
</script>

{#if shared}
  <SvgDefs />
  <TooltipLayer />
{/if}

{#if page === 'widget'}
  <!-- The desktop widget's own window (server/src/widget.ts): no shell, no page around it. It says when it needs a sign-in. -->
  {#if WidgetPage}
    <WidgetPage />
  {:else if widgetError}
    <div class="term-fail"><ErrorState title="Couldn't load the widget" description={widgetError} onretry={loadWidgetPage} /></div>
  {/if}
{:else if app.auth.needed}
  <!-- The policy is static text: it can be read before signing in (the login page links to it). -->
  {#if page === 'privacy'}
    <Privacy standalone />
  {:else}
    <Login />
  {/if}
  <Toasts />
{:else if page === 'terminal' && isId(arg)}
  <!-- Full screen, without the shell's bars: on a phone every row counts, and the keyboard takes half of them. -->
  {#if terminalError}
    <div class="term-fail"><ErrorState title="Couldn't load the terminal" description={terminalError} onretry={loadTerminalPage} /></div>
  {:else if app.state && TerminalPage}
    <TerminalPage projectId={Number(arg)} />
  {:else}
    <RouteSkeleton />
  {/if}
  <Toasts />
{:else}
  <AppShell>
    {#if page === ''}
      <Dashboard />
    {:else if page === 'history'}
      <History />
    {:else if page === 'runs' && arg === undefined}
      <History />
    {:else if page === 'runs' && isId(arg)}
      <RunDetail id={Number(arg)} />
    {:else if page === 'projects' && arg === undefined}
      <Projects />
    {:else if page === 'projects' && arg === 'new'}
      <ProjectEdit id={null} />
    {:else if page === 'projects' && isId(arg)}
      <Project id={Number(arg)} />
    {:else if page === 'queue' && arg === undefined && !simple()}
      <Queue />
    {:else if page === 'queue' && arg === undefined}
      <Dashboard />
    {:else if page === 'insights' && arg === undefined}
      <Insights />
    {:else if page === 'settings'}
      <Settings />
    {:else if page === 'privacy' && arg === undefined}
      <Privacy />
    {:else if import.meta.env.DEV && page === '_kit' && Kit}
      <Kit />
    {:else}
      <NotFound />
    {/if}
  </AppShell>
{/if}

<style>
  .term-fail {
    display: grid;
    place-items: center;
    min-height: 100dvh;
    padding: 16px;
  }
</style>
