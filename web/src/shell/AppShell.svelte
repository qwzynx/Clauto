<script lang="ts">
  import { onMount, tick, untrack, type Snippet } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import Sidebar from '../components/Sidebar.svelte';
  import ShipDialog from '../components/ShipDialog.svelte';
  import Toasts from '../components/Toasts.svelte';
  import RouteSkeleton from '../ui/RouteSkeleton.svelte';
  import TopBar from './TopBar.svelte';
  import TabBar from './TabBar.svelte';
  import OfflineBanner from './OfflineBanner.svelte';
  import CommandPalette from './CommandPalette.svelte';
  import ShortcutsDialog from './ShortcutsDialog.svelte';
  import NavGuard from './NavGuard.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import Panel from '../ui/Panel.svelte';
  import StatusSurface from './StatusSurface.svelte';
  import { app, providers, ui, toggleSidebar } from '../lib/store.svelte.ts';
  import { PROVIDER_SHORT } from '../../../shared/types.ts';
  import { route, routeKey, go } from '../lib/router.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { dur, fadeDur } from '../lib/motion.svelte.ts';
  import { shortcut } from '../lib/shortcuts.svelte.ts';
  import { pct } from '../lib/format.ts';
  import { newPrompt, shell } from '../lib/commands.svelte.ts';
  import { autopilotView, gauges } from './status.svelte.ts';
  import { trackSeen } from './seen.svelte.ts';
  import { focusTitleSoon, pageTitle, watchTitle } from './pagetitle.svelte.ts';
  import { NAV } from './nav.ts';

  let { children }: { children: Snippet } = $props();

  let main = $state<HTMLElement>();
  let statusEl = $state<HTMLButtonElement>();

  const mode = $derived(media.phone ? 'phone' : media.desktop && ui.sidebar ? 'full' : 'rail');
  const page = $derived(route.parts[0] ?? '');
  const wide = $derived(page === '' || page === '_kit');
  // Remount (and replay the page entrance) when the page changes; Settings keeps its state across sections.
  const pageKey = $derived(routeKey(route.parts));
  const skeleton = $derived(
    page === '' ? 'dashboard' : page === 'runs' && route.parts[1] ? 'run' : page === 'projects' && route.parts[1] ? 'project' : page,
  );

  // ---- title: focus the h1 on navigation, keep the top bar's copy ----------
  onMount(() => (main ? watchTitle(main, () => (media.phone ? 52 : 56)) : undefined));
  let firstRoute = true;
  let announce = $state('');
  $effect(() => {
    void pageKey;
    if (firstRoute) {
      firstRoute = false;
      return;
    }
    focusTitleSoon();
    shell.overlay = false;
    const t = setTimeout(() => (announce = pageTitle.text), 400);
    return () => clearTimeout(t);
  });

  // ---- the window title names the page, and carries the status (shows in a taskbar entry) --------
  // "Runs · Clauto", or "Working · Claude 40% · Codex 12% — Runs · Clauto" once autopilot is known.
  const pageName = $derived(pageTitle.text || NAV.find((n) => n.match === page)?.label || '');
  $effect(() => {
    const ap = autopilotView();
    const here = pageName ? `${pageName} · Clauto` : 'Clauto';
    const usage = app.state ? providers().map((p) => `${PROVIDER_SHORT[p]} ${pct(gauges(p)!.window.value)}`).join(' · ') : '';
    document.title = ap && usage ? `${ap.short} · ${usage} — ${here}` : here;
  });

  $effect(trackSeen);

  // ---- shortcuts --------------------------------------------------------------
  const noModal = () => !document.querySelector('dialog[open]') && !shell.overlay;
  // shortcut() pushes onto a reactive list, so register untracked or this effect would depend on (and loop over) the list.
  $effect(() => {
    const offs = untrack(() => [
      shortcut({ keys: ['mod+k'], allowInInput: true, label: 'Command palette', group: 'General', run: () => (ui.paletteOpen = !ui.paletteOpen) }),
      shortcut({ keys: '/', when: noModal, label: 'Focus the prompt', group: 'General', run: () => void newPrompt() }),
      shortcut({ keys: '?', when: noModal, label: 'Keyboard shortcuts', group: 'General', run: () => (ui.shortcutsOpen = true) }),
      shortcut({ keys: '[', when: () => media.desktop && noModal(), label: 'Collapse or expand the sidebar', group: 'General', run: () => toggleSidebar() }),
      ...(
        [['d', '/', 'Dashboard'], ['h', '/history', 'Board history'], ['r', '/runs', 'Runs'], ['p', '/projects', 'Projects'], ['s', '/settings', 'Settings']] as const
      ).map(([k, path, label]) => shortcut({ keys: `g ${k}`, when: noModal, label, group: 'Go to', run: () => go(path) })),
    ]);
    return () => offs.forEach((off) => off());
  });

  // ---- the navigation overlay (phone and tablet) ------------------------------
  let panel = $state<HTMLElement>();
  let overlayReturn: HTMLElement | null = null;
  $effect(() => {
    if (shell.overlay) {
      overlayReturn = document.activeElement as HTMLElement | null;
      tick().then(() => panel?.querySelector<HTMLElement>('button, a')?.focus());
    } else if (overlayReturn) {
      const r = overlayReturn;
      overlayReturn = null;
      tick().then(() => {
        if (r.isConnected && (document.activeElement === document.body || !document.activeElement)) r.focus({ preventScroll: true });
      });
    }
  });
  $effect(() => {
    if (media.desktop) untrack(() => (shell.overlay = false));
  });
  function overlayKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      shell.overlay = false;
    } else if (e.key === 'Tab' && panel) {
      const f = [...panel.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex="0"]')].filter((el) => el.offsetParent !== null);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function skipToMain(e: MouseEvent) {
    e.preventDefault();
    main?.focus();
  }
</script>

<svelte:window onkeydown={(e) => shell.overlay && overlayKey(e)} />

<div class="shell {mode}" class:dashboard={page === ''} class:overlay-open={shell.overlay}>
  <a class="skip" href="#main-content" onclick={skipToMain}>Skip to content</a>
  <div class="backdrop" aria-hidden="true"></div>

  {#if mode !== 'phone'}
    <aside class="nav" inert={shell.overlay}>
      {#if mode === 'full'}
        <Sidebar variant="full" ontoggle={() => toggleSidebar(false)} toggleLabel="Collapse sidebar" />
      {:else if media.desktop}
        <Sidebar variant="rail" ontoggle={() => toggleSidebar(true)} toggleLabel="Expand sidebar" />
      {:else}
        <Sidebar variant="rail" ontoggle={() => (shell.overlay = true)} toggleLabel="Open navigation" />
      {/if}
    </aside>
  {/if}

  <div class="col" inert={shell.overlay}>
    <TopBar bind:statusEl />
    <OfflineBanner />
    <main id="main-content" bind:this={main} tabindex="-1" class="main" aria-label="Page content">
      <!-- The loading skeleton and the first real page share one grid cell, so the skeleton fades out as the page fades in. -->
      <div class="swap">
        {#if !app.state}
          <div class="swap-item" out:fade={{ duration: fadeDur(140) }}><div class="page-wide"><RouteSkeleton route={skeleton} /></div></div>
        {:else}
          <div class="swap-item" in:fade={{ duration: fadeDur(200) }}>
            {#key pageKey}
              <div class="page-enter {wide ? 'page-wide' : 'page'}">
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

  {#if media.phone}
    <div inert={shell.overlay}><TabBar /></div>
  {/if}

  {#if shell.overlay}
    <div class="overlay">
      <button class="scrim" type="button" tabindex="-1" aria-label="Close navigation" onclick={() => (shell.overlay = false)} transition:fade={{ duration: dur(220) }}></button>
      <div class="drawer" bind:this={panel} role="dialog" aria-modal="true" aria-label="Navigation" transition:fly={{ x: -300, duration: dur(260), opacity: 1 }}>
        <Sidebar variant="full" overlay onclose={() => (shell.overlay = false)} />
      </div>
    </div>
  {/if}

  <div class="sr-only" role="status" aria-live="polite">{announce}</div>

  <StatusSurface anchor={statusEl} />
  <CommandPalette />
  <ShortcutsDialog />
  <NavGuard />
  {#if shell.ship}<ShipDialog project={shell.ship} onclose={() => (shell.ship = null)} />{/if}
  <Toasts />
</div>

<style>
  .shell {
    --gutter: max(16px, env(safe-area-inset-left), env(safe-area-inset-right));
    --topbar-h: calc(56px + env(safe-area-inset-top));
    --nav-w: 0px;
    --tabbar-h: 0px;
    min-height: 100dvh;
  }
  .shell.phone {
    --topbar-h: calc(52px + env(safe-area-inset-top));
    --tabbar-h: 56px;
  }
  .shell.rail {
    --nav-w: 72px;
    --gutter: 24px;
  }
  .shell.full {
    --nav-w: 216px;
    --gutter: 24px;
  }
  @media (min-width: 1280px) {
    .shell.rail {
      --gutter: 32px;
    }
  }
  @media (min-width: 1440px) {
    .shell.full {
      --nav-w: 224px;
    }
  }
  .nav {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 35;
    width: var(--nav-w);
    transition: width var(--dur-4) var(--ease-out);
  }
  .col {
    min-width: 0;
    margin-left: var(--nav-w);
    transition: margin-left var(--dur-4) var(--ease-out);
  }
  .main {
    padding: 20px var(--gutter) 64px;
    outline: none;
  }
  .dashboard .main { padding-top: 12px; padding-bottom: 12px; }
  .swap {
    display: grid;
  }
  .swap-item {
    grid-area: 1 / 1;
    min-width: 0;
  }
  .phone .main {
    padding-top: 12px;
    padding-bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom) + 32px);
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

  .overlay {
    position: fixed;
    inset: 0;
    z-index: 60;
  }
  .scrim {
    position: absolute;
    inset: 0;
    background: var(--scrim);
    cursor: default;
  }
  .drawer {
    position: absolute;
    inset: 0 auto 0 0;
    width: min(300px, calc(100vw - 48px));
    box-shadow: var(--e3);
    padding-top: env(safe-area-inset-top);
    background: var(--surface-2);
  }
  @media (min-width: 768px) {
    .scrim {
      backdrop-filter: var(--glass-blur-sm);
    }
  }

  /* On touch devices the tab bar slides away while a text field has focus: it never sits on the keyboard. */
  @media (pointer: coarse) {
    :global(body:has(:is(textarea, select, input:not([type='checkbox']):not([type='radio']):not([type='range'])):focus)) .shell.phone {
      --tabbar-h: 0px;
    }
  }
</style>
