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
  // Only show Antigravity once it's in use, so a Claude-only setup stays uncluttered.
  const usages = $derived(
    s.usage.filter((u) => u.provider === 'claude' || u.source !== 'none' || s.projects.some((p) => p.provider === u.provider) || s.settings.defaultProvider === u.provider),
  );
  const soonestReset = $derived(
    Math.min(...s.usage.map((u) => u.window.resetsAt ?? Infinity)),
  );
</script>

<div class="grid gap-4 {usages.length > 1 ? 'lg:grid-cols-3' : 'md:grid-cols-2'}">
  {#each usages as u (u.provider)}
    <UsageCard usage={u} settings={s.settings} />
  {/each}
  <AutopilotCard appState={s} />
</div>

<div class="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
  <StatTile label="Done this week" value={String(s.stats.tasksThisWeek)} hint="cards moved to Testing or Done since Monday" />
  <StatTile label="Avg per task" value={pct(s.stats.avgTaskPct)} hint="of a 5-hour window, last 30 tasks" />
  <StatTile label="Estimate accuracy" value={s.stats.estAccuracy === null ? '–' : `${Math.round(s.stats.estAccuracy * 100)}%`} hint="runs that landed inside their estimated range" />
  <StatTile label="Runs today" value={String(s.stats.runsToday)} hint={Number.isFinite(soonestReset) ? `next window reset ${new Date(soonestReset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'prompts and tasks'} />
</div>

<div class="mt-4 grid gap-4 lg:grid-cols-3">
  <div class="min-w-0 lg:col-span-2">
    <PromptBox appState={s} />
  </div>
  <section class="card flex flex-col p-4 sm:p-5">
    <header class="flex items-center justify-between">
      <h2 class="text-[15px] font-semibold">Last board change</h2>
      <a href="#/history" class="btn h-8 px-2.5 text-[13px]"><Icon name="history" size={15} /> History</a>
    </header>
    <div class="mt-4">
      {#if s.lastEvent}
        <EventRow event={s.lastEvent} />
      {:else}
        <p class="text-sm text-ink-3">Nothing yet. Card moves by you or Clauto show up here.</p>
      {/if}
    </div>
    {#if s.projects.length === 0}
      <div class="mt-auto rounded-xl border border-dashed border-line-strong p-4 pt-4 text-sm">
        <div class="font-medium">Set up your first project</div>
        <p class="mt-1 text-ink-2">Point Clauto at a git repo and its Obsidian Kanban board.</p>
        <a href="#/projects/new" class="btn btn-primary mt-3 h-8 text-[13px]"><Icon name="plus" size={15} /> Add project</a>
      </div>
    {/if}
  </section>
</div>

<div class="mt-4 grid gap-4 lg:grid-cols-3">
  <div class="min-w-0 lg:col-span-3 xl:col-span-1"><UsageChart series={s.stats.usageSeries} settings={s.settings} /></div>
  <div class="min-w-0 lg:col-span-1 xl:col-span-1"><EstVsActual points={s.stats.estVsActual} accuracy={s.stats.estAccuracy} /></div>
  <div class="min-w-0 lg:col-span-2 xl:col-span-1"><TasksChart days={s.stats.tasksPerDay} /></div>
</div>
