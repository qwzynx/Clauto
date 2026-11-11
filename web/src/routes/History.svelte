<script lang="ts">
  import { untrack } from 'svelte';
  import type { BoardEvent, RunSummary } from '../../../shared/types.ts';
  import { PROVIDER_SHORT } from '../../../shared/types.ts';
  import Icon from '../components/Icon.svelte';
  import LaneChip from '../components/LaneChip.svelte';
  import Segmented from '../components/Segmented.svelte';
  import RunStatus from '../components/runs/RunStatus.svelte';
  import RunPeek from '../components/runs/RunPeek.svelte';
  import { fitOf, firstLine } from '../components/runs/fit.ts';
  import Select from '../ui/Select.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { route, go } from '../lib/router.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { PREF, persistedFrom } from '../lib/prefs.svelte.ts';
  import { ago, clockTime, dateTime, modelName, pct } from '../lib/format.ts';
  import { monogram } from '../lib/monogram.ts';
  import { projectIcon } from '../lib/projectIcon.ts';

  // Activity: every run and every card move in one timeline, newest first, a day at a time. On a wide window the
  // picked item opens beside it; on a phone a run opens its own page.
  type Show = 'all' | 'runs' | 'moves';
  type Item = { key: string; ts: number; run: RunSummary; ev?: undefined } | { key: string; ts: number; ev: BoardEvent; run?: undefined };

  const show = $derived<Show>(route.query.view === 'runs' ? 'runs' : route.query.view === 'moves' ? 'moves' : 'all');
  type Filters = { projectId: number | null; who: 'all' | 'user' | 'ai' };
  // The filters used to live under their own key outside PREF (so "clear saved view preferences" missed them).
  const filters = persistedFrom<Filters>(PREF.historyFilters, 'clauto.activity.filters', { projectId: null, who: 'all' });
  const projects = $derived(app.state?.projects ?? []);
  const projectId = $derived(filters.value.projectId !== null && projects.some((p) => p.id === filters.value.projectId) ? filters.value.projectId : null);
  let search = $state('');

  const PAGE = 100;
  let events = $state<BoardEvent[]>([]);
  let runs = $state<RunSummary[]>([]);
  // A page that came back full means there may be older ones behind it.
  let moreEvents = $state(false);
  let moreRuns = $state(false);
  let loaded = $state(false);
  let loading = $state(false);
  let error = $state('');
  let seq = 0;
  const eventsUrl = (before?: number) => `/history?limit=${PAGE}${projectId ? `&projectId=${projectId}` : ''}${before ? `&before=${before}` : ''}`;
  const runsUrl = (before?: number) => `/runs?limit=${PAGE}${before ? `&before=${before}` : ''}`;
  const byId = <T extends { id: number }>(...lists: T[][]) => {
    const seen = new Set<number>();
    return lists.flat().filter((x) => !seen.has(x.id) && (seen.add(x.id), true));
  };

  /** The newest page. `keep` keeps what older pages were already loaded (a new run arrived); otherwise start over. */
  async function load(keep = false) {
    const mine = ++seq;
    loading = true;
    error = '';
    try {
      const [ev, rs] = await Promise.all([api.get<BoardEvent[]>(eventsUrl()), api.get<RunSummary[]>(runsUrl())]);
      if (mine !== seq) return;
      if (keep) {
        events = byId(ev, events);
        runs = byId(rs, runs);
      } else {
        events = ev;
        runs = rs;
        moreEvents = ev.length >= PAGE;
        moreRuns = rs.length >= PAGE;
      }
      loaded = true;
    } catch (e) {
      if (mine === seq) error = e instanceof Error ? e.message : 'Request failed';
    } finally {
      if (mine === seq) loading = false;
    }
  }
  /** One page older than what is shown, appended. */
  async function older() {
    if (loading) return;
    const mine = ++seq;
    loading = true;
    try {
      const oldestEvent = events.reduce<number>((m, e) => Math.min(m, e.id), Infinity);
      const oldestRun = runs.reduce<number>((m, r) => Math.min(m, r.id), Infinity);
      const [ev, rs] = await Promise.all([
        moreEvents && Number.isFinite(oldestEvent) ? api.get<BoardEvent[]>(eventsUrl(oldestEvent)) : Promise.resolve([] as BoardEvent[]),
        moreRuns && Number.isFinite(oldestRun) ? api.get<RunSummary[]>(runsUrl(oldestRun)) : Promise.resolve([] as RunSummary[]),
      ]);
      if (mine !== seq) return;
      events = byId(events, ev);
      runs = byId(runs, rs);
      moreEvents = moreEvents && ev.length >= PAGE;
      moreRuns = moreRuns && rs.length >= PAGE;
    } catch (e) {
      if (mine === seq) toast('error', "Couldn't load older activity", e instanceof Error ? e.message : '');
    } finally {
      if (mine === seq) loading = false;
    }
  }
  $effect(() => {
    void projectId;
    untrack(() => load());
  });
  // A run this list hasn't seen (one just started) brings a reload of the newest page; finished runs update in place from app.finished.
  const asked = new Set<number>();
  $effect(() => {
    const ids = [...Object.keys(app.logs), ...Object.keys(app.finished)].map(Number);
    if (!loaded) return;
    untrack(() => {
      const known = new Set(runs.map((r) => r.id));
      const fresh = ids.filter((id) => !known.has(id) && !asked.has(id));
      if (!fresh.length) return;
      fresh.forEach((id) => asked.add(id));
      void load(true);
    });
  });

  const nameOf = (id: number | null) => (id === null ? null : (projects.find((p) => p.id === id)?.name ?? null));
  const items = $derived.by(() => {
    const q = search.trim().toLowerCase();
    const seen = new Set<number>();
    const evs = [...app.recentEvents, ...events].filter((e) => !seen.has(e.id) && (seen.add(e.id), true));
    const out: Item[] = [];
    if (show !== 'runs')
      for (const e of evs) {
        if (projectId !== null && e.projectId !== projectId) continue;
        if (filters.value.who !== 'all' && e.actor !== filters.value.who) continue;
        if (q && !e.title.toLowerCase().includes(q)) continue;
        out.push({ key: `e${e.id}`, ts: e.ts, ev: e });
      }
    if (show !== 'moves' && filters.value.who !== 'user')
      for (const r0 of runs) {
        const r = app.finished[r0.id] ?? r0;
        if (projectId !== null && r.projectId !== projectId) continue;
        if (q && !r.prompt.toLowerCase().includes(q)) continue;
        out.push({ key: `r${r.id}`, ts: r.startedAt, run: r });
      }
    return out.sort((a, b) => b.ts - a.ts);
  });

  const dayLabel = (t: number) => {
    const d = new Date(t), now = new Date(app.minute);
    const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 864e5);
    return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  };
  const days = $derived.by(() => {
    const out: { label: string; items: Item[]; runs: number; moves: number; used: number }[] = [];
    for (const it of items) {
      const label = dayLabel(it.ts);
      let g = out.at(-1);
      if (!g || g.label !== label) out.push((g = { label, items: [], runs: 0, moves: 0, used: 0 }));
      g.items.push(it);
      if (it.run) {
        g.runs++;
        g.used += it.run.actualWindow ?? 0;
      } else g.moves++;
    }
    return out;
  });
  const sum = (g: (typeof days)[number]) =>
    [g.runs ? `${g.runs} ${g.runs === 1 ? 'run' : 'runs'}` : '', g.moves ? `${g.moves} ${g.moves === 1 ? 'card move' : 'card moves'}` : ''].filter(Boolean).join(' · ');

  const split = $derived(media.lg);
  let picked = $state<string | null>(null);
  const sel = $derived(split ? (items.find((i) => i.key === picked) ?? items[0] ?? null) : null);
  const hasMore = $derived(moreEvents || moreRuns);

  function setShow(v: Show) {
    go(v === 'all' ? '/history' : `/history?view=${v}`);
  }
  function pick(it: Item) {
    if (split) picked = it.key;
    else if (it.run) go(`/runs/${it.run.id}`);
  }
  const fitText = (r: RunSummary) => {
    const f = fitOf(r);
    return f ? (f.ok ? '✓ in estimate' : f.glyph === '↑' ? '↑ over estimate' : '↓ under estimate') : '';
  };
</script>

<header class="ahead">
  <div class="at">
    <h1 id="page-title" tabindex="-1">Activity</h1>
    <p>Every run and every card move, newest first.</p>
  </div>
  <label class="search">
    <Icon name="search" size={15} />
    <span class="sr-only">Search activity</span>
    <input type="search" placeholder="Search cards and prompts" bind:value={search} />
  </label>
</header>

<div class="filters">
  <Segmented label="Show" options={[['all', 'Everything'], ['runs', 'Runs'], ['moves', 'Card moves']] as const} value={show} onchange={setShow} />
  <Select label="Project" size="md" inline value={projectId === null ? '' : String(projectId)} options={[{ value: '', label: 'All projects' }, ...projects.map((p) => ({ value: String(p.id), label: p.name }))]} onchange={(v) => (filters.value = { ...filters.value, projectId: v ? Number(v) : null })} />
  <Select label="By" size="md" inline value={filters.value.who} options={[{ value: 'all', label: 'Anyone' }, { value: 'user', label: 'You' }, { value: 'ai', label: 'Clauto' }]} onchange={(v) => (filters.value = { ...filters.value, who: v as 'all' | 'user' | 'ai' })} />
  {#if loading && loaded}<Spinner size={16} label="Updating" />{/if}
</div>

<div class="cols" class:split>
  <section class="feed panel panel-flush" aria-label="Timeline">
    {#if error && !loaded}
      <ErrorState title="Couldn't load activity" description={error} onretry={() => load()} retrying={loading} />
    {:else if !loaded}
      <div class="sk">{#each Array(8) as _, k (k)}<Skeleton h={52} r={10} />{/each}</div>
    {:else if !items.length}
      <EmptyState icon="history" title={search || projectId !== null || filters.value.who !== 'all' || show !== 'all' ? 'Nothing matches' : 'No activity yet'} description={search ? 'Try other words, or clear the filters.' : 'Runs and card moves show up here as they happen.'} />
    {:else}
      {#each days as g (g.label)}
        <div class="day"><span>{g.label}</span><span class="dsum tabular">{sum(g)}</span></div>
        <ol class="items">
          {#each g.items as it (it.key)}
            {@const on = sel?.key === it.key}
            <li>
              {#if it.run}
                {@const r = it.run}
                {@const pn = nameOf(r.projectId)}
                {@const fit = fitText(r)}
                <button type="button" class="it" class:on aria-current={on || undefined} onclick={() => pick(it)}>
                  <span class="ic run"><RunStatus status={r.status} size={14} /></span>
                  <span class="mid">
                    <span class="t">{firstLine(r.prompt)}</span>
                    <span class="m"><span class="chip-k">{r.kind}</span>{#if pn}{@const mk = monogram(pn)}<span class="pj"><span class="mono" style="--c: {mk.color}" aria-hidden="true" use:projectIcon={r.projectId}>{mk.letters}</span>{pn}</span>{/if}<span>{PROVIDER_SHORT[r.provider]} · {r.model}</span><span class="tabular" title={dateTime(r.startedAt)}>{clockTime(r.startedAt)}</span></span>
                  </span>
                  <span class="end">
                    <span class="v tabular">{r.status === 'running' ? 'running' : pct(r.actualWindow, 2)}</span>
                    {#if fit}<span class="f" class:ok={fit.startsWith('✓')}>{fit}</span>{/if}
                  </span>
                </button>
              {:else if it.ev}
                {@const e = it.ev}
                {@const pn = e.projectName ?? nameOf(e.projectId)}
                <button type="button" class="it" class:on aria-current={on || undefined} disabled={!split} onclick={() => pick(it)}>
                  <span class="ic" class:ai={e.actor === 'ai'}><Icon name={e.actor === 'ai' ? 'sparkle' : 'user'} size={14} /></span>
                  <span class="mid">
                    <span class="t">{e.title}</span>
                    <span class="m"><span class="lanes"><LaneChip lane={e.fromLane} /><Icon name="arrow" size={11} /><LaneChip lane={e.toLane} /></span>{#if pn}{@const mk = monogram(pn)}<span class="pj"><span class="mono" style="--c: {mk.color}" aria-hidden="true" use:projectIcon={e.projectId}>{mk.letters}</span>{pn}</span>{/if}<span class="tabular" title={dateTime(e.ts)}>{clockTime(e.ts)}</span></span>
                  </span>
                  <span class="end">
                    {#if e.usagePct !== null}<span class="v tabular">{pct(e.usagePct, 2)}</span>{/if}
                    <span class="f">{e.actor === 'ai' ? 'by Clauto' : 'by you'}</span>
                  </span>
                </button>
              {/if}
            </li>
          {/each}
        </ol>
      {/each}
      {#if hasMore}
        <div class="more"><button type="button" class="btn btn-secondary btn-sm" disabled={loading} aria-busy={loading || undefined} onclick={older}>{#if loading}<Spinner size={14} />{/if}Load older</button></div>
      {/if}
    {/if}
  </section>

  {#if split && sel}
    <div class="peek">
      {#key sel.key}
        <div class="peek-in">
          {#if sel.run}
            <RunPeek run={sel.run} />
          {:else if sel.ev}
            {@const e = sel.ev}
            {@const pn = e.projectName ?? nameOf(e.projectId)}
            <section class="panel mv" aria-labelledby="mv-h">
              <div class="k">{e.actor === 'ai' ? 'Moved by Clauto' : 'Moved by you'}{pn ? ` · ${pn}` : ''} · {dateTime(e.ts)}</div>
              <h2 id="mv-h">{e.title}</h2>
              <div class="mv-l"><LaneChip lane={e.fromLane} /><Icon name="arrow" size={13} /><LaneChip lane={e.toLane} /></div>
              <dl class="mv-f">
                {#if e.usagePct !== null}<div><dt>Used</dt><dd class="tabular">{pct(e.usagePct, 2)} of the window</dd></div>{/if}
                {#if e.split?.length}<div><dt>Models</dt><dd>{e.split.map((x) => `${modelName(x.model)} ${pct(x.pct, 0)}`).join(', ')}</dd></div>
                {:else if e.model}<div><dt>Model</dt><dd>{modelName(e.model)}{e.effort ? ` · ${e.effort}` : ''}</dd></div>{/if}
                <div><dt>When</dt><dd>{ago(e.ts, app.minute)}</dd></div>
              </dl>
              {#if e.note}<p class="mv-n">{e.note}</p>{/if}
              {#if e.projectId}<a class="btn btn-secondary btn-sm" href="#/projects/{e.projectId}">Open the board</a>{/if}
            </section>
          {/if}
        </div>
      {/key}
    </div>
  {/if}
</div>

<style>
  .ahead {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 14px 24px;
    margin-bottom: 16px;
  }
  h1 {
    font-size: calc(26px * var(--fs));
    line-height: calc(32px * var(--fs));
    font-weight: 650;
    letter-spacing: -0.025em;
    outline: none;
  }
  .at p {
    margin-top: 4px;
    font-size: calc(14px * var(--fs));
    color: var(--ink-2);
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    width: min(340px, 100%);
    min-height: var(--ctl-md);
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface-1);
    color: var(--ink-3);
    transition: border-color var(--dur-2);
  }
  .search:focus-within {
    border-color: var(--focus);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--ink-1);
    font-size: calc(14px * var(--fs));
    outline: none;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 16px;
  }
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
    align-items: start;
  }
  .cols.split {
    grid-template-columns: minmax(0, 1fr) minmax(340px, 400px);
  }
  .feed {
    overflow: hidden;
  }
  .sk {
    display: grid;
    gap: 8px;
    padding: 14px;
  }
  .day {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 18px;
    background: var(--surface-2);
    border-bottom: 1px solid var(--line-subtle);
    font-size: calc(11px * var(--fs));
    font-weight: 650;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .dsum {
    letter-spacing: 0;
    text-transform: none;
    font-weight: 500;
  }
  .items {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* Off-screen rows are not laid out or painted until they scroll near; 61px is a typical row, so the scrollbar stays steady. */
  .items li {
    content-visibility: auto;
    contain-intrinsic-size: auto 61px;
  }
  .it {
    display: grid;
    grid-template-columns: 30px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    padding: 10px 18px;
    border-bottom: 1px solid var(--line-subtle);
    color: var(--ink-1);
    text-align: left;
    transition: background-color var(--dur-2);
  }
  .it:disabled {
    cursor: default;
    opacity: 1;
  }
  .it:not(:disabled):hover {
    background: var(--hover);
  }
  .it.on,
  .it.on:hover {
    background: var(--usage-wash);
  }
  .ic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--surface-3);
    color: var(--ink-2);
  }
  .ic.ai {
    background: var(--good-wash);
    color: var(--good-ink);
  }
  .ic.run {
    background: var(--usage-wash);
  }
  .mid {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .m {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px 10px;
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .chip-k {
    padding: 0 8px;
    border-radius: var(--r-full);
    background: var(--surface-3);
    color: var(--ink-2);
    text-transform: capitalize;
  }
  .lanes {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .pj {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .mono {
    display: inline-grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 7.5px;
    font-weight: 700;
  }
  .end {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
  }
  .v {
    font-family: var(--font-mono);
    font-size: calc(13px * var(--fs));
  }
  .f {
    font-size: calc(11.5px * var(--fs));
    color: var(--ink-3);
    white-space: nowrap;
  }
  .f.ok {
    color: var(--good-ink);
  }
  .more {
    display: flex;
    justify-content: center;
    padding: 14px;
  }
  .peek {
    position: sticky;
    top: 20px;
    min-width: 0;
  }
  .peek-in {
    animation: fade-in var(--dur-2) var(--ease-out);
  }
  .mv {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 12px;
  }
  .mv .k {
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .mv h2 {
    font-size: calc(17px * var(--fs));
    line-height: calc(24px * var(--fs));
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .mv-l {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--ink-3);
  }
  .mv-f {
    display: grid;
    gap: 8px;
    width: 100%;
    margin: 0;
    font-size: calc(13px * var(--fs));
  }
  .mv-f > div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding-top: 8px;
    border-top: 1px solid var(--line-subtle);
  }
  .mv-f dt {
    color: var(--ink-3);
  }
  .mv-f dd {
    margin: 0;
    text-align: right;
    overflow-wrap: anywhere;
  }
  .mv-n {
    width: 100%;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    font-size: calc(13px * var(--fs));
    color: var(--ink-2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  @media (max-width: 767.98px) {
    h1 {
      font-size: calc(22px * var(--fs));
    }
    .search {
      width: 100%;
    }
    .it {
      padding: 10px 14px;
    }
  }
</style>
