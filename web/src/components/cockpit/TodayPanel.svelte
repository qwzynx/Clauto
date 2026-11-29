<script lang="ts">
  import { untrack } from 'svelte';
  import { PROVIDER_SHORT, type AppState, type BoardEvent, type RunSummary } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import { api } from '../../lib/api.ts';
  import { app, simple, ui } from '../../lib/store.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { clockTight, dateTime, elapsed, hourTight, modelName, pct, plural, range } from '../../lib/format.ts';
  import { dayAxis, dayItems, promptTitle, startOfDay, type DayItem, type Lane } from './today.ts';

  // The day at a glance: a strip with a lane each for your prompts, autopilot's moves and yours, on the hours of today
  // (it is also the filter), then the same things as a timeline, newest first. A row opens to what it left: the note,
  // the estimate against what it used, each model's share.
  let { s }: { s: AppState } = $props();

  // Today's prompt runs (read again when one starts or finishes) and board moves (the stream adds new ones).
  let runs = $state<RunSummary[]>([]);
  let history = $state<BoardEvent[]>([]);
  let loadFailed = $state(false);
  let retrying = $state(false);
  let loadSeq = 0;
  async function load() {
    const mine = ++loadSeq;
    retrying = true;
    try {
      const [r, e] = await Promise.all([api.get<RunSummary[]>('/runs?limit=100&kind=prompt'), api.get<BoardEvent[]>('/history?limit=80')]);
      if (mine !== loadSeq) return;
      runs = r;
      history = e;
      loadFailed = false;
    } catch {
      if (mine === loadSeq) loadFailed = true;
    } finally {
      if (mine === loadSeq) retrying = false;
    }
  }
  // Read again when a run starts or finishes (the stream adds new board moves by itself).
  $effect(() => {
    void ui.activeRunId;
    void app.runsDone;
    untrack(load);
  });

  // The day only changes at midnight and the axis by the hour: the minute clock is plenty, and the rows stay put between.
  const since = $derived(startOfDay(app.minute));
  const named = (e: BoardEvent) => (e.projectName ? e : { ...e, projectName: s.projects.find((p) => p.id === e.projectId)?.name });
  const items = $derived(
    dayItems(
      runs.map((r) => app.finished[r.id] ?? r),
      [...app.recentEvents, ...history].map(named),
      since,
    ),
  );
  const axis = $derived(dayAxis(items, app.minute));

  // In simple mode the moves Clauto makes are those of the cards you ran yourself.
  const LANES = $derived<{ id: Lane; label: string }[]>([
    { id: 'prompt', label: 'Prompts' },
    { id: 'auto', label: simple() ? 'Card runs' : 'Autopilot' },
    { id: 'user', label: 'You moved' },
  ]);
  let filter = $state<Lane | 'all'>('all');
  const shown = $derived(filter === 'all' ? items : items.filter((i) => i.lane === filter));
  let open = $state<string | null>(null);

  const projectName = (id: number | null) => (id === null ? '' : (s.projects.find((p) => p.id === id)?.name ?? ''));
  const runModel = (r: RunSummary) => (r.model && r.model !== 'default' ? modelName(r.model) : 'default');
  const LANE_TONE: Record<string, string> = { Icebox: 'hollow', Backlog: 'hollow', 'This week': 'week', Doing: 'doing', Blocked: 'blocked', Testing: 'testing', Done: 'done' };

  // One row, worked out once: what it says folded, and what it shows opened.
  function row(i: DayItem) {
    if (i.run) {
      const r = i.run;
      const est = r.estimate?.window ?? null;
      return {
        title: promptTitle(r.prompt),
        running: r.status === 'running',
        status: r.status === 'error' ? 'Failed' : r.status === 'killed' ? 'Stopped' : '',
        from: null as string | null,
        to: null as string | null,
        use: r.actualWindow !== null ? pct(r.actualWindow) : null,
        useTip: r.actualWindow !== null ? `Used ${pct(r.actualWindow)} of the window${est ? ` · estimated ${range(est.lo, est.hi)}` : ''}` : '',
        meta: [PROVIDER_SHORT[r.provider], runModel(r), projectName(r.projectId)].filter(Boolean).join(' · '),
        note: r.error ?? (r.resultText ? r.resultText.trim().slice(0, 280) + (r.resultText.trim().length > 280 ? '…' : '') : null),
        est: est ? (r.status === 'running' ? `Estimated to use ${range(est.lo, est.hi)} of the window.` : `Estimated ${range(est.lo, est.hi)} of the window${r.actualWindow !== null ? `, used ${pct(r.actualWindow)}` : ''}.`) : null,
        split: null as { model: string; pct: number }[] | null,
        effort: r.effort && r.effort !== 'default' ? `${r.effort} effort` : '',
        href: `#/runs/${r.id}`,
        link: r.status === 'running' ? 'Watch the run' : 'Open the run',
      };
    }
    const e = i.event!;
    return {
      title: e.title,
      running: false,
      status: '',
      from: e.fromLane,
      to: e.toLane,
      use: e.usagePct ? pct(e.usagePct) : null,
      useTip: 'Share of the usage limit the task used',
      meta: [e.model ? modelName(e.model) : '', e.projectName ?? ''].filter(Boolean).join(' · '),
      note: e.note,
      est: null,
      split: e.split,
      effort: e.effort ? `${e.effort} effort` : '',
      href: `#/projects/${e.projectId}`,
      link: 'Open the board',
    };
  }

  // A row that arrives while the list is scrolled down says so at the top instead of moving what is being read.
  let list = $state<HTMLElement>();
  let unseen = $state(0);
  let known = new Set<string>();
  let primed = false;
  $effect(() => {
    const keys = items.map((i) => i.key);
    untrack(() => {
      const fresh = keys.filter((k) => !known.has(k));
      for (const k of keys) known.add(k);
      if (!primed) {
        primed = keys.length > 0;
        return;
      }
      if (fresh.length && list && list.scrollTop > 40) unseen += fresh.length;
    });
  });
  function toTop() {
    list?.scrollTo({ top: 0 });
    unseen = 0;
  }
</script>

<section class="td panel panel-flush" aria-labelledby="td-h">
  <header class="head">
    <h2 id="td-h" class="eyebrow">Today</h2>
    <a href="#/history?view=runs" class="count" use:tooltip={'Prompts and tasks run today'}>{plural(s.stats.runsToday, 'run')} today</a>
    <span class="sp"></span>
    <a href="#/history" class="link small">History</a>
  </header>

  <div class="strip">
    <button type="button" class="all" aria-pressed={filter === 'all'} onclick={() => (filter = 'all')}>All {items.length}</button>
    <div class="hours" aria-hidden="true">
      {#each axis.hours as h, k (h.ts)}<span style="left: {h.at}%" class:first={k === 0} class:last={k === axis.hours.length - 1}>{hourTight(h.ts)}</span>{/each}
    </div>
    {#each LANES as l (l.id)}
      {@const mine = items.filter((i) => i.lane === l.id)}
      <button type="button" class="lane {l.id}" aria-pressed={filter === l.id} onclick={() => (filter = filter === l.id ? 'all' : l.id)} use:tooltip={filter === l.id ? 'Show everything' : `Show only ${l.label.toLowerCase()}`}>
        <span class="ldot" aria-hidden="true"></span><span class="ll">{l.label}</span><span class="ln tabular">{mine.length}</span>
      </button>
      <div class="track {l.id}" class:dim={filter !== 'all' && filter !== l.id} role="img" aria-label="{plural(mine.length, l.label === 'You moved' ? 'card you moved' : l.id === 'auto' ? (simple() ? 'card-run move' : 'autopilot move') : 'prompt')} today{mine.length ? `, at ${mine.map((i) => clockTight(i.ts)).join(', ')}` : ''}">
        {#each mine as i (i.key)}<span class="tk" class:run={i.run?.status === 'running'} style="left: {axis.at(i.ts)}%"></span>{/each}
        <span class="now" style="left: {axis.at(app.minute)}%"></span>
      </div>
    {/each}
  </div>

  <div class="body">
    {#if shown.length}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <ul class="list" bind:this={list} aria-label="Today's prompts and board moves" tabindex="0" onscroll={() => { if ((list?.scrollTop ?? 0) < 8) unseen = 0; }}>
        {#each shown as i, k (i.key)}
          {@const r = row(i)}
          {@const isOpen = open === i.key}
          <li class="it {i.lane}" class:first={k === 0} class:last={k === shown.length - 1} class:open={isOpen}>
            <button type="button" class="rowbtn" aria-expanded={isOpen} aria-controls="td-x-{i.key}" onclick={() => (open = isOpen ? null : i.key)}>
              <time class="at tabular" datetime={new Date(i.ts).toISOString()} title={dateTime(i.ts)}>{clockTight(i.ts)}</time>
              <span class="rail" aria-hidden="true"><span class="dot" class:live={r.running}></span></span>
              <span class="main">
                <span class="t1">
                  <span class="title">{r.title}</span>
                  {#if r.running}<span class="runfor tabular">running · {elapsed(i.ts, app.now)}</span>{/if}
                </span>
                <span class="t2">
                  <span class="sr-only">{i.lane === 'prompt' ? 'Prompt' : i.lane === 'auto' ? (simple() ? 'Moved by a card run' : 'Autopilot moved') : 'You moved'}.</span>
                  {#if r.status}<span class="bad"><Icon name="block" size={12} />{r.status}</span>{/if}
                  {#if r.to}
                    <span class="lanes">
                      {#if r.from}<span class="lz"><span class="sq {LANE_TONE[r.from] ?? 'hollow'}" aria-hidden="true"></span>{r.from}</span><span class="arr" aria-hidden="true">→</span><span class="sr-only">to</span>{/if}
                      <span class="lz to"><span class="sq {LANE_TONE[r.to] ?? 'hollow'}" aria-hidden="true"></span>{r.to}</span>
                    </span>
                  {/if}
                  {#if r.use}<span class="use tabular" use:tooltip={r.useTip}>{r.use}</span>{/if}
                  <span class="meta">{r.meta}</span>
                </span>
              </span>
            </button>
            {#if isOpen}
              <div class="more" id="td-x-{i.key}">
                {#if r.note}<p class="note">{r.note}</p>{/if}
                {#if r.est}<p>{r.est}</p>{/if}
                {#if r.split?.length}
                  <div class="split" role="img" aria-label="Each model's share of what it spent: {r.split.map((x) => `${modelName(x.model)} ${pct(x.pct, 0)}`).join(', ')}">
                    {#each r.split as x, j (x.model)}<span class="seg" class:alt={j > 0} style="flex: {x.pct} 1 0"></span>{/each}
                  </div>
                  <div class="splitk">
                    {#each r.split as x, j (x.model)}<span><span class="sw" class:alt={j > 0} aria-hidden="true"></span>{modelName(x.model)} {pct(x.pct, 0)}</span>{/each}
                    {#if r.effort}<span class="eff">{r.effort}</span>{/if}
                  </div>
                {:else if r.effort}
                  <p class="eff">{r.effort}</p>
                {/if}
                <a class="link link-nav" href={r.href}>{r.link}</a>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      {#if unseen > 0}<button type="button" class="newpill" onclick={toTop}><Icon name="arrow-up" size={14} />{unseen} new</button>{/if}
    {:else if loadFailed}
      <div class="fail" role="alert">
        <span>Couldn't load today's activity.</span>
        <button type="button" class="btn btn-secondary btn-sm" disabled={retrying} aria-busy={retrying || undefined} onclick={load}>Retry</button>
      </div>
    {:else}
      <EmptyState compact icon="clock" title={filter === 'all' ? 'Nothing yet today' : `No ${LANES.find((l) => l.id === filter)?.label.toLowerCase()} today`} />
    {/if}
  </div>
</section>

<style>
  .fail {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 10px 14px;
    padding: 24px 20px;
    color: var(--ink-2);
    font-size: calc(13.5px * var(--fs, 1));
  }
  .td {
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 54px;
    padding: 0 16px 0 20px;
    box-sizing: border-box;
  }
  .eyebrow {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .count {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .count:hover {
    color: var(--ink-1);
  }
  .sp {
    flex: 1;
  }
  .small {
    font-size: calc(12.5px * var(--fs, 1));
  }

  /* ---- the day strip ---- */
  .strip {
    display: grid;
    grid-template-columns: minmax(84px, max-content) minmax(0, 1fr);
    align-items: center;
    row-gap: 5px;
    column-gap: 8px;
    padding: 0 16px 12px;
  }
  .all {
    justify-self: start;
    min-height: 22px;
    padding: 0 8px;
    border-radius: 6px;
    color: var(--ink-3);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 600;
  }
  .all[aria-pressed='true'] {
    background: var(--surface-3);
    color: var(--ink-1);
  }
  .hours {
    position: relative;
    height: 14px;
    font-size: calc(10.5px * var(--fs, 1));
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .hours span {
    position: absolute;
    transform: translateX(-50%);
    white-space: nowrap;
  }
  .hours .first {
    transform: none;
  }
  .hours .last {
    transform: translateX(-100%);
  }
  .lane {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 24px;
    padding: 0 6px;
    border-radius: 6px;
    color: var(--ink-1);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 550;
    text-align: left;
  }
  .lane:hover {
    background: var(--hover);
  }
  .lane[aria-pressed='true'] {
    background: var(--surface-3);
    font-weight: 650;
  }
  .ll {
    flex: 1;
    white-space: nowrap;
  }
  .ln {
    color: var(--ink-3);
    font-weight: 500;
  }
  /* Each lane's mark: prompts and autopilot filled in their own hue, your moves hollow, so color is never alone. */
  .ldot {
    flex: none;
    width: 8px;
    height: 8px;
    box-sizing: border-box;
    border-radius: 50%;
    border: 2px solid var(--lc);
    background: var(--lc);
  }
  .prompt {
    --lc: var(--lane-prompt);
  }
  .auto {
    --lc: var(--lane-auto);
  }
  .user {
    --lc: var(--ink-3);
  }
  .lane.user .ldot,
  .track.user .tk {
    background: transparent;
  }
  .track {
    position: relative;
    height: 18px;
    border-radius: 5px;
    background: var(--surface-2);
    transition: opacity var(--dur-2);
  }
  .track.dim {
    opacity: 0.35;
  }
  .tk {
    position: absolute;
    top: 3px;
    width: 3px;
    height: 12px;
    margin-left: -1.5px;
    box-sizing: border-box;
    border-radius: 2px;
    border: 1.5px solid var(--lc);
    background: var(--lc);
  }
  .tk.run {
    width: 6px;
    margin-left: -3px;
  }
  .now {
    position: absolute;
    top: -3px;
    bottom: -3px;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--ink-3);
  }

  /* ---- the timeline ---- */
  .body {
    position: relative;
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    min-height: 160px;
    border-top: 1px solid var(--line-subtle);
  }
  .list {
    flex: 1 1 0;
    min-height: 0;
    margin: 0;
    padding: 4px 10px 10px;
    list-style: none;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .list:focus-visible {
    outline-offset: -2px;
  }
  .rowbtn {
    position: relative;
    display: grid;
    grid-template-columns: 40px 16px minmax(0, 1fr);
    column-gap: 8px;
    width: 100%;
    box-sizing: border-box;
    padding: 0 8px 0 2px;
    border-radius: var(--r-md);
    text-align: left;
  }
  .rowbtn:hover,
  .open .rowbtn {
    background: var(--hover);
  }
  .at {
    padding-top: 11px;
    font-family: var(--font-mono);
    font-size: calc(11px * var(--fs, 1));
    color: var(--ink-3);
    text-align: right;
  }
  .rail {
    position: relative;
    align-self: stretch;
  }
  /* One rail down the whole list, through an opened row's details too: from the first dot to the last. */
  .it {
    position: relative;
  }
  .it::before {
    content: '';
    position: absolute;
    left: 57px;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--line);
  }
  .it.first::before {
    top: 18px;
  }
  .it.last::before {
    bottom: auto;
    height: 18px;
  }
  .it.first.last::before {
    display: none;
  }
  .dot {
    position: absolute;
    left: 3px;
    top: 13px;
    width: 10px;
    height: 10px;
    box-sizing: border-box;
    border-radius: 50%;
    border: 2px solid var(--lc);
    background: var(--lc);
    box-shadow: 0 0 0 3px var(--surface-1);
  }
  .user .dot {
    background: var(--surface-1);
  }
  .dot.live {
    box-shadow: 0 0 0 3px var(--usage-wash);
  }
  .main {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 9px 0 10px;
  }
  .t1 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .runfor {
    flex: none;
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 650;
    color: var(--good-ink);
  }
  .t2 {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    font-size: calc(11.5px * var(--fs, 1));
    color: var(--ink-3);
  }
  .bad {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--critical-ink);
    font-weight: 600;
  }
  .lanes {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .lz {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .lz.to {
    color: var(--ink-1);
    font-weight: 550;
  }
  .arr {
    color: var(--ink-4);
  }
  .sq {
    flex: none;
    width: 6px;
    height: 6px;
    box-sizing: border-box;
    border-radius: 2px;
    border: 1.5px solid var(--sq);
    background: var(--sq);
  }
  .sq.hollow {
    --sq: var(--ink-4);
    background: transparent;
  }
  .sq.week {
    --sq: var(--ink-2);
  }
  .sq.doing {
    --sq: var(--usage);
  }
  .sq.blocked {
    --sq: var(--critical);
  }
  .sq.testing {
    --sq: var(--warning);
  }
  .sq.done {
    --sq: var(--good);
  }
  .use {
    flex: none;
    padding: 0 6px;
    border-radius: 5px;
    background: var(--surface-3);
    color: var(--ink-2);
    font-weight: 600;
  }
  .meta {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .more {
    display: flex;
    flex-direction: column;
    gap: 7px;
    margin: 0 8px 8px 66px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
    font-size: calc(12px * var(--fs, 1));
    line-height: 1.5;
    color: var(--ink-2);
  }
  .note {
    overflow-wrap: anywhere;
    white-space: pre-line;
  }
  .split {
    display: flex;
    gap: 2px;
    height: 6px;
    border-radius: 3px;
    overflow: hidden;
  }
  .seg {
    background: var(--usage);
  }
  .seg.alt,
  .sw.alt {
    background: color-mix(in srgb, var(--usage) 42%, var(--surface-1));
  }
  .splitk {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    font-size: calc(11.5px * var(--fs, 1));
  }
  .splitk > span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .sw {
    width: 7px;
    height: 7px;
    border-radius: 2px;
    background: var(--usage);
  }
  .eff {
    color: var(--ink-3);
  }
  .more .link {
    align-self: flex-start;
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
  }
  .newpill {
    position: absolute;
    left: 50%;
    top: 8px;
    z-index: 2;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: var(--ctl-sm);
    padding: 0 14px;
    border-radius: 999px;
    background: var(--ink-1);
    color: var(--ink-inverse);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
    box-shadow: var(--e2);
    transform: translateX(-50%);
    animation: fade-in var(--dur-3) var(--ease-out);
  }
  @media (max-width: 767.98px) {
    .body {
      flex: none;
      min-height: 0;
    }
    .list {
      flex: none;
      max-height: 520px;
    }
  }
</style>
