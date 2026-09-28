<script lang="ts">
  import type { AppState } from '../../../shared/types.ts';
  import Icon from './Icon.svelte';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { countdown, elapsed } from '../lib/format.ts';

  let { appState }: { appState: AppState } = $props();
  const ap = $derived(appState.autopilot);
  let confirmStop = $state(false);
  let busy = $state(false);

  async function act(action: 'start' | 'pause' | 'stop') {
    busy = true;
    try {
      await api.post('/autopilot', { action });
      if (action === 'start') toast('info', 'Autopilot started', 'Taking the top card of This week when the budget allows.');
    } catch (e) {
      toast('error', 'Could not change autopilot', (e as Error).message);
    } finally {
      busy = false;
      confirmStop = false;
    }
  }

  const enabledProjects = $derived(appState.projects.filter((p) => p.enabled));
  const current = $derived(ap.current && ap.current.taskId ? ap.current : null);
  const currentProject = $derived(current ? appState.projects.find((p) => p.id === current.projectId) : null);

  const orb = $derived(
    { off: 'var(--neutral)', idle: 'var(--good)', waiting: 'var(--warning)', working: 'var(--good)', pausing: 'var(--serious)' }[ap.mode],
  );
  const live = $derived(ap.mode === 'working' || ap.mode === 'pausing');

  const headline = $derived(
    {
      off: 'Off',
      idle: 'Idle',
      waiting: 'Waiting',
      working: 'Working',
      pausing: 'Finishing up',
    }[ap.mode],
  );
</script>

<section class="card relative flex h-full flex-col overflow-hidden p-5">
  {#if live}
    <div class="absolute inset-x-0 top-0 h-[3px] overflow-hidden bg-surface-3">
      <div class="h-full w-1/3 animate-[slide_1.6s_ease-in-out_infinite] rounded-full bg-good"></div>
    </div>
  {/if}
  <header class="flex items-center justify-between">
    <h2 class="card-title"><span class="badge-icon" style="--tint: var(--series-2)"><Icon name="board" size={16} /></span> Autopilot</h2>
    <a href="#/projects" class="group flex items-center gap-1 rounded-full border border-line bg-surface-2/60 px-2.5 py-1 text-xs text-ink-2 transition-colors hover:text-ink">
      {enabledProjects.length} project{enabledProjects.length === 1 ? '' : 's'}
      <span class="transition-transform group-hover:translate-x-0.5"><Icon name="chevron" size={12} /></span>
    </a>
  </header>

  <div class="mt-5 flex items-center gap-4">
    <span class="relative flex h-12 w-12 shrink-0 items-center justify-center" aria-hidden="true">
      {#if ap.mode !== 'off'}
        <span class="absolute inset-0 rounded-full" style="background: {orb}; animation: breathe {live ? '1.6s' : '3.2s'} ease-in-out infinite"></span>
      {/if}
      <span class="absolute inset-1.5 rounded-full opacity-25" style="background: {orb}"></span>
      <span class="relative h-4 w-4 rounded-full shadow-[0_0_12px_currentColor]" style="background: {orb}; color: {orb}"></span>
    </span>
    <div class="min-w-0">
      <div class="flex flex-wrap items-baseline gap-x-3">
        <span class="text-[28px] leading-tight font-semibold tracking-tight">{headline}</span>
        {#if ap.nextWakeAt && (ap.mode === 'waiting' || ap.mode === 'idle')}
          <span class="tabular text-sm text-ink-3">next check in {countdown(ap.nextWakeAt, app.now)}</span>
        {/if}
      </div>
      <p class="min-h-5 text-[13px] text-ink-2">{ap.reason}</p>
    </div>
  </div>

  {#if current}
    <div class="mt-4 rounded-2xl border border-line bg-surface-2 p-3.5">
      <div class="label">{currentProject?.name ?? 'Task'} · {current.step}</div>
      <div class="mt-1 truncate text-sm font-medium" title={current.title}>{current.title}</div>
      <div class="tabular mt-0.5 text-xs text-ink-3">running for {elapsed(current.startedAt, app.now)}</div>
    </div>
  {/if}

  {#if !current && enabledProjects.length}
    <ul class="mt-3 space-y-2">
      {#each enabledProjects.slice(0, 3) as p}
        {@const b = appState.boards.find((x) => x.projectId === p.id)}
        <li class="rounded-2xl border border-line bg-surface-2/40 px-3.5 py-2.5 transition-colors hover:border-line-strong">
          <div class="flex items-center gap-2 text-[13px]">
            <a href="#/projects/{p.id}" class="truncate font-medium hover:underline">{p.name}</a>
            {#if b?.error}<span class="ml-auto text-xs text-critical">{b.error}</span>{/if}
          </div>
          {#if b && !b.error}
            <div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-3">
              {#each ['This week', 'Doing', 'Blocked', 'Testing'] as lane}
                {@const n = b.counts[lane] ?? 0}
                <span class={lane === 'Blocked' && n ? 'font-medium text-critical' : ''}>{lane === 'Blocked' && n ? '⛔ ' : ''}{lane} <span class="tabular text-ink-2">{n}</span></span>
              {/each}
            </div>
            {#if b.next}<div class="mt-1 truncate text-xs text-ink-2" title={b.next}>Next: {b.next}</div>{/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  <div class="mt-auto flex flex-wrap gap-2 pt-4">
    {#if !ap.enabled}
      <button class="btn btn-primary flex-1" onclick={() => act('start')} disabled={busy || enabledProjects.length === 0}>
        <Icon name="play" size={15} fill /> Start autopilot
      </button>
    {:else}
      <button class="btn flex-1" onclick={() => act('pause')} disabled={busy}>
        <Icon name="pause" size={15} /> {ap.mode === 'working' ? 'Pause after this task' : 'Pause'}
      </button>
    {/if}
    {#if ap.mode === 'working' || ap.mode === 'pausing'}
      {#if confirmStop}
        <button class="btn btn-danger" onclick={() => act('stop')}>Stop now: card goes to Blocked</button>
        <button class="btn btn-ghost" onclick={() => (confirmStop = false)}>Cancel</button>
      {:else}
        <button class="btn btn-danger" onclick={() => (confirmStop = true)} title="Kill the running task now"><Icon name="stop" size={14} /> Stop now</button>
      {/if}
    {/if}
  </div>
  {#if enabledProjects.length === 0}
    <p class="mt-2 text-xs text-ink-3"><a href="#/projects/new" class="underline">Add a project</a> to start.</p>
  {/if}
</section>

<style>
  @keyframes -global-slide {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(300%);
    }
  }
</style>
