<script lang="ts" module>
  export type Tone = 'off' | 'idle' | 'good' | 'waiting' | 'warning' | 'working' | 'pausing' | 'critical' | 'error' | 'neutral' | 'usage';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Spinner from './Spinner.svelte';

  // One status vocabulary (B §2.3). `ping`: pass a value whose change fires one ring (e.g. app.lastMessageAt).
  let { tone, size = 'md', ping = undefined, label = '' }: { tone: Tone; size?: 'sm' | 'md' | 'lg'; ping?: unknown; label?: string } = $props();

  const px = $derived({ sm: 6, md: 8, lg: 12 }[size]);
  const color = $derived(
    (
      {
        off: 'var(--neutral)',
        neutral: 'var(--neutral)',
        idle: 'var(--good)',
        good: 'var(--good)',
        waiting: 'var(--warning)',
        warning: 'var(--warning)',
        critical: 'var(--critical)',
        error: 'var(--critical)',
        usage: 'var(--usage)',
        working: 'var(--usage)',
        pausing: 'var(--usage)',
      } as Record<Tone, string>
    )[tone],
  );
  const spinning = $derived(tone === 'working' || tone === 'pausing');
  // With the color-blind safe palette a warning is a triangle and a problem a diamond, so the dot never relies on color alone.
  const tri = $derived(tone === 'warning' || tone === 'waiting');
  const dia = $derived(tone === 'critical' || tone === 'error');

  let pings = $state(0);
  let first = true;
  $effect(() => {
    void ping;
    if (first) {
      first = false;
      return;
    }
    // Untracked: reading `pings` here would make this effect depend on what it writes and loop (effect_update_depth_exceeded).
    untrack(() => pings++);
  });
</script>

<span class="dot-wrap" role={label ? 'img' : undefined} aria-label={label || undefined} aria-hidden={label ? undefined : 'true'} style="--c: {color}; --s: {px}px">
  {#if spinning}
    <Spinner size={size === 'lg' ? 16 : size === 'md' ? 12 : 12} />
  {:else}
    <span class="dot" class:hollow={tone === 'off'} class:tri class:dia></span>
    {#key pings}
      {#if pings}<span class="ping"></span>{/if}
    {/key}
  {/if}
</span>

<style>
  .dot-wrap {
    position: relative;
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    min-width: var(--s);
    min-height: var(--s);
  }
  .dot {
    width: var(--s);
    height: var(--s);
    border-radius: 999px;
    background: var(--c);
    transition: background-color var(--dur-3) var(--ease-out);
    animation: fade-in var(--dur-3) var(--ease-out);
  }
  :global(:root[data-palette='cvd']) .dot.tri {
    border-radius: 0;
    clip-path: polygon(50% 0, 100% 100%, 0 100%);
  }
  :global(:root[data-palette='cvd']) .dot.dia {
    border-radius: 0;
    clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
  }
  .dot.hollow {
    background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--c);
  }
  .ping {
    position: absolute;
    width: var(--s);
    height: var(--s);
    border-radius: 999px;
    background: var(--c);
    opacity: 0;
    pointer-events: none;
    animation: ping-once 900ms var(--ease-out);
  }
  @media (forced-colors: active) {
    .dot {
      background: CanvasText;
    }
  }
</style>
