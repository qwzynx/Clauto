<script lang="ts">
  import type { RunSummary } from '../../../../shared/types.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { pct } from '../../lib/format.ts';
  import { DAY, finishedRuns, lastSevenDays, useInsightRuns } from './runs.svelte.ts';

  // The four numbers that matter at a glance, each with its last seven days as a line: what a card costs, how often the
  // estimates land, how many cards got done, how many runs today. On Insights each is a panel; as a Cockpit box
  // (`box`) they share one.
  let { box = false }: { box?: boolean } = $props();
  const s = $derived(app.state!);
  useInsightRuns();

  const done = $derived(finishedRuns());
  const days7 = $derived(lastSevenDays(app.minute));
  const perDay = <T,>(fn: (rs: RunSummary[]) => T) => days7.map((d) => fn(done.filter((r) => r.startedAt >= d && r.startedAt < d + DAY)));
  const spark = (vals: number[]) => {
    const max = Math.max(...vals), min = Math.min(...vals);
    return vals.map((v, i) => `${i ? 'L' : 'M'} ${((i * 100) / Math.max(1, vals.length - 1)).toFixed(1)} ${(27 - ((v - min) / (max - min || 1)) * 24).toFixed(1)}`).join(' ');
  };
  const pairs = $derived(s.stats.estVsActual);
  const recent40 = $derived(pairs.slice(-40));
  const hits = $derived(recent40.filter((p) => p.actual >= p.lo && p.actual <= p.hi).length);
  const weekDays = $derived(s.stats.tasksPerDay.slice(-7));
  const lastWeek = $derived(s.stats.tasksPerDay.slice(-14, -7).reduce((n, d) => n + d.done + d.testing, 0));
  const runsPerDay = $derived(perDay((rs) => rs.length));
  const busiest = $derived.by(() => {
    const i = runsPerDay.indexOf(Math.max(...runsPerDay));
    return runsPerDay[i] ? `${runsPerDay[i]} on ${new Date(days7[i]).toLocaleDateString([], { weekday: 'long' })}` : '';
  });
  const kpis = $derived([
    {
      label: 'Average per card', value: s.stats.avgTaskPct === null ? '–' : pct(s.stats.avgTaskPct, 0), unit: 'of a window', tone: 'usage',
      spark: spark(perDay((rs) => { const t = rs.filter((r) => r.kind === 'task' && r.actualWindow); return t.length ? t.reduce((n, r) => n + (r.actualWindow ?? 0), 0) / t.length : 0; })),
      note: 'over the last 30 finished cards',
    },
    {
      label: 'Estimates on target', value: s.stats.estAccuracy === null ? '–' : pct(s.stats.estAccuracy * 100, 0), unit: 'of runs', tone: 'good',
      spark: spark(recent40.map((_, i) => { const w = recent40.slice(Math.max(0, i - 7), i + 1); return w.filter((p) => p.actual >= p.lo && p.actual <= p.hi).length / w.length; })),
      note: recent40.length ? `${hits} of ${recent40.length} runs landed inside` : 'needs a few finished runs',
    },
    {
      label: 'Cards done', value: String(s.stats.tasksThisWeek), unit: 'this week', tone: 'violet',
      spark: spark(weekDays.map((d) => d.done + d.testing)),
      note: `${lastWeek} the week before`,
    },
    {
      label: 'Runs today', value: String(s.stats.runsToday), unit: s.stats.runsToday === 1 ? 'run' : 'runs', tone: 'limit',
      spark: spark(runsPerDay),
      note: busiest ? `busiest day: ${busiest}` : 'none in the last 7 days',
    },
  ]);
</script>

{#snippet tile(k: (typeof kpis)[number])}
  <div class="kl">{k.label}</div>
  <div class="kv-row">
    <span class="kv tabular">{k.value}<span class="ku">{k.unit}</span></span>
    <svg class="spark tone-{k.tone}" width="96" height="30" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d={k.spark} fill="none" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path></svg>
  </div>
  <div class="kn">{k.note}</div>
{/snippet}

{#if box}
  <section class="panel panel-flush kbox" aria-label="Key numbers">
    {#each kpis as k (k.label)}<div class="kpi cell" role="group" aria-label={k.label}>{@render tile(k)}</div>{/each}
  </section>
{:else}
  <div class="kpis">
    {#each kpis as k (k.label)}<section class="kpi panel" aria-label={k.label}>{@render tile(k)}</section>{/each}
  </div>
{/if}

<style>
  .kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
    gap: 16px;
    margin-bottom: 20px;
  }
  .kpi {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 16px 18px;
  }
  /* One box: the four side by side as space allows, split by hairlines, scrolling if it is made too small. */
  .kbox {
    height: 100%;
    box-sizing: border-box;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr));
    align-content: start;
    overflow: auto;
    gap: 1px;
    background: var(--line-subtle);
  }
  .cell {
    min-width: 0;
    padding: 14px 18px;
    background: var(--surface-1);
  }
  .kl,
  .kn {
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  .kv-row {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
  }
  .kv {
    font-size: calc(30px * var(--fs));
    line-height: 1.1;
    font-weight: 650;
    letter-spacing: -0.03em;
    white-space: nowrap;
  }
  .cell .kv {
    font-size: calc(26px * var(--fs));
  }
  .ku {
    margin-left: 6px;
    font-size: calc(14px * var(--fs));
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .spark {
    flex: none;
    min-width: 0;
  }
  .spark path {
    stroke: var(--tone);
  }
  .tone-usage { --tone: var(--usage); }
  .tone-good { --tone: var(--good); }
  .tone-violet { --tone: #a78bfa; }
  .tone-limit { --tone: var(--limit); }
  @media (max-width: 767.98px) {
    .kv {
      font-size: calc(26px * var(--fs));
    }
  }
</style>
