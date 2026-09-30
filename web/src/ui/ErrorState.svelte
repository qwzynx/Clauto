<script lang="ts">
  import type { Snippet } from 'svelte';
  import EmptyState from './EmptyState.svelte';
  import Icon from '../components/Icon.svelte';
  import Spinner from './Spinner.svelte';

  // A load failure: critical icon + message + [Retry] (or your own action).
  let {
    icon = 'circle-x',
    title = "Couldn't load this",
    description = undefined,
    action = undefined,
    compact = false,
    onretry = undefined,
    retrying = false,
  }: {
    icon?: string;
    title?: string;
    description?: string;
    action?: Snippet;
    compact?: boolean;
    onretry?: () => void;
    retrying?: boolean;
  } = $props();
</script>

{#snippet retry()}
  {#if onretry}
    <button type="button" class="btn btn-sm" onclick={onretry} disabled={retrying} aria-busy={retrying || undefined}>
      {#if retrying}<Spinner size={14} />{:else}<Icon name="refresh" size={14} />{/if}Retry
    </button>
  {/if}
  {#if action}{@render action()}{/if}
{/snippet}

<EmptyState {icon} {title} {description} {compact} tone="critical" action={onretry || action ? retry : undefined} />
