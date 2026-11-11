<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import Segmented from '../components/Segmented.svelte';
  import UpdateButton from '../components/UpdateButton.svelte';
  import BrandMark from '../ui/BrandMark.svelte';
  import Popover from '../ui/Popover.svelte';
  import StatusDot from '../ui/StatusDot.svelte';
  import Keys from './Keys.svelte';
  import { app, ui } from '../lib/store.svelte.ts';
  import { layout, media } from '../lib/media.svelte.ts';
  import { go } from '../lib/router.svelte.ts';
  import { newPrompt } from '../lib/commands.svelte.ts';
  import { setTheme, theme, type Theme } from '../lib/prefs.svelte.ts';
  import { install, promptInstall } from '../lib/install.svelte.ts';

  // The app's own menu, opened from the Clauto mark at the start of the top bar (a sheet on a phone): updates, theme,
  // and the few app-wide actions that have no page of their own. A dot on the mark says an update is waiting.
  // `compact`: the mark alone (the Cockpit's folded sidebar).
  let { compact = false }: { compact?: boolean } = $props();
  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();

  const update = $derived(app.state?.update);
  const hasUpdate = $derived(!!update?.canUpdate && update.state !== 'updating' && update.state !== 'restarting');
  const link = $derived(app.link);
  const linkTone = $derived(link === 'live' ? 'good' : link === 'reconnecting' ? 'warning' : 'critical');
  const linkText = $derived(link === 'live' ? 'Live' : link === 'reconnecting' ? 'Reconnecting…' : 'Offline');

  // On a phone or tablet that hasn't installed Clauto: Chrome's install dialog, or the secure address to install from.
  const offerInstall = $derived(media.coarse && !install.installed && (install.canPrompt || !!install.secureUrl));
  function installApp() {
    if (install.canPrompt) void promptInstall();
    else if (install.secureUrl) location.assign(install.secureUrl);
  }

  /** Close the menu, then do the thing (it may open a dialog of its own or change the page). */
  function run(fn: () => void) {
    open = false;
    fn();
  }
</script>

<button
  bind:this={trigger}
  type="button"
  class="brand-btn"
  class:compact
  aria-haspopup="dialog"
  aria-expanded={open}
  aria-label={hasUpdate ? 'Clauto menu, an update is available' : 'Clauto menu'}
  onclick={() => (open = !open)}
>
  <span class="mark">
    <BrandMark size={26} />
    {#if hasUpdate}<span class="udot" aria-hidden="true"></span>{/if}
  </span>
  <span class="word">Clauto</span>
  <span class="chev" aria-hidden="true"><Icon name="down" size={14} /></span>
</button>

<Popover bind:open anchor={trigger} placement="bottom-start" width={316} sheetOnPhone title="Clauto" label="Clauto menu">
  <div class="am">
    <div class="am-head">
      {#if !media.phone}<BrandMark size={34} />{/if}
      <div class="am-id">
        {#if !media.phone}<strong>Clauto</strong>{/if}
        <span class="tabular">Version {app.state?.version ?? ''}</span>
      </div>
      <span class="am-link"><StatusDot tone={linkTone} size="sm" label={linkText} /><span>{linkText}</span></span>
    </div>

    <UpdateButton card />

    <div class="am-theme">
      <span class="am-l" id="am-theme-l">Theme</span>
      <Segmented size="sm" label="Theme" options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const} value={theme.pref} onchange={(t: Theme) => setTheme(t)} />
    </div>

    <div class="am-list">
      {#if offerInstall}
        <button type="button" class="am-item" onclick={() => run(installApp)}>
          <Icon name="download" size={16} /><span class="lbl">{install.canPrompt ? 'Install app' : 'Install app · open the secure address'}</span>
        </button>
      {/if}
      {#if layout.dock}
        <!-- The tab bar holds five destinations; Insights is the sixth, so it lives here. -->
        <button type="button" class="am-item" onclick={() => run(() => go('/insights'))}>
          <Icon name="chart" size={16} /><span class="lbl">Insights</span>
        </button>
      {/if}
      <button type="button" class="am-item" onclick={() => run(() => void newPrompt())}>
        <Icon name="pencil" size={16} /><span class="lbl">New prompt</span><Keys keys="/" />
      </button>
      <button type="button" class="am-item" onclick={() => run(() => (ui.paletteOpen = true))}>
        <Icon name="search" size={16} /><span class="lbl">Search and commands</span><Keys keys="mod+k" />
      </button>
      {#if !media.coarse}
        <button type="button" class="am-item" onclick={() => run(() => (ui.shortcutsOpen = true))}>
          <Icon name="keyboard" size={16} /><span class="lbl">Keyboard shortcuts</span><Keys keys="?" />
        </button>
      {/if}
      <button type="button" class="am-item" onclick={() => run(() => go('/privacy'))}>
        <Icon name="shield" size={16} /><span class="lbl">Privacy · data stays on this machine</span>
      </button>
    </div>
  </div>
</Popover>

<style>
  /* The mark, the name and a chevron: one pill, like the nav beside it. */
  .brand-btn {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    margin-left: -6px;
    padding: 0 10px 0 5px;
    border-radius: var(--r-full);
    color: var(--ink-1);
    transition:
      background-color var(--dur-2),
      box-shadow var(--dur-2);
  }
  .brand-btn:hover,
  .brand-btn[aria-expanded='true'] {
    background: var(--hover);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
  }
  .brand-btn:active .mark {
    transform: scale(0.92);
  }
  .mark {
    position: relative;
    display: inline-flex;
    transition: transform var(--dur-2) var(--ease-spring);
  }
  .udot {
    position: absolute;
    top: -3px;
    right: -3px;
    width: 9px;
    height: 9px;
    border-radius: var(--r-full);
    background: var(--usage);
    box-shadow: 0 0 0 2px var(--bg);
    animation: pop-in var(--dur-3) var(--ease-spring);
  }
  .word {
    font-size: calc(15px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.03em;
  }
  .chev {
    display: inline-flex;
    margin-left: -2px;
    color: var(--ink-3);
    transition: transform var(--dur-3) var(--ease-out);
  }
.brand-btn.compact {
    margin-left: 0;
    padding: 5px;
  }
  .brand-btn.compact .word,
  .brand-btn.compact .chev {
    display: none;
  }
  .brand-btn[aria-expanded='true'] .chev {
    transform: rotate(180deg);
  }
  /* Beside the nav on a narrower window, and on a phone: the mark and the chevron alone. */
  @media (max-width: 1023.98px) {
    .word {
      display: none;
    }
  }
  @media (pointer: coarse) {
    .brand-btn {
      min-height: 44px;
    }
  }

  .am {
    display: grid;
    gap: 12px;
    padding: 6px 4px 4px;
  }
  .am-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .am-id {
    display: grid;
    flex: 1;
    min-width: 0;
    line-height: calc(18px * var(--fs, 1));
  }
  .am-id strong {
    font-size: calc(15px * var(--fs, 1));
    letter-spacing: -0.02em;
  }
  .am-id span {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .am-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    padding: 2px 10px;
    border-radius: var(--r-full);
    background: var(--surface-2);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-2);
  }
  .am-theme {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 2px;
  }
  .am-l {
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-2);
  }
  .am-list {
    display: grid;
    gap: 2px;
    margin: 0 -4px;
    padding-top: 8px;
    border-top: 1px solid var(--line-subtle);
  }
  .am-item {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 36px;
    padding: 0 10px;
    border-radius: var(--r-md);
    color: var(--ink-2);
    font-size: calc(13.5px * var(--fs, 1));
    text-align: left;
    transition:
      background-color var(--dur-2),
      color var(--dur-2);
  }
  .lbl {
    flex: 1;
    min-width: 0;
  }
  .am-item :global(svg) {
    flex-shrink: 0;
    color: var(--ink-3);
    transition: color var(--dur-2);
  }
  .am-item:hover,
  .am-item:focus-visible {
    background: var(--hover);
    color: var(--ink-1);
  }
  .am-item:hover :global(svg) {
    color: var(--ink-1);
  }
  .am-item:focus-visible {
    outline-offset: -2px;
  }
  @media (pointer: coarse) {
    .am-item {
      min-height: 44px;
    }
  }
</style>
