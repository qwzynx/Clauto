<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import { app, reconnect } from '../lib/store.svelte.ts';
  import { ago } from '../lib/format.ts';

  // After 15s without the event stream: say so, and offer a retry. (The top bar shows the amber chip before that.)
  let trying = $state(false);
  let tryTimer: ReturnType<typeof setTimeout> | undefined;
  function retry() {
    trying = true;
    reconnect();
    clearTimeout(tryTimer);
    tryTimer = setTimeout(() => (trying = false), 1500);
  }
  onDestroy(() => clearTimeout(tryTimer));
</script>

{#if app.link === 'offline'}
  <div class="banner" role="status">
    <Icon name="wifi-off" size={16} />
    <p class="msg">
      Can't reach Clauto at <span class="host">{location.host}</span>. Reconnecting{app.lastMessageAt ? ` · last update ${ago(app.lastMessageAt, app.now)}` : ''}
    </p>
    <button class="btn btn-sm" type="button" onclick={retry} aria-busy={trying} disabled={trying}>Retry now</button>
  </div>
{/if}

<style>
  .banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px var(--gutter);
    background: var(--warning-wash);
    border-bottom: 1px solid color-mix(in srgb, var(--warning) 35%, transparent);
    color: var(--warning-ink);
    font-size: calc(13.5px * var(--fs, 1));
    animation: rise var(--dur-4) var(--ease-out);
  }
  .msg {
    flex: 1;
    min-width: 0;
  }
  .host {
    font-family: var(--font-mono);
  }
  .banner :global(.btn) {
    flex-shrink: 0;
  }
</style>
