<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import { copyText } from '../lib/clipboard.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { toast } from '../lib/store.svelte.ts';

  // Icon button that copies `text` (or the result of text()) and shows a check for 1.5s.
  let { text, label = 'Copy', size = 'sm' }: { text: string | (() => string); label?: string; size?: 'xs' | 'sm' | 'md' } = $props();

  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  async function copy() {
    const ok = await copyText(typeof text === 'function' ? text() : text);
    if (!ok) {
      toast('error', "Couldn't copy", 'Your browser blocked clipboard access.');
      return;
    }
    copied = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => (copied = false), 1500);
  }
  $effect(() => () => {
    if (timer) clearTimeout(timer);
  });
</script>

<button
  type="button"
  class="btn btn-ghost btn-icon {size === 'md' ? '' : size === 'xs' ? 'btn-xs' : 'btn-sm'}"
  aria-label={copied ? 'Copied' : label}
  use:tooltip={copied ? 'Copied' : label}
  onclick={copy}
>
  {#key copied}
    <span class="ico" class:done={copied}><Icon name={copied ? 'check' : 'copy'} size={16} /></span>
  {/key}
</button>
<span class="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>

<style>
  .ico {
    display: inline-flex;
  }
  .done {
    color: var(--good-ink);
    animation: pop-in 160ms var(--ease-spring);
  }
</style>
