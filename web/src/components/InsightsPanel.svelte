<script lang="ts">
  import { PROVIDER_SHORT, type AppState, type Provider } from '../../../shared/types.ts';
  import UsageChart from '../charts/UsageChart.svelte';
  import EstVsActual from '../charts/EstVsActual.svelte';
  import TasksChart from '../charts/TasksChart.svelte';
  import Segmented from './Segmented.svelte';
  import Select from '../ui/Select.svelte';
  import { persisted, PREF } from '../lib/prefs.svelte.ts';
  import { media } from '../lib/media.svelte.ts';

  let { s }: { s: AppState } = $props();
  const tab = persisted<string>(PREF.insightsTab, 'usage');
  const saved = persisted<Provider>('clauto.chart-provider', 'claude');
  // The saved choice while it is added, else the first account that is.
  const provider = $derived(s.settings.providers.includes(saved.value) ? saved.value : s.settings.providers[0]);
  const points = $derived(provider === 'codex' ? s.stats.codexUsageSeries : provider === 'antigravity' ? s.stats.antigravityUsageSeries : s.stats.usageSeries);
  let viewportHeight = $state(720);
  // Derive plot size independently of its contents. Measuring the plot's own flex parent
  // creates a resize feedback loop when enlarged text wraps the chart controls.
  // A laptop-height window keeps the panel at its minimum height, so the plot takes the room that leaves (not a sliver).
  const height = $derived(!media.lg ? 160 : viewportHeight >= 850 ? Math.min(240, Math.round(viewportHeight * .39 - 180)) : Math.max(84, Math.min(124, viewportHeight - 650)));
</script>

<svelte:window bind:innerHeight={viewportHeight} />

<div class="insights">
  <div class="insight-controls">
    <Segmented size="sm" fit={media.phone} label="Insight chart" options={[['usage', 'Usage'], ['estimates', 'Accuracy'], ['cards', 'Cards']] as const} bind:value={tab.value} />
    {#if tab.value === 'usage'}
      {#if s.settings.providers.length > 1}
        <Select label="Usage chart provider" size="sm" inline value={provider} onchange={(v) => (saved.value = v as Provider)} options={s.settings.providers.map((p) => ({ value: p, label: PROVIDER_SHORT[p] }))} />
      {:else}<span class="period">{PROVIDER_SHORT[provider].toUpperCase()}</span>{/if}
    {:else}<span class="period">{tab.value === 'cards' ? 'THIS WEEK' : 'CLAUDE ESTIMATES'}</span>{/if}
  </div>
  {#key tab.value}
    <div class="chart appear">
      {#if tab.value === 'usage'}
        <UsageChart {points} settings={s.settings} avg={provider === 'claude' ? s.stats.avgTaskPct : null} {height} {provider} weekResetsAt={s.providerUsage[provider].week.resetsAt} />
      {:else if tab.value === 'estimates'}
        <EstVsActual points={s.stats.estVsActual} accuracy={s.stats.estAccuracy} {height} />
      {:else}
        <TasksChart days={s.stats.tasksPerDay} doneThisWeek={s.stats.tasksThisWeek} {height} />
      {/if}
    </div>
  {/key}
</div>

<style>
  .insights { display: flex; flex-direction: column; height: 100%; min-width: 0; }
  .insight-controls { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-block: 10px 6px; }
  /* The chart switch keeps its size whatever sits at the other end (a provider menu or a label), which gives way
     instead: the menu narrows, a label takes a second line. On a phone each option is as wide as its label (fit). */
  .insight-controls > :global(.seg) { flex: none; }
  .insight-controls > :global(.select-trigger) { flex: 0 1 auto; min-width: 0; }
  .period {
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden;
    min-width: 0; text-align: right; overflow-wrap: anywhere;
    font-size: calc(10px * var(--fs)); line-height: calc(13px * var(--fs)); letter-spacing: .08em; font-weight: 550; color: var(--ink-3);
  }
  .chart { flex: 1; min-height: 150px; min-width: 0; }
  .chart :global(.cs-t) { font-size: calc(12px * var(--fs)); font-weight: 500; color: var(--ink-2); }
  .chart :global(.kpi) { margin-top: 0; }
  .chart :global(.kl) { font-size: calc(11px * var(--fs)); }
  .chart :global(.cs-b) { margin-top: 6px; }
</style>
