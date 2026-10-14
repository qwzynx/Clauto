<script lang="ts">
  import { onMount } from 'svelte';
  import type { PhoneAccess } from '../../../../shared/types.ts';
  import { api } from '../../lib/api.ts';
  import { install, promptInstall } from '../../lib/install.svelte.ts';
  import { media } from '../../lib/media.svelte.ts';
  import { toast } from '../../lib/store.svelte.ts';
  import Icon from '../Icon.svelte';
  import CopyButton from '../../ui/CopyButton.svelte';
  import QrCode from '../../ui/QrCode.svelte';
  import Spinner from '../../ui/Spinner.svelte';

  // Settings → Access → Phone app: Clauto over HTTPS inside the tailnet (`tailscale serve`, server/src/tailscale.ts),
  // with a QR code to open it on a phone and install it. Setting it up changes this computer's Tailscale, so only
  // this computer and the tailnet (`trusted`) may; anyone signed in can see where it stands.
  let { trusted }: { trusted: boolean } = $props();

  let access = $state<PhoneAccess | null>(null);
  let loadError = $state('');
  let busy = $state(false);
  // Set up was asked for here: once Tailscale is ready (HTTPS turned on in another tab), carry on without a second click.
  let wanted = $state(false);

  const ready = $derived(access?.state === 'ready' ? access : null);
  // On the secure address itself, where the browser can install Clauto.
  // Only ever a page on Tailscale's own site.
  const enableHref = (url: string) => (url.startsWith('https://login.tailscale.com/') ? url : 'https://login.tailscale.com/admin/dns');
  const here = $derived(!!ready && typeof location !== 'undefined' && location.origin === new URL(ready.url).origin);

  async function load() {
    try {
      access = await api.get<PhoneAccess>('/phone-access');
      loadError = '';
      if (wanted && access.state === 'off') void setUp();
    } catch (e) {
      loadError = e instanceof Error ? e.message : 'Request failed';
    }
  }

  async function setUp() {
    if (busy) return;
    wanted = true;
    busy = true;
    try {
      access = await api.post<PhoneAccess>('/phone-access');
      loadError = '';
      if (access.state === 'ready') {
        wanted = false;
        if (!access.funnel) toast('info', 'Phone access is on', 'Scan the code with your phone to open Clauto there.');
      } else if (access.state !== 'no-https') {
        wanted = false;
      }
    } catch (e) {
      wanted = false;
      toast('error', 'Could not set up phone access', e instanceof Error ? e.message : 'Request failed');
    } finally {
      busy = false;
    }
  }

  onMount(() => void load());
  // Until it's ready, look again now and then: installing Tailscale, signing in or turning on HTTPS happen elsewhere.
  $effect(() => {
    if (ready && !ready.funnel) return;
    const t = setInterval(() => {
      if (!document.hidden && !busy) void load();
    }, 5_000);
    return () => clearInterval(t);
  });
</script>

<div class="pa" class:with-qr={!media.phone}>
  <div class="pa-text">
    <p class="pa-title"><Icon name="phone" size={16} />Phone app</p>

    {#if !access}
      {#if loadError}
        <p class="note">Couldn't check Tailscale: {loadError}</p>
        <div class="pa-actions"><button type="button" class="btn btn-secondary btn-sm" onclick={load}>Try again</button></div>
      {:else}
        <p class="note muted">Checking Tailscale…</p>
      {/if}
    {:else if ready}
      {#if here}
        <p class="note">
          {#if install.installed}Clauto is installed on this device.
          {:else if install.canPrompt}Install Clauto to open it full screen from your home screen, with the live status notification.
          {:else}To install it, open the browser's menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.{/if}
        </p>
      {:else if media.phone}
        <p class="note">Open Clauto at its secure address to install it on this phone. The phone needs the Tailscale app, signed in to the same account.</p>
      {:else}
        <p class="note">Scan the code with your phone's camera to open Clauto, then tap <strong>Install</strong>. The phone needs the Tailscale app, signed in to the same account.</p>
      {/if}
      <div class="pa-url">
        <code>{ready.url}</code>
        <CopyButton text={ready.url} label="Copy address" />
      </div>
      {#if ready.funnel}
        <p class="pa-warn">
          <Icon name="alert" size={16} />
          <span>Tailscale Funnel also publishes this address on the internet, where anyone could reach Clauto's sign-in. Keep it inside your tailnet.</span>
        </p>
      {/if}
      <div class="pa-actions">
        {#if ready.funnel}
          <button type="button" class="btn btn-secondary btn-sm" disabled={!trusted || busy} aria-busy={busy || undefined} onclick={setUp}>
            {#if busy}<Spinner size={14} />{:else}<Icon name="shield" size={14} />{/if}Keep it inside the tailnet
          </button>
        {/if}
        {#if here && install.installed}
          <span class="tag tag-good"><Icon name="check" size={12} />Installed</span>
        {:else if here && install.canPrompt}
          <button type="button" class="btn btn-primary btn-sm" onclick={() => void promptInstall()}><Icon name="download" size={14} />Install on this device</button>
        {:else if !here && media.coarse}
          <a class="btn btn-primary btn-sm" href={ready.url}>Open the secure address<Icon name="arrow" size={14} class="icon-arrow" /></a>
        {/if}
      </div>
    {:else if access.state === 'off'}
      <p class="note">Serves Clauto over HTTPS inside your tailnet with <code>tailscale serve</code>, so a phone can install it as an app. Nothing is opened to the internet.</p>
      <div class="pa-actions">
        <button type="button" class="btn btn-primary btn-sm" disabled={!trusted || busy} aria-busy={busy || undefined} onclick={setUp}>
          {#if busy}<Spinner size={14} />{:else}<Icon name="phone" size={14} />{/if}Set up phone access
        </button>
      </div>
    {:else if access.state === 'no-https'}
      <p class="note">Tailscale needs HTTPS certificates turned on for your tailnet: one switch, done once.</p>
      <div class="pa-actions">
        {#if wanted}
          <a class="btn btn-primary btn-sm" href={enableHref(access.enableUrl)} target="_blank" rel="noopener noreferrer">Turn on HTTPS in Tailscale<Icon name="external" size={14} class="icon-external" /></a>
        {:else}
          <button type="button" class="btn btn-primary btn-sm" disabled={!trusted || busy} aria-busy={busy || undefined} onclick={setUp}>
            {#if busy}<Spinner size={14} />{:else}<Icon name="phone" size={14} />{/if}Set up phone access
          </button>
        {/if}
      </div>
      {#if wanted}<p class="hint pa-wait"><Spinner size={12} />Waiting for Tailscale. This finishes by itself once HTTPS is on.</p>{/if}
    {:else if access.state === 'missing'}
      <p class="note">Install Tailscale on this computer and on your phone, and sign in to both with the same account. It connects them privately, without opening anything to the internet.</p>
      <div class="pa-actions">
        <a class="btn btn-primary btn-sm" href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">Get Tailscale<Icon name="external" size={14} class="icon-external" /></a>
      </div>
    {:else if access.state === 'stopped'}
      <p class="note">{access.detail} Open Tailscale and sign in; this updates by itself.</p>
    {:else if access.state === 'busy'}
      <p class="note">Tailscale already serves something else on ports 443 and 8443 of this computer. Free one (see <code>tailscale serve status</code>), and this updates by itself.</p>
    {:else if access.state === 'error'}
      <p class="note">Couldn't set up phone access: {access.detail}</p>
      <div class="pa-actions">
        <button type="button" class="btn btn-secondary btn-sm" disabled={!trusted || busy} aria-busy={busy || undefined} onclick={setUp}>
          {#if busy}<Spinner size={14} />{:else}<Icon name="refresh" size={14} />{/if}Try again
        </button>
      </div>
    {/if}

    {#if access && !trusted && access.state !== 'ready'}
      <p class="hint">Set it up from this computer or your tailnet.</p>
    {/if}
  </div>

  {#if !media.phone}
    <!-- Always there, so the section keeps its height whether or not the code is ready. -->
    <div class="pa-qr" aria-hidden={ready ? undefined : 'true'}>
      {#if ready}
        <QrCode text={ready.url} size={148} label="QR code for {ready.url}" />
      {:else}
        <div class="pa-qr-empty"><Icon name="phone" size={28} /></div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .pa {
    display: grid;
    gap: 16px;
    min-width: 0;
    margin-top: 12px;
  }
  .pa.with-qr {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
  }
  .pa-text {
    min-width: 0;
  }
  .pa-title {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 4px;
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 500;
  }
  .pa-title :global(svg) {
    color: var(--ink-3);
  }
  .note {
    max-width: 64ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .note.muted {
    color: var(--ink-3);
  }
  .note code,
  .pa-url code {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: calc(12.5px * var(--fs, 1));
  }
  .pa-url {
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 480px;
    margin-top: 10px;
    padding: 4px 4px 4px 12px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .pa-url code {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .pa-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
  }
  .pa-actions:empty {
    display: none;
  }
  .pa-wait {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
  }
  .pa-warn {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    max-width: 64ch;
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--warning-wash);
    color: var(--warning-ink);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
  }
  .pa-warn :global(svg) {
    flex-shrink: 0;
    margin-top: 2px;
  }
  .pa-qr-empty {
    display: grid;
    place-items: center;
    width: 148px;
    height: 148px;
    border-radius: var(--r-md);
    border: 1px dashed var(--line);
    color: var(--ink-4);
  }
</style>
