<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
  import { FitAddon } from '@xterm/addon-fit';
  import '@xterm/xterm/css/xterm.css';
  import Icon from '../components/Icon.svelte';
  import TermKeys, { keySequence, withMods, type Mods } from '../components/terminal/TermKeys.svelte';
  import Popover from '../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../ui/Menu.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { app, toast } from '../lib/store.svelte.ts';
  import { go } from '../lib/router.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { effectiveTheme, PREF, readPref, writePref } from '../lib/prefs.svelte.ts';
  import { monogram } from '../lib/monogram.ts';
  import { projectIcon } from '../lib/projectIcon.ts';
  import { loadTerminal, setTerminalEnabled, term as access } from '../lib/terminal.svelte.ts';
  import { TermLink, type LinkStatus } from '../lib/termlink.ts';
  import type { TerminalSession } from '../../../shared/types.ts';

  // A shell in the project's folder, on the computer running Clauto, full screen. Built for a phone first: the page
  // follows the visible area above the keyboard, and a row of keys supplies what a phone keyboard lacks.
  let { projectId }: { projectId: number } = $props();

  const project = $derived(app.state?.projects.find((p) => p.id === projectId) ?? null);
  const mark = $derived(monogram(project?.name ?? '?'));
  // The folder, from ~, with only its last two parts when it is long: on a phone the name at the end is what tells them apart.
  const shortDir = $derived.by(() => {
    const d = (project?.dir ?? '').replace(/^\/(home|Users)\/[^/]+/, '~');
    const parts = d.split('/').filter(Boolean);
    return d.length > 32 && parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : d;
  });

  let host = $state<HTMLDivElement>();
  let status = $state<LinkStatus>('connecting');
  let exitCode = $state<number | null | undefined>(undefined);
  let failure = $state('');
  let session = $state<TerminalSession | null>(null);
  let mods = $state<Mods>({ ctrl: false, alt: false });
  let menuOpen = $state(false);
  let menuBtn = $state<HTMLButtonElement>();
  let confirmEnd = $state(false);
  let enabling = $state(false);
  /** This device asked for the end, so the exit code (a hangup) means nothing to show. */
  let endedHere = $state(false);
  let fontSize = $state(readPref<number>(PREF.termFont, 0) || (media.phone ? 13 : 14));
  // The keys row is for touch screens; a desktop has the keys already.
  const showKeys = $derived(media.coarse || media.phone);

  let xterm: XTerm | null = null;
  let fit: FitAddon | null = null;
  let link: TermLink | null = null;

  // ---- colors: the app's surfaces, and an ANSI palette tuned for each theme -------------------
  const PALETTES = {
    light: {
      black: '#1f2328', red: '#c4302b', green: '#1a7f37', yellow: '#8a5a00', blue: '#1f66c1', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
      brightBlack: '#57606a', brightRed: '#d1242f', brightGreen: '#2a8f4a', brightYellow: '#a36b00', brightBlue: '#367ee9', brightMagenta: '#9a6af0', brightCyan: '#2a8fa0', brightWhite: '#8c959f',
    },
    dark: {
      black: '#3b4250', red: '#ff7b72', green: '#3fd18f', yellow: '#f5c04a', blue: '#6aa8ff', magenta: '#c39bff', cyan: '#4fd1d9', white: '#c9d1d9',
      brightBlack: '#6b7686', brightRed: '#ffa198', brightGreen: '#69e0a8', brightYellow: '#ffd479', brightBlue: '#9cc4ff', brightMagenta: '#d7b8ff', brightCyan: '#7fe3ea', brightWhite: '#f0f3f6',
    },
  } as const;

  function themeFor(el: HTMLElement): ITheme {
    const css = getComputedStyle(el);
    const v = (name: string) => css.getPropertyValue(name).trim();
    const t = effectiveTheme();
    return {
      ...PALETTES[t],
      background: v('--term-bg'),
      foreground: v('--ink-1'),
      cursor: v('--usage'),
      cursorAccent: v('--term-bg'),
      selectionBackground: t === 'dark' ? 'rgba(106,168,255,0.32)' : 'rgba(54,126,233,0.22)',
      scrollbarSliderBackground: t === 'dark' ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.14)',
      scrollbarSliderHoverBackground: t === 'dark' ? 'rgba(255,255,255,0.24)' : 'rgba(0,0,0,0.24)',
      scrollbarSliderActiveBackground: t === 'dark' ? 'rgba(255,255,255,0.32)' : 'rgba(0,0,0,0.32)',
    };
  }
  $effect(() => {
    void effectiveTheme();
    if (xterm && host) untrack(() => (xterm!.options.theme = themeFor(host!)));
  });

  $effect(() => {
    document.title = `Terminal · ${project?.name ?? 'Project'} · Clauto`;
  });

  // ---- the visible area: above the on-screen keyboard -----------------------------------------
  let vvh = $state(0);
  let vvTop = $state(0);
  function trackViewport() {
    const vv = window.visualViewport;
    const update = () => {
      vvh = vv ? vv.height : window.innerHeight;
      vvTop = vv ? vv.offsetTop : 0;
    };
    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }

  // ---- the terminal ------------------------------------------------------------------------------
  function refit() {
    if (!xterm || !fit || !host || !host.clientWidth) return;
    fit.fit();
    link?.resize(xterm.cols, xterm.rows);
  }

  function send(data: string) {
    if (status !== 'live' && status !== 'reconnecting') return;
    link?.send(data);
  }

  function typed(data: string) {
    if (mods.ctrl || mods.alt) {
      data = withMods(data, mods);
      mods = { ctrl: false, alt: false };
    }
    send(data);
  }

  function key(k: string) {
    const appCursor = xterm?.modes.applicationCursorKeysMode ?? false;
    send(keySequence(k, mods, appCursor));
    if (mods.ctrl || mods.alt) mods = { ctrl: false, alt: false };
    xterm?.focus();
  }

  async function paste() {
    menuOpen = false;
    try {
      const text = await navigator.clipboard.readText();
      // Through xterm, so bracketed paste is honored and the shell doesn't run it line by line.
      if (text) xterm?.paste(text);
    } catch {
      toast('warn', "Couldn't read the clipboard", 'Allow Clauto to read the clipboard, or long-press in the terminal and paste.');
    }
    xterm?.focus();
  }

  function setFont(size: number) {
    fontSize = Math.max(9, Math.min(24, size));
    writePref(PREF.termFont, fontSize);
    if (xterm) {
      xterm.options.fontSize = fontSize;
      refit();
    }
  }

  async function start() {
    exitCode = undefined;
    failure = '';
    endedHere = false;
    status = 'connecting';
    const o = await loadTerminal();
    if (!o) {
      status = 'refused';
      failure = access.error || 'Clauto did not answer.';
      return;
    }
    if (!o.access.ok) {
      status = 'refused';
      return;
    }
    await tick();
    if (!xterm) return;
    link?.close();
    link = new TermLink({
      snapshot: (screen) => {
        xterm!.reset();
        xterm!.write(screen, () => xterm!.scrollToBottom());
      },
      output: (data) => xterm!.write(data),
      status: (s, d) => {
        status = s;
        if (s === 'ended') {
          exitCode = d?.code;
          failure = d?.reason ?? '';
          void loadTerminal();
        }
        if (s === 'refused') {
          failure = d?.reason ?? '';
          void loadTerminal();
        }
      },
      session: (s) => (session = s),
    });
    await link.open(projectId, xterm.cols, xterm.rows);
    if (!media.coarse) xterm.focus();
  }

  async function turnOn() {
    enabling = true;
    try {
      await setTerminalEnabled(true);
      await start();
    } catch (e) {
      toast('error', "Couldn't turn the terminal on", (e as Error).message);
    } finally {
      enabling = false;
    }
  }

  async function endShell() {
    confirmEnd = false;
    endedHere = true;
    await link?.end();
  }

  function leave() {
    if (history.length > 1) history.back();
    else go(`/projects/${projectId}`);
  }

  onMount(() => {
    const offViewport = trackViewport();
    let disposed = false;
    let ro: ResizeObserver | null = null;
    void (async () => {
      // Measure with the real font, or the grid comes out the wrong size until the next resize.
      await document.fonts?.load(`${fontSize}px "JetBrains Mono Variable"`).catch(() => {});
      if (disposed || !host) return;
      xterm = new XTerm({
        fontFamily: '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize,
        lineHeight: 1.15,
        cursorBlink: true,
        cursorStyle: 'bar',
        cursorInactiveStyle: 'outline',
        scrollback: 3000,
        allowProposedApi: false,
        macOptionIsMeta: true,
        smoothScrollDuration: media.coarse ? 0 : 80,
        theme: themeFor(host),
        screenReaderMode: false,
      });
      fit = new FitAddon();
      xterm.loadAddon(fit);
      xterm.open(host);
      fit.fit();
      xterm.onData(typed);
      // Binary input (some mouse reports) arrives as Latin-1 text: it goes up as is.
      xterm.onBinary((d) => send(d));
      ro = new ResizeObserver(() => requestAnimationFrame(refit));
      ro.observe(host);
      await start();
    })();
    return () => {
      disposed = true;
      offViewport();
      ro?.disconnect();
      link?.close();
      xterm?.dispose();
      xterm = null;
    };
  });

  const statusText = $derived(
    { connecting: 'Connecting', live: 'Live', reconnecting: 'Reconnecting', ended: 'Ended', refused: 'Closed' }[status],
  );

  const menuItems = $derived<MenuItem[]>([
    { id: 'paste', label: 'Paste', icon: 'clipboard', disabled: status !== 'live' },
    { id: 'bigger', label: 'Larger text', icon: 'plus', meta: `${fontSize}px`, separator: true },
    { id: 'smaller', label: 'Smaller text', icon: 'minus' },
    { id: 'project', label: 'Open the project', icon: 'folder', separator: true },
    { id: 'end', label: 'End the shell', icon: 'stop', danger: true, separator: true, disabled: status === 'ended' || status === 'refused', description: 'Leaving keeps it running. It ends after an hour with no one watching.' },
  ]);
  function pick(item: MenuItem) {
    menuOpen = false;
    if (item.id === 'paste') void paste();
    else if (item.id === 'bigger') setFont(fontSize + 1);
    else if (item.id === 'smaller') setFont(fontSize - 1);
    else if (item.id === 'project') go(`/projects/${projectId}`);
    else if (item.id === 'end') confirmEnd = true;
  }

  const refusal = $derived(access.overview && !access.overview.access.ok ? access.overview.access : null);
  const refusalTitle = $derived(
    !refusal
      ? "The terminal didn't open"
      : ({
          off: 'Terminal is off for your other devices',
          lan: 'Open the terminal over Tailscale',
          'not-owner': 'Not one of your devices',
          shared: 'Not one of your devices',
          tagged: 'Not one of your devices',
          tailscale: "Couldn't confirm this device",
          unsupported: 'No terminal on this computer',
        } as const)[refusal.code],
  );
</script>

<div class="term-page" style:--vvh={vvh ? `${vvh}px` : '100dvh'} style:--vvtop="{vvTop}px">
  <header class="bar">
    <button type="button" class="btn btn-ghost btn-icon" aria-label="Back" onclick={leave}><Icon name="chevron-left" size={20} /></button>
    <span class="pmark" style="--c: {mark.color}" aria-hidden="true" use:projectIcon={projectId}>{mark.letters}</span>
    <div class="who">
      <h1 class="name">{project?.name ?? 'Terminal'}</h1>
      <p class="dir" title={project?.dir}>{shortDir || 'this computer'}</p>
    </div>
    <span class="state s-{status}" role="status" aria-live="polite">
      {#if status === 'connecting' || status === 'reconnecting'}<Spinner size={12} />{:else}<span class="dot" aria-hidden="true"></span>{/if}
      <span class="state-text">{statusText}</span>
    </span>
    <button type="button" class="btn btn-ghost btn-icon" aria-label="Terminal menu" aria-haspopup="menu" aria-expanded={menuOpen} bind:this={menuBtn} onclick={() => (menuOpen = !menuOpen)}>
      <Icon name="more" size={20} />
    </button>
  </header>

  <div class="screen" class:dim={status === 'refused'}>
    <div class="xterm-host" bind:this={host}></div>

    {#if status === 'refused'}
      <div class="overlay">
        <div class="card" role="alert">
          <span class="badge"><Icon name={refusal?.code === 'off' ? 'shield' : 'lock'} size={22} /></span>
          <h2>{refusalTitle}</h2>
          {#if refusal?.code === 'off'}
            <p>Turn it on to open a shell on the computer running Clauto from this device, in {project?.name ?? 'this project'}'s folder.</p>
            <p class="fine">Only devices signed in to the same Tailscale account as this computer can open it, and each new shell shows a notification there. A PIN sign-in never can.</p>
            <div class="actions">
              <button type="button" class="btn btn-primary" disabled={enabling} onclick={turnOn}>{#if enabling}<Spinner size={14} />{/if}Turn on for my devices</button>
              <button type="button" class="btn btn-ghost" onclick={leave}>Not now</button>
            </div>
          {:else if refusal?.code === 'lan'}
            <p>{refusal.reason}</p>
            <div class="actions">
              <button type="button" class="btn btn-primary" onclick={() => go('/settings/access')}>Set up phone access</button>
              <button type="button" class="btn btn-ghost" onclick={leave}>Back</button>
            </div>
          {:else if refusal?.code === 'tailscale' || !refusal}
            <p>{refusal?.reason ?? failure}</p>
            <div class="actions">
              <button type="button" class="btn btn-secondary" onclick={start}><Icon name="refresh" size={16} />Try again</button>
              <button type="button" class="btn btn-ghost" onclick={leave}>Back</button>
            </div>
          {:else}
            <p>{refusal.reason}</p>
            <div class="actions"><button type="button" class="btn btn-secondary" onclick={leave}>Back</button></div>
          {/if}
        </div>
      </div>
    {:else if status === 'ended'}
      <div class="ended-bar" role="status">
        <span>{failure || (endedHere ? 'You ended the shell.' : exitCode === null || exitCode === undefined ? 'The shell ended.' : exitCode === 0 ? 'The shell exited.' : `The shell exited with code ${exitCode}.`)}</span>
        <button type="button" class="btn btn-primary btn-sm" onclick={start}><Icon name="refresh" size={14} />New shell</button>
      </div>
    {/if}
  </div>

  {#if showKeys && status !== 'refused'}
    <TermKeys bind:mods onkey={key} ontext={(t) => { typed(t); xterm?.focus(); }} onpaste={paste} disabled={status !== 'live' && status !== 'reconnecting'} />
  {/if}
</div>

<Popover bind:open={menuOpen} anchor={menuBtn} placement="bottom-end" width={260} sheetOnPhone title="Terminal" label="Terminal menu">
  <Menu items={menuItems} onselect={pick} label="Terminal menu" />
</Popover>

<Dialog bind:open={confirmEnd} title="End the shell?" description="Whatever is running in it stops, on every device showing it." size="sm" sheet="never">
  {#if session}<p class="note">Started {new Date(session.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} on {session.openedBy}.</p>{/if}
  {#snippet footer()}
    <button class="btn btn-ghost" onclick={() => (confirmEnd = false)}>Keep it running</button>
    <button class="btn btn-danger-solid" onclick={endShell}>End the shell</button>
  {/snippet}
</Dialog>

<style>
  .term-page {
    --term-bg: var(--surface-1);
    position: fixed;
    left: 0;
    right: 0;
    top: var(--vvtop, 0px);
    height: var(--vvh, 100dvh);
    display: flex;
    flex-direction: column;
    background: var(--term-bg);
    color: var(--ink-1);
    z-index: 1;
    overscroll-behavior: none;
  }
  :global([data-theme='dark']) .term-page {
    --term-bg: var(--bg);
  }

  .bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 52px;
    padding: calc(4px + env(safe-area-inset-top, 0px)) 6px 4px max(6px, env(safe-area-inset-left, 0px));
    background: var(--glass-bg);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border-bottom: 1px solid var(--line-subtle);
  }
  .pmark {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 10px;
    font-weight: 700;
  }
  .who {
    flex: 1;
    min-width: 0;
    line-height: 1.2;
  }
  .name {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dir {
    margin: 0;
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .state {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-2);
    background: var(--surface-2);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--neutral);
  }
  .state.s-live {
    color: var(--good-ink);
    background: var(--good-wash);
  }
  .state.s-live .dot {
    background: var(--good);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--good) 22%, transparent);
  }
  .state.s-reconnecting {
    color: var(--warning-ink);
    background: var(--warning-wash);
  }
  .state.s-refused {
    color: var(--critical-ink);
    background: var(--critical-wash);
  }
  .state.s-refused .dot {
    background: var(--critical);
  }
  @media (max-width: 380px) {
    .state-text {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
    .state {
      padding: 0 8px;
    }
  }

  .screen {
    position: relative;
    flex: 1;
    min-height: 0;
  }
  .xterm-host {
    position: absolute;
    inset: 6px 2px 4px max(8px, env(safe-area-inset-left, 0px));
  }
  .screen.dim .xterm-host {
    opacity: 0.25;
    filter: blur(1px);
  }
  /* The terminal draws its own background; let it be the page's. */
  .xterm-host :global(.xterm),
  .xterm-host :global(.xterm-viewport) {
    background: transparent !important;
  }
  .xterm-host :global(.xterm) {
    height: 100%;
  }

  .overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 20px 16px;
    overflow-y: auto;
  }
  .card {
    width: min(420px, 100%);
    padding: 22px 20px 18px;
    border-radius: var(--r-xl);
    background: var(--surface-raised);
    border: 1px solid var(--line);
    box-shadow: var(--e2);
    text-align: left;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--usage-wash);
    color: var(--usage-ink);
    margin-bottom: 12px;
  }
  .card h2 {
    margin: 0 0 6px;
    font-size: 17px;
    font-weight: 600;
  }
  .card p {
    margin: 0;
    color: var(--ink-2);
    font-size: 14px;
    line-height: 1.5;
  }
  .card .fine {
    margin-top: 10px;
    font-size: 12.5px;
    color: var(--ink-3);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 16px;
  }

  .ended-bar {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 10px 10px 14px;
    border-radius: var(--r-lg);
    background: var(--glass-raised);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border: 1px solid var(--line);
    box-shadow: var(--e2);
    font-size: 13.5px;
    color: var(--ink-2);
  }
  .note {
    color: var(--ink-2);
    font-size: 14px;
  }
</style>
