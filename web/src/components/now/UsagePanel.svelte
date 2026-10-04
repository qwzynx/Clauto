<script lang="ts">
  import type { AppState, ProviderMode } from '../../../../shared/types.ts';
  import { persisted } from '../../lib/prefs.svelte.ts';
  import UsageZone from './UsageZone.svelte';
  let { s }: { s: AppState } = $props();
  const view = persisted<ProviderMode>('clauto.usage-view', 'both');
</script>

<div class="usage-panel">
  <label class="sr-only" for="usage-provider">Usage accounts</label>
  <select id="usage-provider" class="input" bind:value={view.value}>
    <option value="both">Usage · both accounts</option>
    <option value="claude">Usage · Claude</option>
    <option value="codex">Usage · Codex (ChatGPT)</option>
  </select>
  {#if view.value !== 'codex'}<UsageZone {s} provider="claude" compact={view.value === 'both'} />{/if}
  {#if view.value !== 'claude'}<UsageZone {s} provider="codex" compact={view.value === 'both'} />{/if}
  {#if view.value === 'both'}<p>Separate quotas · the autopilot limits apply to each account.</p>{/if}
</div>

<style>
  .usage-panel { display: grid; gap: 16px; min-width: 0; }
  p { margin: 0; color: var(--ink-3); font-size: calc(12px * var(--fs, 1)); }
</style>
