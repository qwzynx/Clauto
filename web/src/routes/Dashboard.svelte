<script lang="ts">
  import { app } from '../lib/store.svelte.ts';
  import UsageCard from '../components/UsageCard.svelte';
  import AutopilotCard from '../components/AutopilotCard.svelte';
  import StatTile from '../components/StatTile.svelte';
  import PromptBox from '../components/PromptBox.svelte';
  import EventRow from '../components/EventRow.svelte';
  import Icon from '../components/Icon.svelte';
  import UsageChart from '../charts/UsageChart.svelte';
  import EstVsActual from '../charts/EstVsActual.svelte';
  import TasksChart from '../charts/TasksChart.svelte';
  import { pct } from '../lib/format.ts';

  const s = $derived(app.state!);
  const nextReset = $derived(s.usage.window.resetsAt);

  const greeting = $derived.by(() => {
    const h = new Date(app.now).getHours();
    return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  });
  const active = $derived(s.projects.filter((p) => p.enabled).length);
  const today = $derived(new Date(app.now).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }));
</script>

<div class="rise mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
  <div>
    <p class="text-[13px] font-medium text-ink-3">{today}</p>
    <h1 class="page-title mt-0.5">{greeting}</h1>
  </div>
  <p class="text-[13px] text-ink-2">
    {s.stats.runsToday} run{s.stats.runsToday === 1 ? '' : 's'} today · {active} active project{active === 1 ? '' : 's'}
  </p>
</div>

<div class="grid gap-4 md:grid-cols-2">
  <div class="rise" style="--i: 1"><UsageCard usage={s.usage} settings={s.settings} /></div>
  <div class="rise" style="--i: 2"><AutopilotCard appState={s} /></div>
</div>

<div class="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
  <div class="rise" style="--i: 3">
    <StatTile label="Done this week" icon="check" tint="var(--good)" value={String(s.stats.tasksThisWeek)} hint="cards moved to Testing or Done since Monday" />
  </div>
  <div class="rise" style="--i: 4">
    <StatTile label="Avg per task" icon="bolt" tint="var(--series-2)" value={pct(s.stats.avgTaskPct)} hint="of a 5-hour window, last 30 tasks" />
  </div>
  <div class="rise" style="--i: 5">
    <StatTile label="Estimate accuracy" icon="sparkle" tint="var(--series-1)" value={s.stats.estAccuracy === null ? '–' : `${Math.round(s.stats.estAccuracy * 100)}%`} hint="runs that landed inside their estimated range" />
  </div>
  <div class="rise" style="--i: 6">
    <StatTile
      label="Runs today"
      icon="runs"
      tint="var(--ink-2)"
      value={String(s.stats.runsToday)}
      hint={nextReset ? `next window reset ${new Date(nextReset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'prompts and tasks'}
    />
  </div>
</div>

<div class="mt-4 grid gap-4 lg:grid-cols-3">
  <div class="rise min-w-0 lg:col-span-2" style="--i: 7">
    <PromptBox appState={s} />
  </div>
  <section class="card rise flex flex-col p-4 sm:p-5" style="--i: 8">
    <header class="flex items-center justify-between">
      <h2 class="card-title"><span class="badge-icon"><Icon name="board" size={16} /></span> Last board change</h2>
      <a href="#/history" class="btn h-8 rounded-full px-3 text-[13px]"><Icon name="history" size={15} /> History</a>
    </header>
    <div class="mt-4">
      {#if s.lastEvent}
        <EventRow event={s.lastEvent} />
      {:else}
        <p class="text-sm text-ink-3">Nothing yet. Card moves by you or Clauto show up here.</p>
      {/if}
    </div>
    {#if s.projects.length === 0}
      <div class="mt-auto rounded-2xl border border-dashed border-line-strong bg-surface-2/40 p-4 text-sm">
        <div class="font-medium">Set up your first project</div>
        <p class="mt-1 text-ink-2">Point Clauto at a git repo and its Obsidian Kanban board.</p>
        <a href="#/projects/new" class="btn btn-primary mt-3 h-8 text-[13px]"><Icon name="plus" size={15} /> Add project</a>
      </div>
    {/if}
  </section>
</div>

<div class="mt-4 grid gap-4 lg:grid-cols-3">
  <div class="rise min-w-0 lg:col-span-3 xl:col-span-1" style="--i: 9"><UsageChart points={s.stats.usageSeries} settings={s.settings} /></div>
  <div class="rise min-w-0 lg:col-span-1 xl:col-span-1" style="--i: 10"><EstVsActual points={s.stats.estVsActual} accuracy={s.stats.estAccuracy} /></div>
  <div class="rise min-w-0 lg:col-span-2 xl:col-span-1" style="--i: 11"><TasksChart days={s.stats.tasksPerDay} /></div>
</div>
