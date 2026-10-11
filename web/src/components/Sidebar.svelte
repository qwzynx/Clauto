<script lang="ts">
  import { fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import Icon from './Icon.svelte';
  import UpdateButton from './UpdateButton.svelte';
  import BrandMark from '../ui/BrandMark.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import StatusDot from '../ui/StatusDot.svelte';
  import Keys from '../shell/Keys.svelte';
  import { NAV, activeIndex } from '../shell/nav.ts';
  import { autopilotView, blockedFor, readyFor, runsBusy, totalReady, workingProjectId } from '../shell/status.svelte.ts';
  import { hasUnseenEvents } from '../shell/seen.svelte.ts';
  import { app, ui } from '../lib/store.svelte.ts';
  import { route } from '../lib/router.svelte.ts';
  import { dur, fadeDur } from '../lib/motion.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { newPrompt } from '../lib/commands.svelte.ts';
  import { setTheme, theme as themeStore } from '../lib/prefs.svelte.ts';

  // The navigation, shown in the popup the top bar's menu button opens.

  const idx = $derived(activeIndex(route.parts[0]));
  const theme = $derived(themeStore.pref);
  const link = $derived(app.link);
  const linkTone = $derived(link === 'live' ? 'good' : link === 'reconnecting' ? 'warning' : 'critical');
  const linkText = $derived(link === 'live' ? 'Live' : link === 'reconnecting' ? 'Reconnecting…' : 'Offline');
  const working = $derived(workingProjectId());
  const projectId = $derived(route.parts[0] === 'projects' && route.parts[1] && route.parts[1] !== 'new' ? Number(route.parts[1]) : null);
  const newEvents = $derived(hasUnseenEvents());
  const busy = $derived(runsBusy());
  const ready = $derived(totalReady());
  const ap = $derived(autopilotView());

  const THEMES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const;
  function cycleTheme() {
    const next = THEMES[(THEMES.findIndex(([k]) => k === theme) + 1) % 3][0];
    setTheme(next);
  }
  const themeLabel = $derived(THEMES.find(([k]) => k === theme)?.[1] ?? 'System');
</script>

{#snippet badges(id: string)}
  {#if id === 'history' && newEvents}
    <span class="newdot" role="img" aria-label="New board activity"></span>
  {:else if id === 'runs' && busy}
    <Spinner size={12} label="A run is in progress" />
  {:else if id === 'projects' && ready > 0}
    <span class="badge badge-usage tabular" aria-label="{ready} ready to push">{ready}</span>
  {/if}
{/snippet}

<nav class="side full" aria-label="Main">
  <div class="head">
    <a class="brand" href="#/" aria-label="Clauto, dashboard"><BrandMark size={28} /><span>Clauto</span></a>
    <button class="btn btn-ghost btn-icon btn-sm theme-btn" type="button" onclick={cycleTheme} aria-label="Theme: {themeLabel}. Change" use:tooltip={{ text: `Theme: ${themeLabel}`, placement: 'bottom' }}>
      {#key theme}
        <span class="theme-ico"><Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'monitor'} size={18} /></span>
      {/key}
    </button>
  </div>

  <div class="actions">
    <button class="qa" type="button" aria-label="Search and commands" onclick={() => (ui.paletteOpen = true)}>
      <Icon name="search" size={16} /><span class="qa-l">Search…</span><Keys keys="mod+k" />
    </button>
    <button class="qa" type="button" aria-label="New prompt" onclick={() => void newPrompt()}>
      <Icon name="pencil" size={16} /><span class="qa-l">New prompt</span><Keys keys="/" />
    </button>
  </div>

  <ul class="navlist" style="--idx: {idx}">
    <li class="bar-li" aria-hidden="true"><span class="bar" class:off={idx < 0}></span></li>
    {#each NAV as item, i (item.id)}
      {@const active = route.parts[0] === item.match || (!route.parts[0] && item.match === '')}
      <li class="stagger" style="--i: {i}">
        <a href={item.href} class="nav-item" class:active aria-current={active ? 'page' : undefined}>
          <Icon name={item.icon} size={18} />
          <span class="lbl">{item.label}</span>
          <span class="nb">{@render badges(item.id)}</span>
        </a>
      </li>
    {/each}
  </ul>

  <div class="plabel t-label" id="side-projects">Projects</div>
  <ol class="plist" aria-labelledby="side-projects">
    {#each app.state?.projects ?? [] as p, i (p.id)}
      {@const blocked = blockedFor(p.id)}
      {@const rdy = readyFor(p.id)}
      <li animate:flip={{ duration: dur(240) }} in:fade={{ duration: fadeDur(180) }} out:fade={{ duration: fadeDur(120) }}>
        <a href="#/projects/{p.id}" class="prow" class:current={projectId === p.id} class:off={!p.enabled} aria-current={projectId === p.id ? 'page' : undefined}>
          <span class="pn tabular">{i + 1}</span>
          <span class="pname">{p.name}</span>
          <span class="pglyphs">
            {#if working === p.id}<Spinner size={12} label="Autopilot is working here" />{/if}
            {#if blocked > 0}<span class="blocked tabular" aria-label="{blocked} blocked"><Icon name="block" size={12} />{blocked}</span>{/if}
            {#if rdy > 0}<span class="badge badge-usage tabular" aria-label="{rdy} ready to push">{rdy}</span>{/if}
            {#if !p.enabled}<span class="paused">paused</span>{/if}
          </span>
        </a>
      </li>
    {/each}
    <li>
      <a href="#/projects/new" class="prow add"><span class="pn"><Icon name="plus" size={14} /></span><span class="pname">Add project</span></a>
    </li>
  </ol>

  <div class="foot">
    <UpdateButton />
    <div class="conn-row">
      <StatusDot tone={linkTone} label={linkText} />
      <span class="conn-t">{linkText}</span>
      <button class="btn btn-ghost btn-icon btn-xs" type="button" onclick={() => (ui.shortcutsOpen = true)} aria-label="Keyboard shortcuts" use:tooltip={{ text: 'Keyboard shortcuts', placement: 'top' }}>
        <Icon name="keyboard" size={16} />
      </button>
    </div>
    <p class="ver">v{app.state?.version ?? ''} · <a href="#/privacy" aria-current={route.parts[0] === 'privacy' ? 'page' : undefined}>Data stays on this machine</a></p>
  </div>
</nav>

<style>
  .side {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
    background: linear-gradient(160deg, var(--surface-1), var(--surface-2) 60%);
  }
  .newdot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--usage);
    animation: pop-in var(--dur-3) var(--ease-spring);
  }
  /* The sliding current-location bar: one element moved by transform. */
  .navlist {
    position: relative;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .bar-li {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .bar {
    position: absolute;
    left: 0;
    top: 0;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--focus);
    transform: translateY(calc(var(--idx) * var(--step)));
    transition:
      transform 260ms var(--ease-in-out),
      opacity var(--dur-2);
    pointer-events: none;
  }
  .bar.off {
    opacity: 0;
  }

  /* ---- full ---- */
  .full {
    padding: 20px 14px 16px;
    gap: 0;
  }
  .full .navlist {
    --step: 42px;
  }
  .full .bar {
    left: -8px;
    top: 8px;
    height: 24px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 0 24px 4px;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    border-radius: var(--r-md);
    font-size: calc(22px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: -0.04em;
    color: var(--ink-1);
  }
  /* The theme button swaps its icon with a small turn. */
  .theme-btn {
    display: inline-grid;
  }
  .theme-ico {
    grid-area: 1 / 1;
    display: inline-flex;
    animation: theme-turn var(--dur-4) var(--ease-spring);
  }
  @keyframes theme-turn {
    from {
      opacity: 0;
      transform: rotate(-90deg) scale(0.6);
    }
  }
  /* The destinations arrive one after another as the popup opens. */
  .stagger {
    --rise: 6px;
    animation: rise var(--dur-4) var(--ease-out) backwards;
    animation-delay: calc(60ms + var(--i) * 28ms);
  }
  .actions {
    display: grid;
    gap: 6px;
    margin-bottom: 14px;
  }
  .qa {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface-1);
    color: var(--ink-2);
    font-size: calc(13.5px * var(--fs, 1));
    text-align: left;
    white-space: nowrap;
    transition:
      background-color var(--dur-2),
      border-color var(--dur-2);
  }
  .qa:hover {
    background: var(--hover);
    border-color: var(--line-strong);
    color: var(--ink-1);
  }
  .qa :global(svg) {
    flex-shrink: 0;
    color: var(--ink-3);
  }
  .qa:hover :global(svg) {
    color: var(--ink-1);
  }
  .qa-l {
    flex: 1;
    min-width: 0;
  }
  .nav-item {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    margin-bottom: 2px;
    padding: 0 10px;
    border-radius: var(--r-md);
    color: var(--ink-2);
    font-size: calc(14px * var(--fs, 1));
    font-weight: 500;
    transition:
      background-color var(--dur-2),
      color var(--dur-2);
  }
  .nav-item:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .nav-item.active {
    background: var(--usage-wash);
    color: var(--usage-ink);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--usage) 18%, transparent);
    font-weight: 600;
  }
  .lbl {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nb {
    display: inline-flex;
    align-items: center;
    min-width: 12px;
    justify-content: flex-end;
  }
  .plabel {
    margin: 18px 10px 6px;
    color: var(--ink-3);
  }
  .plist {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .prow {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 34px;
    padding: 0 10px;
    border-radius: var(--r-md);
    color: var(--ink-2);
    font-size: calc(13.5px * var(--fs, 1));
    transition: background-color var(--dur-2);
  }
  .prow:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .prow.current {
    background: var(--hover);
    color: var(--ink-1);
    font-weight: 550;
  }
  .prow.off .pname {
    color: var(--ink-3);
  }
  .pn {
    display: inline-flex;
    justify-content: center;
    width: 16px;
    flex-shrink: 0;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .pname {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pglyphs {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .blocked {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
    color: var(--critical-ink);
  }
  .paused {
    font-size: calc(11px * var(--fs, 1));
    color: var(--ink-3);
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: 999px;
    line-height: calc(16px * var(--fs, 1));
  }
  .prow.add {
    color: var(--ink-3);
  }
  .foot {
    padding: 12px 4px 0;
    margin-top: 8px;
    border-top: 1px solid var(--line-subtle);
  }
  .conn-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .conn-t {
    flex: 1;
  }
  .ver {
    margin: 0 0 0 16px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
  /* A link inside a line of small text: underlined, so it is not told apart by color alone. */
  .ver a {
    border-radius: 3px;
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 2px;
  }
  .ver a:hover,
  .ver a[aria-current='page'] {
    color: var(--ink-1);
  }

  @media (pointer: coarse) {
    .full .navlist {
      --step: 46px;
    }
    .full .bar {
      top: 10px;
    }
    .nav-item,
    .qa {
      min-height: 44px;
    }
    .prow {
      min-height: 44px;
    }
    /* A bigger hit area for the inline link, without moving the line. */
    .ver a {
      display: inline-block;
      padding-block: 14px;
      margin-block: -14px;
    }
  }
</style>
