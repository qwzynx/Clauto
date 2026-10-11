<script lang="ts">
  import { fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import Icon from './Icon.svelte';
  import UpdateButton from './UpdateButton.svelte';
  import Segmented from './Segmented.svelte';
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

  // The navigation: the full sidebar (≥1280 and the tablet/phone overlay) or the 72px rail.
  let {
    variant = 'full',
    overlay = false,
    onclose = undefined,
    ontoggle = undefined,
    toggleLabel = 'Collapse sidebar',
  }: {
    variant?: 'full' | 'rail';
    /** Shown in the overlay: the toggle closes it. */
    overlay?: boolean;
    onclose?: () => void;
    /** Rail: expand / open the overlay. Full: collapse. */
    ontoggle?: () => void;
    toggleLabel?: string;
  } = $props();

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

{#if variant === 'rail'}
  <nav class="side rail" aria-label="Main">
    <a class="brand-link" href="#/" aria-label="Clauto, dashboard"><BrandMark size={32} /></a>
    <button class="railbtn" type="button" onclick={ontoggle} aria-label={toggleLabel} use:tooltip={{ text: toggleLabel, placement: 'right' }}>
      <Icon name="panel-left" size={18} />
    </button>
    <ul class="navlist" style="--idx: {idx}">
      <li class="bar-li" aria-hidden="true"><span class="bar" class:off={idx < 0}></span></li>
      {#each NAV as item (item.id)}
        {@const active = route.parts[0] === item.match || (!route.parts[0] && item.match === '')}
        <li>
          <a href={item.href} class="rail-item" class:active aria-current={active ? 'page' : undefined}>
            <span class="rail-ico">
              <Icon name={item.icon} size={20} />
              <span class="rail-badge">{@render badges(item.id)}</span>
            </span>
            <span class="rail-lbl">{item.short}</span>
          </a>
        </li>
      {/each}
    </ul>
    <div class="grow"></div>
    <div class="rail-foot">
      <UpdateButton compact />
      <span class="conn" use:tooltip={{ text: `${linkText}${ap ? ` · ${ap.headline}` : ''}`, placement: 'right' }}>
        <StatusDot tone={linkTone} label={linkText} />
      </span>
      <button class="railbtn" type="button" onclick={cycleTheme} aria-label="Theme: {themeLabel}. Change" use:tooltip={{ text: `Theme: ${themeLabel}`, placement: 'right' }}>
        <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'sliders'} size={18} />
      </button>
      <button class="railbtn" type="button" onclick={() => (ui.shortcutsOpen = true)} aria-label="Keyboard shortcuts" use:tooltip={{ text: 'Keyboard shortcuts', placement: 'right' }}>
        <Icon name="keyboard" size={18} />
      </button>
      <a class="railbtn" href="#/privacy" aria-label="Privacy policy. Data stays on this machine" aria-current={route.parts[0] === 'privacy' ? 'page' : undefined} use:tooltip={{ text: 'Privacy · data stays on this machine', placement: 'right' }}>
        <Icon name="shield" size={18} />
      </a>
    </div>
  </nav>
{:else}
  <nav class="side full" aria-label="Main">
    <div class="head">
      <a class="brand" href="#/" aria-label="Clauto, dashboard"><BrandMark size={28} /><span>Clauto</span></a>
      <button
        class="btn btn-ghost btn-icon btn-sm"
        type="button"
        onclick={overlay ? onclose : ontoggle}
        aria-label={overlay ? 'Close navigation' : toggleLabel}
        use:tooltip={overlay ? 'Close' : { text: toggleLabel, placement: 'bottom' }}
      >
        <Icon name={overlay ? 'close' : 'panel-left'} size={18} />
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
      {#each NAV as item (item.id)}
        {@const active = route.parts[0] === item.match || (!route.parts[0] && item.match === '')}
        <li>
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
      <div class="foot-ctl">
        <Segmented options={THEMES} value={theme} label="Theme" size="sm" fit onchange={setTheme} />
      </div>
    </div>
  </nav>
{/if}

<style>
  .side {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
    background: linear-gradient(160deg, var(--surface-1), var(--surface-2) 60%);
    border-right: 1px solid var(--line);
  }
  .grow {
    flex: 1;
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
    left: -12px;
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
    margin: 0 0 10px 16px;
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
  .foot-ctl :global(.seg) {
    width: 100%;
  }
  .foot-ctl {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  /* ---- rail ---- */
  .rail {
    align-items: center;
    padding: 12px 0;
    gap: 6px;
  }
  .rail .bar {
    top: 10px;
    height: 34px;
  }
  .rail .navlist {
    --step: 58px;
    width: 100%;
    margin-top: 10px;
  }
  .brand-link {
    display: inline-flex;
    border-radius: var(--r-md);
  }
  .railbtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: var(--r-md);
    color: var(--ink-3);
    transition:
      background-color var(--dur-2),
      color var(--dur-2);
  }
  .railbtn:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .rail-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    height: 54px;
    margin: 0 6px 4px;
    border-radius: var(--r-md);
    color: var(--ink-3);
    transition:
      background-color var(--dur-2),
      color var(--dur-2);
  }
  .rail-item:hover,
  .rail-item.active {
    background: var(--usage-wash);
    color: var(--usage-ink);
  }
  .rail-ico {
    position: relative;
    display: inline-flex;
  }
  .rail-badge {
    position: absolute;
    top: -5px;
    right: -9px;
    display: inline-flex;
  }
  .rail-lbl {
    /* the 72px rail: labels follow the text size only up to 115% */
    font-size: calc(11px * min(var(--fs, 1), 1.15));
    line-height: calc(13px * min(var(--fs, 1), 1.15));
    font-weight: 550;
  }
  .rail-foot {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .conn {
    display: inline-flex;
    padding: 8px;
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
    .railbtn {
      width: 44px;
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
