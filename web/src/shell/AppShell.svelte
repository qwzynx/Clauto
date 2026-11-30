<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte';
  import { fade } from 'svelte/transition';
  import ShipDialog from '../components/ShipDialog.svelte';
  import Toasts from '../components/Toasts.svelte';
  import RouteSkeleton from '../ui/RouteSkeleton.svelte';
  import TopBar from './TopBar.svelte';
  import Sidebar from './Sidebar.svelte';
  import PlayerBar from './PlayerBar.svelte';
  import ComposeWindow from './ComposeWindow.svelte';
  import TabBar from './TabBar.svelte';
  import OfflineBanner from './OfflineBanner.svelte';
  import CommandPalette from './CommandPalette.svelte';
  import ShortcutsDialog from './ShortcutsDialog.svelte';
  import NavGuard from './NavGuard.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import Panel from '../ui/Panel.svelte';
  import StatusSurface from './StatusSurface.svelte';
  import { app, providers, simple, ui } from '../lib/store.svelte.ts';
  import { PROVIDER_SHORT } from '../../../shared/types.ts';
  import { route, routeKey, go } from '../lib/router.svelte.ts';
  import { layout, media } from '../lib/media.svelte.ts';
  import { fadeDur } from '../lib/motion.svelte.ts';
  import { shortcut } from '../lib/shortcuts.svelte.ts';
  import { pct } from '../lib/format.ts';
  import { newPrompt, shell } from '../lib/commands.svelte.ts';
  import { autopilotView, gauges } from './status.svelte.ts';
  import { trackSeen } from './seen.svelte.ts';
  import { focusTitleSoon, pageTitle, watchTitle } from './pagetitle.svelte.ts';
  import { NAV, activeIndex } from './nav.ts';
  import { showsAutopilot } from '../components/cockpit/boxes.ts';

  let { children }: { children: Snippet } = $props();

  let main = $state<HTMLElement>();
  // The status panel opens from the player bar's gauges, on every layout.
  let statusEl = $state<HTMLButtonElement>();

  const mode = $derived(media.phone ? 'phone' : 'wide');
  const page = $derived(route.parts[0] ?? '');
  // Pages that lay panels side by side take the wide page; forms (Settings, a new project) stay narrower.
  const wide = $derived(['', '_kit', 'insights', 'queue', 'history', 'runs'].includes(page) || (page === 'projects' && route.parts[1] !== 'new'));
  // Remount (and replay the page entrance) when the page changes; Settings keeps its state across sections.
  const pageKey = $derived(routeKey(route.parts));
  // Where the page sits: its place in the navigation, then one step deeper for a run or a project.
  // The new page slides in from the side it lies on (a later tab or a detail from the right, going back from the left).
  const order = (parts: string[]) => Math.max(0, activeIndex(parts[0])) * 10 + (parts[1] ? 1 : 0);
  let lastOrder = order(route.parts);
  let enterDir = $state(0);
  // Runs before the page is drawn, so the new page already knows which way to slide in.
  $effect.pre(() => {
    void pageKey;
    const o = order(route.parts);
    enterDir = Math.sign(o - lastOrder);
    lastOrder = o;
  });
  // Beside the sidebar the Cockpit has no player bar when its Autopilot box is on it (simple mode has none to repeat).
  const cockpitFull = $derived(page === '' && layout.sidebar && (!app.state || simple() || showsAutopilot(app.state)));
  const skeleton = $derived(
    page === '' ? 'dashboard' : page === 'runs' && route.parts[1] ? 'run' : page === 'projects' && route.parts[1] ? 'project' : page,
  );

  // ---- title: focus the h1 on navigation, keep the top bar's copy ----------
  onMount(() => (main ? watchTitle(main, () => (layout.sidebar ? 0 : media.phone ? 52 : 56)) : undefined));
  let firstRoute = true;
  let announce = $state('');
  $effect(() => {
    void pageKey;
    if (firstRoute) {
      firstRoute = false;
      return;
    }
    focusTitleSoon();
    const t = setTimeout(() => (announce = pageTitle.text), 400);
    return () => clearTimeout(t);
  });

  // ---- the window title names the page, and carries the status (shows in a taskbar entry) --------
  // "Runs · Clauto", or "Working · Claude 40% · Codex 12% — Runs · Clauto" once autopilot is known.
  const pageName = $derived(pageTitle.text || NAV[activeIndex(page)]?.label || '');
  $effect(() => {
    const ap = autopilotView();
    const here = pageName ? `${pageName} · Clauto` : 'Clauto';
    const usage = app.state ? providers().map((p) => `${PROVIDER_SHORT[p]} ${pct(gauges(p)!.window.value)}`).join(' · ') : '';
    document.title = ap && usage ? `${ap.short} · ${usage} — ${here}` : usage && simple() ? `${usage} — ${here}` : here;
  });

  $effect(trackSeen);

  // ---- shortcuts --------------------------------------------------------------
  const noModal = () => !document.querySelector('dialog[open]');
  // shortcut() pushes onto a reactive list, so register untracked or this effect would depend on (and loop over) the list.
  $effect(() => {
    const offs = untrack(() => [
      shortcut({ keys: ['mod+k'], allowInInput: true, label: 'Command palette', group: 'General', run: () => (ui.paletteOpen = !ui.paletteOpen) }),
      shortcut({ keys: '/', when: noModal, label: 'Focus the prompt', group: 'General', run: () => void newPrompt() }),
      shortcut({ keys: '?', when: noModal, label: 'Keyboard shortcuts', group: 'General', run: () => (ui.shortcutsOpen = true) }),
      ...(
        [['d', '/', 'Cockpit'], ['q', '/queue', 'Queue'], ['p', '/projects', 'Projects'], ['h', '/history', 'Activity'], ['r', '/history?view=runs', 'Activity: runs'], ['i', '/insights', 'Insights'], ['s', '/settings', 'Settings']] as const
      ).map(([k, path, label]) => shortcut({ keys: `g ${k}`, when: k === 'q' ? () => noModal() && !simple() : noModal, label, group: 'Go to', run: () => go(path) })),
    ]);
    return () => offs.forEach((off) => off());
  });

  function skipToMain(e: MouseEvent) {
    e.preventDefault();
    main?.focus();
  }
</script>

<div class="shell {mode}" class:dock={layout.dock} class:side={layout.sidebar} class:dashboard={page === ''} class:bare={cockpitFull}>
  <a class="skip" href="#main-content" onclick={skipToMain}>Skip to content</a>
  <div class="backdrop" aria-hidden="true"></div>

  {#if layout.sidebar}<Sidebar />{/if}
  <div class="col">
    {#if !layout.sidebar}<TopBar />{/if}
    <OfflineBanner />
    <main id="main-content" bind:this={main} tabindex="-1" class="main" aria-label="Page content">
      <!-- The loading skeleton and the first real page share one grid cell, so the skeleton fades out as the page fades in. -->
      <div class="swap">
        {#if !app.state}
          <div class="swap-item" out:fade={{ duration: fadeDur(140) }}><div class="page-wide"><RouteSkeleton route={skeleton} /></div></div>
        {:else}
          <div class="swap-item" in:fade={{ duration: fadeDur(200) }}>
            {#key pageKey}
              <div class="page-enter {wide ? 'page-wide' : 'page'}" style="--enter-x: {enterDir * 18}px; --enter-y: {enterDir ? 0 : 6}px">
                <svelte:boundary onerror={(e) => console.error(e)}>
                  {@render children()}
                  {#snippet failed(error, reset)}
                    <Panel>
                      <ErrorState title="This page hit a problem" description={error instanceof Error ? error.message : String(error)} onretry={reset}>
                        {#snippet action()}<button type="button" class="btn btn-sm" onclick={() => location.reload()}>Reload the page</button>{/snippet}
                      </ErrorState>
                    </Panel>
                  {/snippet}
                </svelte:boundary>
              </div>
            {/key}
          </div>
        {/if}
      </div>
    </main>
  </div>

  {#if layout.dock}
    <TabBar wide={!media.phone} />
  {/if}
  <!-- Beside the sidebar the Cockpit's own Autopilot box is the player: the bar would only repeat it. -->
  {#if !cockpitFull}<PlayerBar bind:el={statusEl} />{/if}
  <ComposeWindow />

  <div class="sr-only" role="status" aria-live="polite">{announce}</div>

  <StatusSurface anchor={cockpitFull ? undefined : statusEl} />
  <CommandPalette />
  <ShortcutsDialog />
  <NavGuard />
  {#if shell.ship}<ShipDialog project={shell.ship} onclose={() => (shell.ship = null)} />{/if}
  <Toasts />
</div>

<style>
  /* The player bar is on every layout: at the foot of the window, or over the tab bar where there is one.
     --player-h is the room it takes; --tabbar-h is everything at the bottom that content and toasts keep clear of. */
  .shell {
    --gutter: max(16px, env(safe-area-inset-left), env(safe-area-inset-right));
    --topbar-h: calc(56px + env(safe-area-inset-top));
    --player-size: 72px;
    --player-bottom: 0px;
    --player-h: calc(var(--player-size) + env(safe-area-inset-bottom));
    --tabbar-h: var(--player-h);
    min-height: 100dvh;
  }
  .shell.side {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    --topbar-h: 0px;
  }
  .shell.phone {
    --topbar-h: calc(52px + env(safe-area-inset-top));
  }
  /* The floating tab bar (TabBar): --tabbar-size tall, --tabbar-gap off the bottom edge, which on a phone with a home
     indicator is just above it. --tabbar-h is all the room it takes, for what has to stay clear of it (content, toasts,
     save bars). */
  .shell.dock {
    --tabbar-size: 64px;
    --tabbar-gap: max(12px, calc(env(safe-area-inset-bottom) - 6px));
    --player-size: 60px;
    --player-bottom: calc(var(--tabbar-size) + var(--tabbar-gap) + 8px);
    --player-h: calc(var(--player-size) + 8px);
    --tabbar-h: calc(var(--tabbar-size) + var(--tabbar-gap) + var(--player-h));
  }
  .shell.dock.wide {
    --tabbar-gap: max(16px, calc(env(safe-area-inset-bottom) - 4px));
  }
  /* A phone on its side has little height to spare: a slimmer bar (icon and name side by side), closer to the edge. */
  @media (max-height: 500px) {
    .shell.dock,
    .shell.dock.wide {
      --tabbar-size: 50px;
      --tabbar-gap: max(8px, calc(env(safe-area-inset-bottom) - 8px));
    }
  }
  .shell.wide {
    --gutter: 24px;
  }
  @media (min-width: 1280px) {
    .shell.wide {
      --gutter: 32px;
    }
  }
  .col {
    min-width: 0;
  }
  .main {
    padding: 20px var(--gutter) calc(var(--tabbar-h) + 40px);
    outline: none;
  }
  .side .main {
    padding-top: 26px;
  }
  /* The Cockpit beside the sidebar: no player bar, and an even margin round a page that is one screen tall. */
  .shell.bare {
    --player-h: 0px;
  }
  .bare .main {
    padding-top: 20px;
    padding-bottom: 20px;
  }
  .swap {
    display: grid;
  }
  .swap-item {
    grid-area: 1 / 1;
    min-width: 0;
  }
  .phone .main {
    padding-top: 12px;
  }
  /* --tabbar-h already counts the home indicator (in --tabbar-gap). */
  .dock .main {
    padding-bottom: calc(var(--tabbar-h) + 28px);
  }
  .skip {
    position: fixed;
    top: 8px;
    left: 8px;
    z-index: 100;
    padding: 8px 14px;
    border-radius: var(--r-md);
    background: var(--ink-1);
    color: var(--ink-inverse);
    font-weight: 600;
    transform: translateY(-200%);
  }
  .skip:focus {
    transform: none;
  }

  /* On touch devices the tab bar slides away while a text field has focus: it never sits on the keyboard. */
  @media (pointer: coarse) {
    :global(body:has(:is(textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='range'])):focus)) .shell.dock {
      --tabbar-h: 0px;
    }
    :global(body:has(:is(textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='range'])):focus)) .shell.dock :global(.player) {
      visibility: hidden;
    }
  }
</style>
