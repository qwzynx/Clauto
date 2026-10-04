<script lang="ts">
  import { untrack } from 'svelte';
  import type { BoardEvent } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app } from '../lib/store.svelte.ts';
  import { persisted, PREF } from '../lib/prefs.svelte.ts';
  import { plural } from '../lib/format.ts';
  import { motion } from '../lib/motion.svelte.ts';
  import PageHeader from '../ui/PageHeader.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import RouteSkeleton from '../ui/RouteSkeleton.svelte';
  import Icon from '../components/Icon.svelte';
  import FilterBar, { type HistoryFilters } from '../components/history/FilterBar.svelte';
  import DayGroup from '../components/history/DayGroup.svelte';

  const DEFAULTS: HistoryFilters = { projectId: null, actor: 'all', lane: '' };
  const saved = persisted<Partial<HistoryFilters>>(PREF.historyFilters, DEFAULTS);

  const projects = $derived(app.state?.projects ?? []);
  // Saved filters are sanitised: a project that no longer exists (or junk in storage) falls back to "all".
  const filters = $derived.by<HistoryFilters>(() => {
    const s = saved.value ?? {};
    const pid = typeof s.projectId === 'number' && (!app.state || projects.some((p) => p.id === s.projectId)) ? s.projectId : null;
    const actor = s.actor === 'ai' || s.actor === 'user' ? s.actor : 'all';
    const lane = typeof s.lane === 'string' && ['doing', 'blocked', 'testing', 'done'].includes(s.lane) ? s.lane : '';
    return { projectId: pid, actor, lane };
  });
  const active = $derived(filters.projectId !== null || filters.actor !== 'all' || filters.lane !== '');
  const setFilters = (next: HistoryFilters) => (saved.value = next);
  const clearFilters = () => (saved.value = { ...DEFAULTS });

  let events = $state<BoardEvent[]>([]);
  let loading = $state(true);
  let loaded = $state(false);
  let error = $state('');
  let seq = 0;

  const withProject = (e: BoardEvent): BoardEvent => {
    if (e.projectName) return e;
    const p = app.state?.projects.find((p) => p.id === e.projectId);
    return p ? { ...e, projectName: p.name } : e;
  };

  async function load() {
    const my = ++seq;
    loading = true;
    error = '';
    try {
      const pid = filters.projectId;
      const list = await api.get<BoardEvent[]>(`/history?limit=1000${pid ? `&projectId=${pid}` : ''}`);
      if (my !== seq) return;
      events = list.map(withProject);
      loaded = true;
    } catch (e) {
      if (my !== seq) return;
      error = e instanceof Error ? e.message : 'Request failed';
    } finally {
      if (my === seq) loading = false;
    }
  }

  // Reload when the project filter changes (the server filters by project; actor and lane are instant).
  $effect(() => {
    void filters.projectId;
    untrack(load);
  });
  // The stream came back after a gap: catch up on what we missed without flashing a skeleton.
  let wasLive = true;
  $effect(() => {
    const live = app.link === 'live';
    if (live && !wasLive) untrack(load);
    wasLive = live;
  });

  const passes = (e: BoardEvent) =>
    (!filters.projectId || e.projectId === filters.projectId) &&
    (filters.actor === 'all' || e.actor === filters.actor) &&
    (!filters.lane || e.toLane.toLowerCase() === filters.lane);
  const shown = $derived(events.filter(passes));
  const countText = $derived(active && shown.length !== events.length ? `${shown.length} of ${plural(events.length, 'move')}` : plural(shown.length, 'move'));

  // Screen readers hear the count once after the person changes a filter (and its results are in), nothing more.
  let announce = $state('');
  let announceNext = false;
  let filterKey = untrack(() => JSON.stringify(filters));
  $effect(() => {
    const k = JSON.stringify(filters);
    if (k === filterKey) return;
    filterKey = k;
    announceNext = true;
  });
  $effect(() => {
    if (announceNext && loaded && !loading) {
      announceNext = false;
      announce = countText;
    }
  });

  const groups = $derived.by(() => {
    const out: { day: string; items: BoardEvent[] }[] = [];
    for (const e of shown) {
      const day = new Date(e.ts).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
      if (out.at(-1)?.day !== day) out.push({ day, items: [] });
      out.at(-1)!.items.push(e);
    }
    return out;
  });

  // ---- live: a board event is prepended (no refetch) and washes in; scrolled away, a pill says so ----
  let fresh = $state<Record<number, true>>({});
  let newCount = $state(0);
  let scrolledAway = $state(false);

  const freshTimers = new Set<ReturnType<typeof setTimeout>>();
  $effect(() => () => freshTimers.forEach(clearTimeout));

  function onBoard(e: BoardEvent) {
    if (loading || !loaded || events.some((x) => x.id === e.id)) return;
    events = [withProject(e), ...events]; // kept even when filtered out, so clearing a filter shows it
    if (!passes(e)) return;
    fresh[e.id] = true;
    const t = setTimeout(() => {
      freshTimers.delete(t);
      delete fresh[e.id];
    }, 2200);
    freshTimers.add(t);
    if (scrolledAway) newCount++;
  }
  $effect(() => {
    const e = app.lastBoardEvent;
    if (e) untrack(() => onBoard(e));
  });
  $effect(() => {
    const onScroll = () => {
      scrolledAway = window.scrollY > 240;
      if (!scrolledAway) newCount = 0;
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  });
  function toTop() {
    window.scrollTo({ top: 0, behavior: motion.reduced ? 'auto' : 'smooth' });
    newCount = 0;
  }

  let barH = $state(48);
  const showList = $derived(!error || events.length > 0);
</script>

<div class="hist" style="--fb-h: {barH}px">
  <PageHeader title="Board history" subtitle="Every card move, by you or by Clauto.">
    {#snippet actions()}
      {#if loaded && (events.length > 0 || active)}
        <span class="count tabular">{countText}</span>
      {/if}
    {/snippet}
  </PageHeader>

  <p class="sr-only" role="status">{announce}</p>

  <div class="bar" bind:offsetHeight={barH}>
    <FilterBar {filters} {projects} {active} onchange={setFilters} onclear={clearFilters} />
  </div>

  {#if newCount > 0}
    <button type="button" class="newpill" onclick={toTop}>
      <Icon name="arrow-up" size={14} />{newCount === 1 ? '1 new move' : `${newCount} new moves`}
    </button>
  {/if}

  <div class="content" class:refetch={loading && loaded} aria-busy={loading}>
    {#if !showList}
      <ErrorState title="Couldn't load the board history" description={error} onretry={load} retrying={loading} />
    {:else if loading && !loaded}
      <RouteSkeleton route="history" />
    {:else if !groups.length}
      <div class="panel panel-flush">
        {#if events.length === 0 && !active}
          <EmptyState icon="brand" title="Nothing yet" description="Card moves by you or Clauto show up here." />
        {:else}
          <EmptyState icon="search" title="No card moves match." description={active ? 'Try a different project, person or lane.' : undefined}>
            {#snippet action()}
              {#if active}<button type="button" class="btn btn-sm" onclick={clearFilters}>Clear filters</button>{/if}
            {/snippet}
          </EmptyState>
        {/if}
      </div>
    {:else}
      {#each groups as g (g.day)}
        <DayGroup day={g.day} items={g.items} {fresh} />
      {/each}
    {/if}
  </div>
</div>

<style>
  .hist {
    /* day headings stick under the top bar, and under the filter bar where that is sticky */
    --fb-top: var(--topbar-h, 0px);
  }
  .count {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .bar {
    margin-bottom: 4px;
  }
  .content {
    --topbar-h: calc(var(--fb-top) + var(--fb-h));
    transition: opacity var(--dur-2);
  }
  .content.refetch {
    opacity: 0.72;
  }
  .newpill {
    position: fixed;
    top: calc(var(--fb-top) + var(--fb-h) + 14px);
    left: 50%;
    z-index: 20;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 0 14px;
    border-radius: var(--r-full);
    background: var(--ink-1);
    color: var(--ink-inverse);
    font-size: calc(13px * var(--fs, 1));
    font-weight: 600;
    box-shadow: var(--e2);
    translate: -50% 0;
    animation: rise var(--dur-3) var(--ease-out) backwards;
    --rise: 6px;
  }
  @media (min-width: 768px) {
    .bar {
      position: sticky;
      top: var(--fb-top);
      z-index: 6;
      margin-inline: -4px;
      padding: 6px 4px;
      background: var(--glass-nav);
      backdrop-filter: var(--glass-blur);
    }
  }
  @media (max-width: 767.98px) {
    .content {
      --topbar-h: var(--fb-top);
    }
    .newpill {
      top: calc(var(--fb-top) + 12px);
      min-height: 40px;
    }
  }
</style>
