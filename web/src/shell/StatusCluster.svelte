<script lang="ts">
  import Gauge from '../ui/Gauge.svelte';
  import Meter from '../ui/Meter.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import StatusDot from '../ui/StatusDot.svelte';
  import { app, providers, ui } from '../lib/store.svelte.ts';
  import { ago, pct } from '../lib/format.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { autopilotView, gauges, isOver } from './status.svelte.ts';
  import { PROVIDER_INFO, PROVIDER_SHORT } from '../../../shared/types.ts';

  // The always-visible status: autopilot pill + the two usage meters (≥768), or the compact phone pill.
  // Clicking it opens the status popover / sheet. `el` is the popover's anchor.
  let { compact = false, el = $bindable<HTMLButtonElement | undefined>(undefined) }: { compact?: boolean; el?: HTMLButtonElement } = $props();

  const ap = $derived(autopilotView());
  // Each added account's window, by name; `g` is the first one's, for the pill.
  const each = $derived(app.state ? providers().map((p) => ({ name: PROVIDER_SHORT[p], abbr: PROVIDER_INFO[p].abbr, g: gauges(p)! })) : []);
  const g = $derived(each[0]?.g ?? null);
  const accounts = $derived(each.map((e) => ({ ...e.g.window, short: e.name })));
  const stale = $derived(app.link !== 'live');
  const linkText = $derived(app.link === 'reconnecting' ? 'Reconnecting…' : 'Offline');

  const aria = $derived(
    ap && g
      ? `Autopilot ${ap.headline.toLowerCase()}${ap.time ? `, ${ap.time}` : ''}. ${each.map((e) => `${e.name} ${pct(e.g.window.value)}`).join(', ')}. Open status`
      : 'Loading status',
  );
  const tip = $derived(
    g
      ? `${each.map((e) => `${e.name}: ${e.g.window.summary}.`).join(' ')}${stale ? ` Updated ${ago(app.lastMessageAt, app.now)}.` : ''}`
      : '',
  );
</script>

{#if !ap || !g}
  <div class="sk" aria-hidden="true">
    <Skeleton w={compact ? 112 : 132} h={28} r={999} />
    {#if !compact}<Skeleton w={88} h={12} />{/if}
  </div>
{:else}
  <button
    bind:this={el}
    type="button"
    class="cluster"
    class:compact
    class:stale
    aria-haspopup="dialog"
    aria-expanded={ui.statusOpen}
    aria-label={aria}
    onclick={() => (ui.statusOpen = !ui.statusOpen)}
    use:tooltip={compact ? null : { text: tip, placement: 'bottom' }}
  >
    {#if stale}<span class="conn-chip">{linkText}</span>{/if}
    <span class="pill">
      <StatusDot tone={ap.tone} />
      <span class="pl">{compact ? ap.short : ap.headline}</span>
      {#if ap.time}<span class="pt tabular">{compact ? ap.timeShort : ap.time}</span>{/if}
    </span>
    {#if compact}
      <span class="cg">
        <span class="cp tabular">{each.map((e) => `${e.abbr} ${pct(e.g.window.value)}`).join(' · ')}</span>
      </span>
    {:else}
      <span class="sep" aria-hidden="true"></span>
      {#each accounts as m (m.short)}
        <span class="m" aria-hidden="true">
          <span class="ml tabular" class:over={isOver(m)}>{m.short} {pct(m.value)}</span>
          <span class="mb"><Meter size="xs" value={m.value} limit={m.limit} label={m.label} /></span>
        </span>
      {/each}
    {/if}
  </button>
{/if}

<style>
  .sk {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .cluster {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    min-height: 36px;
    padding: 0 12px 0 10px;
    border: 1px solid transparent;
    border-radius: 999px;
    color: var(--ink-1);
    white-space: nowrap;
    transition:
      background-color var(--dur-2),
      border-color var(--dur-2),
      opacity var(--dur-3);
  }
  .cluster:hover,
  .cluster[aria-expanded='true'] {
    background: var(--hover);
    border-color: var(--line);
  }
  .cluster.stale {
    opacity: 0.72;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: calc(13.5px * var(--fs, 1));
    font-weight: 600;
  }
  .pt {
    font-weight: 500;
    color: var(--ink-2);
  }
  .conn-chip {
    padding: 0 8px;
    border-radius: 999px;
    background: var(--warning-wash);
    color: var(--warning-ink);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
    line-height: calc(20px * var(--fs, 1));
  }
  .sep {
    width: 1px;
    height: 20px;
    background: var(--line);
  }
  .m {
    display: inline-flex;
    flex-direction: column;
    gap: 3px;
  }
  .ml {
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-2);
  }
  .ml.over {
    color: var(--critical-ink);
  }
  .mb {
    display: block;
    width: 52px;
  }

  /* phone pill */
  .cluster.compact {
    gap: 8px;
    min-height: 36px;
    padding: 0 10px;
    border-color: var(--line);
    background: var(--surface-1);
  }
  .compact .pill {
    gap: 6px;
    font-size: calc(13px * var(--fs, 1));
  }
  .cg {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding-left: 8px;
    border-left: 1px solid var(--line);
  }
  .cp {
    font-size: calc(12.5px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-2);
  }
  @media (max-width: 379.98px) {
    .cp {
      display: none;
    }
  }
  @media (pointer: coarse) {
    .cluster {
      min-height: 44px;
    }
  }
</style>
