<script lang="ts">
  import InsightPanel from './InsightPanel.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { pct } from '../../lib/format.ts';

  // The last 12 runs: the estimate made before each (a hatched band) and what it used (a dot, green inside the band).
  let { box = false }: { box?: boolean } = $props();
  const s = $derived(app.state!);

  const est = $derived.by(() => {
    const last = s.stats.estVsActual.slice(-12);
    // Scaled to the estimates, so one runaway run doesn't flatten the rest: it sits at the top, marked as off the chart.
    const top = Math.max(1, ...last.map((p) => p.hi)) * 1.3;
    const at = (v: number) => `${((Math.min(v, top) / top) * 100).toFixed(1)}%`;
    return {
      bars: last.map((p) => ({ lo: at(p.lo), band: `${(((Math.min(p.hi, top) - p.lo) / top) * 100).toFixed(1)}%`, at: at(p.actual), clip: p.actual > top, inside: p.actual >= p.lo && p.actual <= p.hi, tip: `Estimated ${pct(p.lo, 1)}–${pct(p.hi, 1)}, used ${pct(p.actual, 2)}` })),
      inside: last.filter((p) => p.actual >= p.lo && p.actual <= p.hi).length,
      above: last.filter((p) => p.actual > p.hi).length,
      below: last.filter((p) => p.actual < p.lo).length,
      count: last.length,
    };
  });
</script>

<InsightPanel title="Estimate against actual" sub={est.count ? `last ${est.count} runs` : ''} subInline {box}>
  {#if est.count}
    <div class="bars" class:fill={box} role="img" aria-label="{est.count} runs: {est.inside} landed inside their estimate, {est.above} above and {est.below} below">
      {#each est.bars as b, i (i)}
        <span class="bcol" title={b.tip}>
          <span class="band" style="bottom: {b.lo}; height: {b.band}"></span>
          <span class="dot" class:out={!b.inside} class:clip={b.clip} style="bottom: {b.at}"></span>
        </span>
      {/each}
    </div>
    <div class="legend">
      <span><span class="sw hatch"></span>Estimate before the run</span>
      <span><span class="sw dotg"></span>Landed inside ({est.inside})</span>
      <span><span class="sw doto"></span>Landed outside ({est.above + est.below})</span>
    </div>
  {:else}
    <p class="empty" class:fill={box}>Finished runs with an estimate show up here.</p>
  {/if}
</InsightPanel>

<style>
  .bars {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    height: 180px;
    margin-top: 16px;
    border-bottom: 1px solid var(--line);
  }
  .bars.fill {
    flex: 1 1 auto;
    height: auto;
    min-height: 80px;
    margin-top: 10px;
  }
  .bcol {
    position: relative;
    flex: 1;
    height: 100%;
  }
  .band {
    position: absolute;
    left: 25%;
    right: 25%;
    border-radius: 4px;
    background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--usage-hi) 55%, transparent) 0 2px, color-mix(in srgb, var(--usage-hi) 14%, transparent) 2px 5px);
  }
  .dot {
    position: absolute;
    left: 50%;
    width: 10px;
    height: 10px;
    margin: 0 0 -5px -5px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 2px var(--surface-1);
  }
  .dot.out {
    background: var(--warning);
  }
  /* Above the chart's top: a ring at the top edge instead of a dot. */
  .dot.clip {
    background: var(--surface-1);
    box-shadow: 0 0 0 2px var(--warning);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    margin-top: 12px;
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-2);
  }
  .legend > span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .sw {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 3px;
  }
  .sw.hatch {
    width: 16px;
    height: 8px;
    background: repeating-linear-gradient(135deg, var(--usage-hi) 0 2px, transparent 2px 5px);
  }
  .sw.dotg,
  .sw.doto {
    border-radius: 50%;
    background: var(--good);
  }
  .sw.doto {
    background: var(--warning);
  }
  .empty {
    display: grid;
    place-items: center;
    min-height: 180px;
    font-size: calc(13px * var(--fs));
    color: var(--ink-3);
  }
  .empty.fill {
    flex: 1 1 auto;
    min-height: 60px;
  }
</style>
