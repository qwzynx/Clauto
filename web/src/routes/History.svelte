<script lang="ts">
  import { untrack } from 'svelte';
  import type { BoardEvent } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app } from '../lib/store.svelte.ts';
  import { persisted, PREF } from '../lib/prefs.svelte.ts';
  import { plural } from '../lib/format.ts';
  import { fade } from 'svelte/transition';
  import { fadeDur, motion } from '../lib/motion.svelte.ts';
  import PageHeader from '../ui/PageHeader.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import RouteSkeleton from '../ui/RouteSkeleton.svelte';
  import Spinner from '../ui/Spinner.svelte';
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

  // The server only takes a `limit` (newest first, at most 2000), no cursor: "Load more" asks for a longer list.
  const PAGE = 100;
  const MAX = 2000;
  let limit = $state(PAGE);
  /** How many moves the last request returned: all of `limit` means there may be older ones. */
  let fetched = $state(0);

  let events = $state<BoardEvent[]>([]);
  let loading = $state(true);
  let loaded = $state(false);
  let more = $state(false); // a "Load more" request is in flight
  let error = $state('');
  let loadMoreError = $state('');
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
      const list = await api.get<BoardEvent[]>(`/history?limit=${limit}${pid ? `&projectId=${pid}` : ''}`);
      if (my !== seq) return;
      events = list.map(withProject);
      fetched = list.length;
      loaded = true;
    } catch (e) {
      if (my !== seq) return;
      error = e instanceof Error ? e.message : 'Request failed';
    } finally {
      if (my === seq) {
        loading = false;
        more = false;
      }
    }
  }

  // Reload when the project filter changes (the server filters by project; actor and lane are instant), from the newest page.
  $effect(() => {
    void filters.projectId;
    untrack(() => {
      limit = PAGE;
      loadMoreError = '';
      void load();
    });
  });

  async function loadMore() {
    const prev = limit;
    limit = Math.min(MAX, limit + PAGE);
    more = true;
    loadMoreError = '';
    const before = fetched;
    await load();
    if (error) {
      limit = prev; // the list on screen is still the old one: keep "Load more" for a retry
      loadMoreError = error;
      error = '';
      announce = `Could not load more moves: ${loadMoreError}`;
    } else announce = `Showing ${plural(fetched, 'move')}${fetched > before ? '' : '. No older moves.'}`;
  }
  const hasMore = $derived(fetched >= limit && limit < MAX);
  const capped = $derived(fetched >= MAX && limit >= MAX);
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
  <PageHeader title="Board history" subtitle="Every card move, by you or by Clauto." actionsOnPhone="inline">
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

  <!-- The skeleton and the list share one grid cell: it fades out as they fade in. -->
  <div class="content" class:refetch={loading && loaded && !more} aria-busy={loading}>
    {#if !showList}
      <div class="cell"><ErrorState title="Couldn't load the board history" description={error} onretry={() => load()} retrying={loading} /></div>
    {:else if loading && !loaded}
      <div class="cell" out:fade={{ duration: fadeDur(140) }}><RouteSkeleton route="history" /></div>
    {:else if !groups.length && !hasMore}
      <div class="cell panel panel-flush" in:fade={{ duration: fadeDur(200) }}>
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
      <div class="cell" in:fade={{ duration: fadeDur(200) }}>
        {#if !groups.length}
          <!-- The filters match nothing among the moves loaded so far, but older ones may. -->
          <div class="panel panel-flush">
            <EmptyState icon="search" title="No card moves match in the newest {plural(fetched, 'move')}." description="Load older moves, or try a different project, person or lane." />
          </div>
        {/if}
        {#each groups as g (g.day)}
          <DayGroup day={g.day} items={g.items} {fresh} />
        {/each}
        <div class="more">
          <p class="more-note tabular">Showing the newest {plural(fetched, 'move')}{capped ? ` · ${MAX} is as far back as the list goes` : ''}</p>
          {#if loadMoreError}<p class="more-err" role="alert">Couldn't load more: {loadMoreError}</p>{/if}
          {#if hasMore}
            <button type="button" class="btn btn-secondary" onclick={loadMore} disabled={more} aria-busy={more || undefined}>
              {#if more}<Spinner size={16} />{/if}Load more
            </button>
          {/if}
        </div>
      </div>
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
    display: grid;
    transition: opacity var(--dur-2);
  }
  .cell {
    grid-area: 1 / 1;
    min-width: 0;
  }
  .more {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    margin-top: 16px;
  }
  .more-note {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .more-err {
    flex: 1 1 100%;
    font-size: calc(13px * var(--fs, 1));
    color: var(--critical-ink);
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
