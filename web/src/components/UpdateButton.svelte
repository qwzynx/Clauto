<script lang="ts">
  import Icon from './Icon.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { ago } from '../lib/format.ts';
  import { checkUpdates, installUpdate, updateRequest } from '../lib/updates.svelte.ts';

  // Where Clauto stands against the latest version, and the one button that moves it on: Check, or Update once there
  // is something new. One fixed layout for every state (icon, two lines, a button of one width), so checking,
  // finding an update or failing never moves anything around it.
  let { card = false }: { card?: boolean } = $props();

  const status = $derived(app.state?.update);
  const installing = $derived(status?.state === 'updating' || status?.state === 'restarting');
  const checking = $derived(status?.state === 'checking' || updateRequest.pending);
  const available = $derived(!installing && (status?.canUpdate ?? false));
  const failed = $derived(!installing && !checking && !!status?.error);
  const busy = $derived(installing || checking);

  const title = $derived(
    status?.state === 'restarting'
      ? 'Restarting…'
      : installing
        ? 'Updating…'
        : checking
          ? 'Checking for updates…'
          : failed
            ? (status?.state === 'error' && status.canUpdate ? 'The update failed' : 'Could not check')
            : available
              ? 'Update available'
              : status?.checkedAt
                ? 'Clauto is up to date'
                : 'Updates',
  );
  const sub = $derived(
    failed
      ? (status?.error ?? '')
      : available && status?.downloadUrl
        ? `Version ${status.latestVersion} · download it and replace Clauto in Applications`
        : available && status?.latestVersion
          ? `Version ${status.latestVersion} · restarts Clauto`
          : available && status?.commitsBehind
        ? `${status.commitsBehind} new ${status.commitsBehind === 1 ? 'change' : 'changes'} · restarts Clauto`
        : busy
          ? (status?.message || 'This takes a moment')
          : status?.checkedAt
            ? `Checked ${ago(status.checkedAt, app.now)}`
            : `Version ${app.state?.version ?? ''}`,
  );
  const action = $derived(available ? 'Update' : failed ? 'Try again' : 'Check');
  // The installed app on macOS can't replace itself (it isn't signed): the update is a download.
  const download = $derived(available ? (status?.downloadUrl ?? null) : null);
</script>

<div class="upd" class:card class:available class:failed role="group" aria-label="Updates">
  <span class="ico" aria-hidden="true">
    {#if busy}<Spinner size={16} />{:else if available}<Icon name="download" size={16} />{:else if failed}<Icon name="alert" size={16} />{:else}<Icon name="check" size={16} />{/if}
  </span>
  <span class="txt" role="status">
    <span class="t">{title}</span>
    <span class="s" title={sub}>{sub}</span>
  </span>
  {#if download}
    <a class="btn btn-sm act btn-primary" href={download} target="_blank" rel="noopener noreferrer">Download</a>
  {:else}
    <button
      type="button"
      class="btn btn-sm act {available ? 'btn-primary' : 'btn-secondary'}"
      disabled={!app.state || app.link !== 'live' || busy}
      aria-busy={busy || undefined}
      onclick={() => (available ? void installUpdate() : void checkUpdates())}
    >
      {#if !available}<Icon name="refresh" size={14} />{/if}{action}
    </button>
  {/if}
</div>

<style>
  .upd {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .card {
    padding: 10px 10px 10px 12px;
    border: 1px solid var(--line-subtle);
    border-radius: var(--r-lg);
    background: var(--surface-2);
    transition:
      background-color var(--dur-3),
      border-color var(--dur-3);
  }
  .card.available {
    border-color: color-mix(in srgb, var(--usage) 40%, var(--line-subtle));
    background: var(--usage-wash);
  }
  .card.failed {
    border-color: color-mix(in srgb, var(--critical) 30%, var(--line-subtle));
  }
  .ico {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: var(--r-full);
    background: var(--good-wash);
    color: var(--good-ink);
    transition:
      background-color var(--dur-3),
      color var(--dur-3);
  }
  .available .ico {
    background: color-mix(in srgb, var(--usage) 18%, transparent);
    color: var(--usage-ink);
  }
  .failed .ico {
    background: var(--critical-wash);
    color: var(--critical-ink);
  }
  .txt {
    display: grid;
    min-width: 0;
  }
  .t {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
  }
  .s {
    overflow: hidden;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .failed .s {
    color: var(--critical-ink);
  }
  /* One width whatever it says (Check, Update, Try again), so the text beside it never re-wraps. */
  .act {
    min-width: 96px;
  }
</style>
