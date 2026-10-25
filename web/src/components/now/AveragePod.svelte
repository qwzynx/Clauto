<script lang="ts">
  import { PROVIDER_SHORT, type Provider } from '../../../../shared/types.ts';
  import Gauge from '../../ui/Gauge.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { countdown, pct, plural, resetAt } from '../../lib/format.ts';
  import { averageGauges, gauges, type GaugeView } from '../../shell/status.svelte.ts';

  // Every account's usage averaged, at the size a lone account's pod has: the windows as the big gauge, the weeks
  // beside it. Under each, the soonest reset and the account furthest along, the same three lines as a pod has.
  let { list }: { list: Provider[] } = $props();

  const avg = $derived(averageGauges());
  const each = $derived(list.map((p) => ({ p, g: gauges(p)! })));

  const soonest = (kind: 'window' | 'week') => {
    const t = each.map((e) => e.g[kind].resetsAt).filter((r): r is number => r !== null && r > app.now);
    return t.length ? resetAt(Math.min(...t), app.now, countdown) : 'No reset yet';
  };
  const highest = (kind: 'window' | 'week') => {
    const known = each.filter((e) => e.g[kind].value !== null);
    if (!known.length) return 'no readings yet';
    const top = known.reduce((a, b) => (b.g[kind].value! > a.g[kind].value! ? b : a));
    return `${PROVIDER_SHORT[top.p]} highest at ${pct(top.g[kind].value)}`;
  };
</script>

{#snippet inst(g: GaugeView, kind: 'window' | 'week', cap: string)}
  {@const reset = soonest(kind)}
  {@const [at, left] = reset.split(' · ')}
  <Gauge size={kind === 'window' ? 'xl' : 'lg'} label={g.label} value={g.value} limit={g.limit} limitLabel={kind === 'window' ? 'average budget' : 'average cap today'} />
  <span class="cap">{cap}</span>
  <span class="meta tabular" use:tooltip={`Soonest reset: ${reset}`}>{#if left}↻ {at} · {left}{:else}{reset}{/if}</span>
  <span class="meta tabular" use:tooltip={g.summary}>{highest(kind)}</span>
{/snippet}

{#if avg}
  <section class="pod" aria-label="Average usage">
    <header class="pod-head">
      <h2 class="pod-name"><span class="mark" aria-hidden="true"></span>Average</h2>
      <span class="src tabular" use:tooltip={"The accounts' usage averaged; each one still stops at its own limits"}>
        {avg.of.length === list.length ? `of ${plural(list.length, 'account')}` : `${avg.of.length} of ${list.length} accounts read`}
      </span>
    </header>
    <div class="gauges">
      <div class="inst big">{@render inst(avg.window, 'window', 'Usage windows')}</div>
      <div class="inst">{@render inst(avg.week, 'week', 'Weeks')}</div>
    </div>
  </section>
{/if}

<style>
  .pod {
    display: flex;
    flex-direction: column;
    min-width: 0;
    container-type: inline-size;
  }
  .pod-head {
    display: flex;
    align-items: center;
    gap: 6px 10px;
    min-height: 30px;
    min-width: 0;
  }
  .pod-name {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-2);
  }
  .mark {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--usage);
  }
  .src {
    min-width: 0;
    color: var(--ink-3);
    font-size: calc(12px * var(--fs, 1));
    white-space: nowrap;
  }
  .gauges {
    padding-top: 12px;
    display: flex;
    align-items: flex-end;
    justify-content: space-evenly;
    gap: 16px;
    min-width: 0;
  }
  .inst {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    text-align: center;
  }
  .inst :global(.gauge) {
    margin-bottom: 6px;
  }
  .cap {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .meta {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
  }
  @container (max-width: 330px) {
    .big :global(.gauge) {
      --gauge-size: 132px;
    }
    .inst:not(.big) :global(.gauge) {
      --gauge-size: 96px;
    }
    .gauges {
      gap: 8px;
    }
  }
</style>
