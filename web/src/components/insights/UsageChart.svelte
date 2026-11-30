<script lang="ts">
  import { PROVIDER_SHORT, type Provider } from '../../../../shared/types.ts';
  import { limitsFor, weekCapToday } from '../../../../shared/limits.ts';
  import Segmented from '../Segmented.svelte';
  import InsightPanel from './InsightPanel.svelte';
  import { app, simple } from '../../lib/store.svelte.ts';
  import { clockTime, pct, weekdayShort } from '../../lib/format.ts';
  import { lastSevenDays, nextId, spanOf, DAY, type Period } from './runs.svelte.ts';

  // An account's window or week, every reading over the last day or week, against the line autopilot stops at (the
  // weekly cap for the week). The measure can be switched in place.
  let {
    provider,
    period,
    measure,
    onmeasure,
    box = false,
  }: {
    provider: Provider;
    period: Period;
    measure: 'window' | 'week';
    onmeasure: (m: 'window' | 'week') => void;
    box?: boolean;
  } = $props();
  const s = $derived(app.state!);

  const span = $derived(spanOf(period));
  // The minute clock: the chart needs the time to the minute, not every second.
  const from = $derived(app.minute - span);
  const days7 = $derived(lastSevenDays(app.minute));
  const series = $derived((provider === 'codex' ? s.stats.codexUsageSeries : provider === 'antigravity' ? s.stats.antigravityUsageSeries : s.stats.usageSeries).filter((p) => p.t >= from));
  const lim = $derived(limitsFor(s.settings, provider));
  const usage = $derived(s.providerUsage[provider]);
  const budget = $derived(measure === 'window' ? lim.windowBudgetPct : weekCapToday(lim, new Date(app.minute), usage.week.resetsAt));
  const lineName = $derived(measure === 'window' ? (simple() ? 'Window limit' : 'Autopilot budget') : simple() ? 'Week limit' : 'Weekly cap');
  const W = 700, H = 220;
  const grad = nextId('ins-area');
  const chart = $derived.by(() => {
    const pts = series.map((p) => ({ t: p.t, v: measure === 'window' ? p.window : p.week })).filter((p) => p.v !== null) as { t: number; v: number }[];
    const x = (t: number) => ((t - from) / span) * W;
    const y = (v: number) => H - (Math.min(100, Math.max(0, v)) / 100) * H;
    // Steps: a reading holds until the next one (Clauto reads usage when it changes, so a straight line between two
    // readings would invent values in between). The last one runs on to now.
    let line = '';
    pts.forEach((p, i) => (line += i ? ` H ${x(p.t).toFixed(1)} V ${y(p.v).toFixed(1)}` : `M ${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`));
    if (pts.length) line += ` H ${x(app.minute).toFixed(1)}`;
    const area = pts.length ? `${line} V ${H} H ${x(pts[0].t).toFixed(1)} Z` : '';
    const peak = pts.reduce<{ t: number; v: number } | null>((m, p) => (!m || p.v > m.v ? p : m), null);
    const over = pts.filter((p, i) => p.v >= budget && (i === 0 || pts[i - 1].v < budget)).length;
    const ticks = period === 'day' ? Array.from({ length: 5 }, (_, i) => from + (i * span) / 4) : days7.map((d) => d + DAY / 2);
    return {
      line,
      area,
      grid: (period === 'day' ? ticks.slice(1, -1) : days7.slice(1)).map((t) => `M ${x(t).toFixed(1)} 0 V ${H}`).join(' '),
      budgetY: y(budget),
      peak: peak ? { left: `${Math.min(92, Math.max(8, (x(peak.t) / W) * 100)).toFixed(1)}%`, text: `${pct(peak.v, 0)} · ${weekdayShort(peak.t)} ${clockTime(peak.t)}` } : null,
      labels: ticks.map((t) => (period === 'day' ? clockTime(t) : weekdayShort(t))),
      over,
      empty: pts.length < 2,
      aria: pts.length ? `${PROVIDER_SHORT[provider]} ${measure === 'window' ? '5-hour window' : 'week'} use over the last ${period === 'day' ? '24 hours' : '7 days'}${peak ? `, peaking at ${pct(peak.v, 0)}` : ''}${over ? `; it passed the ${budget}% line ${over} ${over === 1 ? 'time' : 'times'}` : ''}.` : 'No readings yet',
    };
  });
</script>

<InsightPanel title="Usage over time" sub="{PROVIDER_SHORT[provider]}, {measure === 'window' ? '5-hour window' : 'week'}{box ? `, ${period === 'day' ? '24 hours' : '7 days'}` : ', each reading'}" subInline {box}>
  {#snippet actions()}
    <Segmented size="sm" label="Measure" options={[['window', box ? '5h' : '5-hour window'], ['week', 'Week']] as const} value={measure} onchange={onmeasure} />
  {/snippet}
  <div class="plot" class:fill={box}>
    <div class="yax" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>
    <div class="area">
      <div class="canvas">
        {#if chart.empty}
          <p class="empty">Not enough readings in this period yet.</p>
        {:else}
          <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none" width="100%" height="100%" role="img" aria-label={chart.aria}>
            <defs><linearGradient id={grad} x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="ga0"></stop><stop offset="1" class="ga1"></stop></linearGradient></defs>
            <path d="M 0 {H / 2} H {W} M 0 {H - 0.5} H {W}" class="gl" vector-effect="non-scaling-stroke"></path>
            <path d={chart.grid} class="gd" vector-effect="non-scaling-stroke"></path>
            <path d={chart.area} fill="url(#{grad})"></path>
            <path d={chart.line} class="ln" vector-effect="non-scaling-stroke"></path>
            {#if budget < 100}<path d="M 0 {chart.budgetY} H {W}" class="bl" vector-effect="non-scaling-stroke"></path>{/if}
          </svg>
          {#if budget < 100}<span class="btag" style="top: max(2px, calc({((chart.budgetY / H) * 100).toFixed(2)}% - 18px))">{lineName} {pct(budget, 0)}</span>{/if}
          {#if chart.peak}<span class="peak tabular" style="left: {chart.peak.left}">{chart.peak.text}</span>{/if}
        {/if}
      </div>
      <div class="xax" aria-hidden="true">{#each chart.labels as l, i (i)}<span>{l}</span>{/each}</div>
    </div>
  </div>
</InsightPanel>

<style>
  .plot {
    display: flex;
    gap: 10px;
    margin-top: 16px;
  }
  .yax {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: 38px;
    height: 220px;
    font-family: var(--font-mono);
    font-size: calc(11px * var(--fs));
    color: var(--ink-3);
    text-align: right;
  }
  .area {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .canvas {
    position: relative;
    height: 220px;
  }
  /* In a Cockpit box the chart takes the height the box has. */
  .plot.fill {
    flex: 1 1 auto;
    min-height: 90px;
    margin-top: 8px;
  }
  .fill .yax {
    height: auto;
    margin-bottom: calc(8px + 16px * var(--fs));
  }
  .fill .canvas {
    flex: 1 1 auto;
    height: auto;
    min-height: 60px;
  }
  .canvas svg {
    position: absolute;
    inset: 0;
    display: block;
  }
  .ga0 { stop-color: var(--usage); stop-opacity: 0.32; }
  .ga1 { stop-color: var(--usage); stop-opacity: 0; }
  .gl,
  .gd {
    fill: none;
    stroke: var(--line-subtle);
    stroke-width: 1;
  }
  .ln {
    fill: none;
    stroke: var(--usage);
    stroke-width: 1.8;
    stroke-linejoin: round;
  }
  .bl {
    fill: none;
    stroke: var(--limit);
    stroke-width: 1.3;
    stroke-dasharray: 5 5;
  }
  .btag {
    position: absolute;
    left: 6px;
    font-size: calc(11.5px * var(--fs));
    color: var(--limit);
  }
  .peak {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--surface-3);
    font-size: calc(11.5px * var(--fs));
    white-space: nowrap;
  }
  .xax {
    display: flex;
    justify-content: space-between;
    margin-top: 8px;
    font-size: calc(11.5px * var(--fs));
    line-height: calc(16px * var(--fs));
    color: var(--ink-3);
  }
  .empty {
    display: grid;
    place-items: center;
    height: 100%;
    font-size: calc(13px * var(--fs));
    color: var(--ink-3);
  }
</style>
