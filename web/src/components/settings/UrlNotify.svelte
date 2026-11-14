<script lang="ts">
  import { slide } from 'svelte/transition';
  import type { UrlNotifyFormat, UrlNotifyPatch, UrlNotifyView } from '../../../../shared/types.ts';
  import { api } from '../../lib/api.ts';
  import { app, toast } from '../../lib/store.svelte.ts';
  import { ago } from '../../lib/format.ts';
  import { dur } from '../../lib/motion.svelte.ts';
  import Field from '../../ui/Field.svelte';
  import Segmented from '../Segmented.svelte';
  import Toggle from '../Toggle.svelte';
  import Icon from '../Icon.svelte';
  import Spinner from '../../ui/Spinner.svelte';

  // Notifications sent to a URL: an ntfy topic (ntfy.sh or one on this computer) or any webhook that takes JSON. Saved
  // at once through its own route, never part of the Settings form: the address and token stay on the server.
  let {
    trusted,
    tailnetAddress = null,
  }: {
    trusted: boolean;
    /** This computer's tailnet IP, to tell the phone which server to subscribe to when ntfy runs here. */
    tailnetAddress?: string | null;
  } = $props();

  const view = $derived<UrlNotifyView>(app.state!.urlNotify);
  let editing = $state(false);
  let format = $state<UrlNotifyFormat>('ntfy');
  let url = $state('');
  let token = $state('');
  let linkBase = $state('');
  let formError = $state('');
  let busy = $state<'' | 'save' | 'test' | 'toggle' | 'token' | 'link' | 'remove'>('');
  let showMore = $state(false);
  let testResult = $state<{ ok: boolean; error: string | null } | null>(null);
  // The last send, for "x minutes ago": redrawn every 30 s.
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  const setUp = $derived(view.target !== null);
  const FORMATS = [
    ['ntfy', 'ntfy'],
    ['json', 'Webhook (JSON)'],
  ] as const;

  async function patch(p: UrlNotifyPatch, what: typeof busy): Promise<boolean> {
    busy = what;
    try {
      await api.put<UrlNotifyView>('/notify/url', p);
      return true;
    } catch (e) {
      if (what === 'save') formError = (e as Error).message;
      else toast('error', 'Could not save', (e as Error).message);
      return false;
    } finally {
      busy = '';
    }
  }

  function startEdit() {
    format = view.format;
    url = '';
    token = '';
    formError = '';
    testResult = null;
    editing = true;
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    formError = '';
    if (!url.trim()) {
      formError = 'Enter the address.';
      return;
    }
    const first = !setUp;
    const ok = await patch({ format, url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}), ...(first ? { on: true } : {}) }, 'save');
    if (!ok) return;
    editing = false;
    url = token = '';
    // The quickest way to know it works: send one.
    await test();
  }

  async function test() {
    busy = 'test';
    testResult = null;
    try {
      testResult = await api.post<{ ok: boolean; error: string | null }>('/notify/url/test', {});
    } catch (e) {
      testResult = { ok: false, error: (e as Error).message };
    } finally {
      busy = '';
    }
  }

  async function saveToken(e: SubmitEvent) {
    e.preventDefault();
    if (await patch({ token: token.trim() || null }, 'token')) token = '';
  }

  async function saveLink(e: SubmitEvent) {
    e.preventDefault();
    await patch({ linkBase: linkBase.trim() }, 'link');
  }

  async function remove() {
    if (await patch({ url: null, token: null, on: false }, 'remove')) {
      testResult = null;
      editing = false;
    }
  }

  // With ntfy on this computer, the phone can't use "localhost": it reaches it at this computer's tailnet address.
  const localNtfy = $derived.by(() => {
    if (view.format !== 'ntfy' || !view.target) return null;
    try {
      const u = new URL(view.target.replace('…', 'x'));
      if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return null;
      return tailnetAddress ? `http://${tailnetAddress}${u.port ? `:${u.port}` : ''}` : 'this computer’s tailnet address';
    } catch {
      return null;
    }
  });
  $effect(() => {
    if (!editing) linkBase = view.linkBase;
  });
</script>

<div class="url">
  <div class="head">
    <div class="b-text">
      <p class="b-title">ntfy or another URL</p>
      <p class="note">
        {#if !setUp}Get the events switched on below anywhere ntfy runs: on your phone through the ntfy app, from ntfy.sh or an ntfy server on this computer. Or send them to any webhook as JSON.
        {:else if view.format === 'ntfy'}Sends each event switched on below to your ntfy topic, with a tap that opens Clauto.
        {:else}Posts each event switched on below to your webhook as JSON.{/if}
      </p>
    </div>
    {#if setUp}
      <Toggle bare checked={view.on} label="Send to this address" disabled={!trusted || busy !== ''} onchange={(v) => patch({ on: v }, 'toggle')} />
    {/if}
  </div>

  {#if !trusted}
    <p class="note mt">
      {setUp ? `Sending to ${view.target}. ` : ''}This can only be set up from this computer or your tailnet.
    </p>
  {:else if !setUp || editing}
    <form class="form" onsubmit={save} transition:slide={{ duration: dur(160) }}>
      <Segmented options={FORMATS} bind:value={format} label="Send as" size="sm" fit />
      <Field
        label={format === 'ntfy' ? 'Topic address' : 'Webhook address'}
        for="un-url"
        hint={format === 'ntfy' ? 'The server and the topic, like http://localhost:8090/clauto for ntfy on this computer, or https://ntfy.sh/a-long-random-name.' : 'Clauto POSTs JSON with kind, title, body, text, project and url.'}
        error={formError || undefined}
      >
        <input id="un-url" class="input input-mono" type="url" autocomplete="off" spellcheck="false" placeholder={format === 'ntfy' ? 'http://localhost:8090/clauto' : 'https://…'} bind:value={url} oninput={() => (formError = '')} />
      </Field>
      <Field label="Access token (optional)" for="un-token" hint={format === 'ntfy' ? 'Only if your ntfy server needs one (tk_…). Sent as a bearer token.' : 'Sent as Authorization: Bearer …, if given.'}>
        <input id="un-token" class="input input-mono" type="password" autocomplete="off" placeholder={setUp && view.hasToken ? 'Keep the saved token' : 'None'} bind:value={token} />
      </Field>
      <div class="actions">
        <button class="btn btn-primary btn-sm" type="submit" disabled={busy !== ''} aria-busy={busy === 'save' || undefined}>
          {#if busy === 'save'}<Spinner size={14} />{/if}{setUp ? 'Save and send a test' : 'Turn on and send a test'}
        </button>
        {#if setUp}<button class="btn btn-ghost btn-sm" type="button" onclick={() => (editing = false)} disabled={busy !== ''}>Cancel</button>{/if}
      </div>
    </form>
  {:else}
    <div class="card" transition:slide={{ duration: dur(160) }}>
      <div class="target">
        <span class="tag">{view.format === 'ntfy' ? 'ntfy' : 'Webhook'}</span>
        <code class="addr" title="The address is kept on the server; only enough to recognise it is shown.">{view.target}</code>
        {#if view.hasToken}<span class="tag"><Icon name="lock" size={12} />Token</span>{/if}
      </div>

      <p class="status" aria-live="polite">
        {#if busy === 'test'}
          <Spinner size={14} /> Sending a test…
        {:else if testResult}
          {#if testResult.ok}<span class="good"><Icon name="check" size={14} /> Test sent. It should be on your phone now.</span>
          {:else}<span class="bad"><Icon name="alert" size={14} /> The test didn't arrive: {testResult.error}</span>{/if}
        {:else if view.last}
          {#if view.last.ok}<span class="muted">Last sent {ago(view.last.at, now)}: {view.last.title}</span>
          {:else}<span class="bad"><Icon name="alert" size={14} /> Last send failed {ago(view.last.at, now)}: {view.last.error}</span>{/if}
        {:else}
          <span class="muted">Nothing sent yet.</span>
        {/if}
      </p>

      {#if view.format === 'ntfy'}
        <div class="live">
          <Toggle
            checked={view.status}
            label="Live status on ntfy"
            hint={`One notification with each account's usage and when it resets, and what autopilot is doing, replaced as it changes (within 20 seconds${view.target?.includes('ntfy.sh') ? '; every 5 minutes on ntfy.sh' : ''}). It doesn't buzz.${view.linkUsed ? ' Its buttons pause, start or stop autopilot.' : ' With an address taps open (under More), it gets Pause and Start buttons too.'}`}
            disabled={busy !== ''}
            onchange={(v) => patch({ status: v }, 'toggle')}
          />
          {#if view.status && view.statusError}
            <p class="status"><span class="bad"><Icon name="alert" size={14} /> The live status didn't go out: {view.statusError}</span></p>
          {/if}
        </div>
      {/if}

      <div class="actions">
        <button class="btn btn-secondary btn-sm" type="button" onclick={test} disabled={busy !== ''}><Icon name="bell" size={14} />Send a test</button>
        <button class="btn btn-ghost btn-sm" type="button" onclick={startEdit} disabled={busy !== ''}>Change address</button>
        <button class="btn btn-ghost btn-sm" type="button" onclick={() => (showMore = !showMore)} aria-expanded={showMore}>More<Icon name="chevron-down" size={14} class={showMore ? 'flip' : ''} /></button>
        <button class="btn btn-danger btn-sm push" type="button" onclick={remove} disabled={busy !== ''}>Remove</button>
      </div>

      {#if localNtfy}
        <p class="note tip">
          <Icon name="info" size={14} />
          <span>In the ntfy app on your phone, add the same topic with <strong class="mono">{localNtfy}</strong> as the server. Your phone reaches it over Tailscale.</span>
        </p>
      {/if}

      {#if showMore}
        <div class="more" transition:slide={{ duration: dur(160) }}>
          <Field label="Access token" for="un-token2" hint={view.hasToken ? 'A token is saved. Enter a new one to replace it.' : 'None saved. Add one if your server needs it.'}>
            <form class="inline" onsubmit={saveToken}>
              <input id="un-token2" class="input input-mono grow" type="password" autocomplete="off" placeholder="tk_…" bind:value={token} />
              <button class="btn btn-secondary btn-sm" type="submit" disabled={!token.trim() || busy !== ''}>Save token</button>
              {#if view.hasToken}<button class="btn btn-ghost btn-sm" type="button" disabled={busy !== ''} onclick={() => patch({ token: null }, 'token')}>Remove token</button>{/if}
            </form>
          </Field>
          <Field
            label="Taps open Clauto at"
            for="un-link"
            hint={view.linkBase ? 'Your own address.' : view.linkUsed ? `Automatic: ${view.linkUsed}, where your phone reaches Clauto over Tailscale.` : 'Enter an address your phone can reach Clauto at, or set up Phone app under Access.'}
          >
            <form class="inline" onsubmit={saveLink}>
              <input id="un-link" class="input input-mono grow" type="url" autocomplete="off" spellcheck="false" placeholder={view.linkUsed ?? 'https://…'} bind:value={linkBase} />
              <button class="btn btn-secondary btn-sm" type="submit" disabled={linkBase.trim() === view.linkBase || busy !== ''}>Save</button>
            </form>
          </Field>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .url {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px 16px;
  }
  .b-text {
    flex: 1 1 260px;
    min-width: 0;
  }
  .b-title {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 500;
  }
  .note {
    max-width: 64ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .mt {
    margin-top: 4px;
  }
  .form,
  .card,
  .more {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  .card {
    padding: 12px;
    border: 1px solid var(--line-subtle);
    border-radius: var(--r-md, 10px);
    background: var(--surface-1, transparent);
  }
  .target {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .addr {
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-1);
  }
  .status {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 20px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .status > span {
    display: inline-flex;
    align-items: flex-start;
    gap: 6px;
  }
  .status :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .good {
    color: var(--good-ink);
  }
  .bad {
    color: var(--critical-ink);
  }
  .muted {
    color: var(--ink-3);
  }
  .live {
    display: grid;
    gap: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--line-subtle);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .actions .push {
    margin-left: auto;
  }
  .actions :global(.flip) {
    transform: rotate(180deg);
  }
  .tip {
    max-width: none;
    display: flex;
    gap: 6px;
    padding: 8px 10px;
    border-radius: var(--r-sm, 8px);
    background: var(--surface-2);
  }
  .tip :global(svg) {
    flex: none;
    margin-top: 3px;
  }
  .mono {
    font-family: var(--font-mono, monospace);
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .inline {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .inline .grow {
    flex: 1 1 200px;
    min-width: 0;
  }
</style>
