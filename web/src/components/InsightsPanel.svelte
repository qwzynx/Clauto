<script lang="ts">
  import type { AppState } from '../../../shared/types.ts';
  import Panel from '../ui/Panel.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import UsageChart from '../charts/UsageChart.svelte';
  import EstVsActual from '../charts/EstVsActual.svelte';
  import TasksChart from '../charts/TasksChart.svelte';
  import { persisted, PREF } from '../lib/prefs.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { pct } from '../lib/format.ts';

  let { s, class: cls = '', style = undefined }: { s: AppState; class?: string; style?: string } = $props();

  // <1280: tabs, one chart at a time. ≥1280: all three side by side.
  const saved = persisted<string>(PREF.insightsTab, 'usage');
  const provider = persisted<'claude' | 'codex'>('clauto.chart-provider', 'claude');
  const points = $derived(provider.value === 'codex' ? s.stats.codexUsageSeries : s.stats.usageSeries);
  const avg = $derived(provider.value === 'codex' ? null : s.stats.avgTaskPct);
  let tab = $state(['usage', 'estimates', 'cards'].includes(saved.value) ? saved.value : 'usage');
  const items = $derived([
    { id: 'usage', label: 'Usage', meta: pct(avg) },
    { id: 'estimates', label: 'Claude estimates', meta: s.stats.estAccuracy === null ? '–' : `${Math.round(s.stats.estAccuracy * 100)}%` },
    { id: 'cards', label: 'Cards', meta: String(s.stats.tasksThisWeek) },
  ]);
  const base = $derived(media.desktop ? 200 : 184);

  // Beside Activity (tablet) this panel is stretched to the row: the plot takes the spare height instead of leaving a gap.
  let wrap = $state<HTMLElement>();
  let inner = $state<HTMLElement>();
  let extra = $state(0);
  $effect(() => {
    if (!wrap || !inner) return;
    const panel = wrap.firstElementChild as HTMLElement;
    const measure = () => {
      const cs = getComputedStyle(panel);
      const room = wrap!.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth);
      const next = Math.min(240, Math.max(0, Math.floor(extra + room - inner!.offsetHeight)));
      if (next !== extra) extra = next;
    };
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    ro.observe(inner);
    measure();
    return () => ro.disconnect();
  });
  const height = $derived(base + extra);
</script>

<div class="ins {cls}" {style} bind:this={wrap}>
  <Panel label="Insights">
    <div class="in" bind:this={inner}>
    <h2 class="sr-only">Insights</h2>
    <select class="input" aria-label="Usage chart provider" bind:value={provider.value}><option value="claude">Claude usage history</option><option value="codex">Codex usage history</option></select>
    {#if media.desktop}
      <div class="cols">
        <div class="col"><UsageChart {points} settings={s.settings} {avg} {height} provider={provider.value} weekResetsAt={s.providerUsage[provider.value].week.resetsAt} /></div>
        <div class="col"><EstVsActual points={s.stats.estVsActual} accuracy={s.stats.estAccuracy} {height} /></div>
        <div class="col"><TasksChart days={s.stats.tasksPerDay} doneThisWeek={s.stats.tasksThisWeek} {height} /></div>
      </div>
    {:else}
      <Tabs {items} bind:value={tab} label="Insights" id="ins" onchange={(v) => (saved.value = v)} />
      <div class="tp" role="tabpanel" id="ins-panel-{tab}" aria-labelledby="ins-tab-{tab}">
        {#if tab === 'usage'}
          <UsageChart {points} settings={s.settings} {avg} {height} provider={provider.value} weekResetsAt={s.providerUsage[provider.value].week.resetsAt} />
        {:else if tab === 'estimates'}
          <EstVsActual points={s.stats.estVsActual} accuracy={s.stats.estAccuracy} {height} />
        {:else}
          <TasksChart days={s.stats.tasksPerDay} doneThisWeek={s.stats.tasksThisWeek} {height} />
        {/if}
      </div>
    {/if}
    </div>
  </Panel>
</div>

<style>
  /* Stretches with its grid row (beside Activity on tablet) so neither panel leaves a gap. */
  .ins {
    display: flex;
    flex-direction: column;
  }
  .ins > :global(.panel) {
    flex: 1;
    min-width: 0;
  }
  .tp {
    min-width: 0;
    margin-top: 12px;
  }
  .cols {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    min-width: 0;
  }
  .col {
    min-width: 0;
    padding: 0 20px;
    border-left: 1px solid var(--line-subtle);
  }
  .col:first-child {
    padding-left: 0;
    border-left: 0;
  }
  .col:last-child {
    padding-right: 0;
  }
</style>
