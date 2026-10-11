<script lang="ts">
  import Icon from './Icon.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { checkUpdates, installUpdate, updateRequest } from '../lib/updates.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';

  let { compact = false }: { compact?: boolean } = $props();
  const status = $derived(app.state?.update);
  const installing = $derived(status?.state === 'updating' || status?.state === 'restarting');
  const checking = $derived(status?.state === 'checking' || updateRequest.pending);
  const available = $derived(status?.canUpdate ?? false);
  const label = $derived(status?.state === 'restarting' ? 'Restarting…' : installing ? 'Updating…' : checking ? 'Checking…' : available ? 'Update app' : 'Check for updates');
  const detail = $derived(status?.error || status?.message || 'Check for a new version of Clauto');
</script>

<div class="update" class:compact>
  <button
    class="update-button" class:available type="button"
    disabled={!app.state || app.link !== 'live' || installing || checking}
    aria-label={label} aria-busy={installing || checking}
    onclick={() => available ? void installUpdate() : void checkUpdates()}
    use:tooltip={{ text: compact ? `${label} · ${detail}` : detail, placement: compact ? 'right' : 'top' }}
  >
    {#if installing || checking}<Spinner size={16} label={label} />{:else}<Icon name={available ? 'download' : 'refresh'} size={18} />{/if}
    {#if !compact}<span>{label}</span>{/if}
  </button>
  {#if !compact && status && status.state !== 'idle'}
    <p class:error={!!status.error} role="status">{detail}</p>
  {/if}
</div>

<style>
  .update { margin-bottom: 10px; }
  .update-button {
    display: flex; align-items: center; justify-content: center; gap: 8px;
    width: 100%; min-height: 36px; padding: 6px 8px;
    border: 1px solid var(--line); border-radius: var(--r-md);
    color: var(--ink-2); background: var(--surface-1);
    font-size: calc(13px * var(--fs, 1));
  }
  .update-button:hover:enabled { background: var(--hover); color: var(--ink-1); }
  .update-button.available { background: var(--usage-wash); color: var(--usage-ink); border-color: var(--usage); }
  .update-button:disabled { opacity: 0.65; cursor: default; }
  p {
    margin: 6px 2px 0; color: var(--ink-3); font-size: calc(12px * var(--fs, 1)); line-height: 1.4; overflow-wrap: anywhere;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden;
  }
  p.error { color: var(--critical-ink); }
  .compact { margin: 0; }
  .compact .update-button { width: 36px; height: 36px; padding: 0; border: 0; background: transparent; color: var(--ink-3); }
  .compact .update-button.available { color: var(--usage-ink); background: var(--usage-wash); }
  @media (pointer: coarse) { .update-button { min-height: 44px; } .compact .update-button { width: 44px; height: 44px; } }
</style>
