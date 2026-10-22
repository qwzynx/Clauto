<script lang="ts">
  import { untrack } from 'svelte';
  import type { BoardView, RunSummary } from '../../../shared/types.ts';
  import { PROVIDER_SHORT } from '../../../shared/types.ts';
  import Icon from '../components/Icon.svelte';
  import Toggle from '../components/Toggle.svelte';
  import TryButton from '../components/TryButton.svelte';
  import RunMenu from '../components/projects/RunMenu.svelte';
  import TerminalButton from '../components/projects/TerminalButton.svelte';
  import ProjectReport from '../components/projects/ProjectReport.svelte';
  import BoardEditor from '../components/projects/BoardEditor.svelte';
  import RunRow from '../components/runs/RunRow.svelte';
  import { fitOf } from '../components/runs/fit.ts';
  import Tabs from '../ui/Tabs.svelte';
  import Panel from '../ui/Panel.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import ProjectEdit from './ProjectEdit.svelte';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { route, go } from '../lib/router.svelte.ts';
  import { setProjectEnabled } from '../lib/actions.ts';
  import { monogram } from '../lib/monogram.ts';
  import { shell } from '../lib/commands.svelte.ts';

  // A project's own page: who it is and its actions, a strip of numbers, then its board, its runs, what it shipped,
  // and its settings, one tab each (the tab is in the address, so a link can open one).
  let { id }: { id: number } = $props();
  const s = $derived(app.state!);
  const p = $derived(s.projects.find((x) => x.id === id) ?? null);
  const mark = $derived(p ? monogram(p.name) : null);
  const summary = $derived(s.boards.find((b) => b.projectId === id));
  const TABS = [
    { id: 'board', label: 'Board' },
    { id: 'runs', label: 'Runs' },
    { id: 'report', label: 'Report' },
    { id: 'settings', label: 'Settings' },
  ];
  const tab = $derived(TABS.some((t) => t.id === route.query.tab) ? route.query.tab : 'board');
  const working = $derived(s.autopilot.current?.projectId === id && (s.autopilot.mode === 'working' || s.autopilot.mode === 'pausing') ? s.autopilot.current : null);

  let board = $state<BoardView | null>(null);
  let boardError = $state('');
  let boardLoading = $state(false);
  function loadBoard() {
    boardLoading = true;
    api.get<BoardView>(`/projects/${id}/board`)
      .then((v) => { board = v; boardError = ''; })
      .catch((e) => { boardError = (e as Error).message || 'The board could not be read'; })
      .finally(() => (boardLoading = false));
  }
  let runs = $state<RunSummary[] | null>(null);
  function loadRuns() {
    api.get<RunSummary[]>('/runs?limit=300').then((list) => (runs = list.filter((r) => r.projectId === id))).catch(() => (runs = []));
  }
  $effect(() => {
    void id;
    untrack(() => {
      board = null;
      runs = null;
      loadBoard();
      loadRuns();
    });
  });
  $effect(() => {
    const e = app.lastBoardEvent;
    if (e && e.projectId === untrack(() => id)) untrack(loadBoard);
  });
  // Another board chosen, created or deleted (in the Settings tab): show that one.
  let shownPath: string | undefined;
  $effect(() => {
    const path = p?.kanbanPath;
    if (shownPath !== undefined && path !== shownPath)
      untrack(() => {
        board = null;
        boardError = '';
        if (path) loadBoard();
      });
    shownPath = path;
  });

  // A project left without a board (its file deleted) starts a new one in Clauto's folder.
  let creating = $state<'kanban' | 'list' | null>(null);
  async function createBoard(format: 'kanban' | 'list') {
    creating = format;
    try {
      const made = await api.post<{ kanbanPath: string }>(`/projects/${id}/board/create`, { format });
      toast('info', 'Board created', made.kanbanPath);
    } catch (e) {
      toast('error', 'Could not create the board', (e as Error).message);
    } finally {
      creating = null;
    }
  }

  const lane = (name: string) => board?.lanes.find((l) => l.name.toLowerCase() === name.toLowerCase());
  const week = $derived(Date.now() - 7 * 864e5);
  const stats = $derived.by(() => {
    const recent = (runs ?? []).filter((r) => r.startedAt >= week);
    const judged = recent.map(fitOf).filter((f) => f !== null);
    return [
      { label: 'This week', value: String(summary?.counts?.['This week'] ?? 0), unit: 'cards' },
      { label: 'Done', value: String(lane('Done')?.cards.length ?? summary?.counts?.Done ?? 0), unit: 'cards' },
      { label: 'Ready to push', value: String(summary?.ready ?? 0), unit: summary?.ready === 1 ? 'branch' : 'branches' },
      { label: 'Runs, last 7 days', value: runs === null ? '–' : String(recent.length), unit: judged.length ? `${judged.filter((f) => f.ok).length} of ${judged.length} on estimate` : '' },
    ];
  });
  const TONE: Record<string, string> = { 'this week': 'week', doing: 'usage', blocked: 'critical', testing: 'warning', done: 'good' };

  let editing = $state(false);
  let sync = $state(0);
  async function toggle(on: boolean) {
    if (!p) return;
    const ok = await setProjectEnabled(p, on);
    if (!ok) sync++;
    else toast('info', `${p.name} ${on ? 'enabled' : 'paused'}`, '');
  }
  const providerLabel = $derived(!p ? '' : p.provider === 'auto' ? 'Auto provider' : p.provider === 'both' ? 'Claude + Codex' : PROVIDER_SHORT[p.provider]);
</script>

{#if !p}
  <Panel><EmptyState icon="folder" title="Project not found" description="It may have been removed.">{#snippet action()}<a href="#/projects" class="btn btn-secondary">All projects</a>{/snippet}</EmptyState></Panel>
{:else}
  <header class="phead">
    {#if mark}<span class="mono" style="--c: {mark.color}" aria-hidden="true">{mark.letters}</span>{/if}
    <div class="who">
      <div class="nl">
        <h1 tabindex="-1">{p.name}</h1>
        <span class="tag">Priority {s.projects.indexOf(p) + 1}</span>
        <span class="tag">{providerLabel}</span>
        {#if p.model}<span class="tag">{p.model}{p.effort ? ` · ${p.effort}` : ''}</span>{/if}
        {#if board}<span class="tag">{board.format === 'list' ? 'Markdown list' : 'Obsidian Kanban'}</span>{/if}
      </div>
      <div class="path" title={p.dir}>{p.dir || 'no folder set'}</div>
    </div>
    <div class="acts">
      <span class="sw">Autopilot {#key sync}<Toggle bare checked={p.enabled} label="Autopilot works on {p.name}" onchange={toggle} />{/key}</span>
      <TerminalButton project={p} small={false} />
      <RunMenu project={p} small={false} />
      <button type="button" class="btn btn-primary" onclick={() => (shell.ship = p)}>
        <Icon name="git-merge" size={16} />Review &amp; push{#if summary?.ready}<span class="badge" aria-label="{summary.ready} ready">{summary.ready}</span>{/if}
      </button>
    </div>
  </header>

  {#if working}
    <a class="live" href="#/"><Spinner size={14} label="Working" /><span>Autopilot is on <strong>{working.title}</strong></span><span class="lstep">{working.step}</span></a>
  {/if}

  <section class="stats panel panel-flush" aria-label="{p.name} at a glance">
    {#each stats as st (st.label)}
      <div class="st"><span class="sl">{st.label}</span><span class="sv tabular">{st.value} <span class="su">{st.unit}</span></span></div>
    {/each}
  </section>

  <div class="tabs">
    <Tabs id="project" label="{p.name} sections" items={TABS} value={tab} onchange={(t) => go(`/projects/${id}${t === 'board' ? '' : `?tab=${t}`}`)} />
    {#if tab === 'board'}
      <span class="tab-acts">
        <button type="button" class="btn btn-ghost btn-sm" disabled={!board} aria-label="Edit the Markdown" onclick={() => (editing = true)}><Icon name="pencil" size={14} /><span class="et">Edit the Markdown</span></button>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Reload the board" aria-busy={boardLoading || undefined} disabled={boardLoading} onclick={loadBoard}>{#if boardLoading}<Spinner size={15} />{:else}<Icon name="refresh" size={15} />{/if}</button>
      </span>
    {/if}
  </div>

  <div role="tabpanel" id="project-panel-{tab}" aria-labelledby="project-tab-{tab}" class="tabpanel">
    {#if tab === 'board'}
      {#if !p.kanbanPath}
        <Panel>
          <EmptyState icon="alert" tone="warning" title="No board, so autopilot skips {p.name}" description="Start a new board in Clauto's folder, or choose a board file in Settings. Autopilot takes this project's cards again once it has one.">
            {#snippet action()}
              <div class="nb-acts">
                <button type="button" class="btn btn-primary btn-sm" onclick={() => createBoard('kanban')} disabled={!!creating} aria-busy={creating === 'kanban' || undefined}>{#if creating === 'kanban'}<Spinner size={15} />{:else}<Icon name="board" size={15} />{/if}New Kanban board</button>
                <button type="button" class="btn btn-secondary btn-sm" onclick={() => createBoard('list')} disabled={!!creating} aria-busy={creating === 'list' || undefined}>{#if creating === 'list'}<Spinner size={15} />{:else}<Icon name="file-text" size={15} />{/if}New task list</button>
                <a class="btn btn-ghost btn-sm" href="#/projects/{id}?tab=settings">Choose a file</a>
              </div>
            {/snippet}
          </EmptyState>
        </Panel>
      {:else if summary?.error || boardError}
        <Panel><EmptyState icon="board" tone="critical" title="The board could not be read" description={summary?.error ?? boardError}>{#snippet action()}<a class="btn btn-secondary btn-sm" href="#/projects/{id}?tab=settings">Check the board path</a>{/snippet}</EmptyState></Panel>
      {:else if !board}
        <div class="lanes">{#each Array(6) as _, k (k)}<div class="lane"><Skeleton w={90} h={12} /><Skeleton h={56} r={10} /><Skeleton h={56} r={10} /></div>{/each}</div>
      {:else}
        <div class="lanes-scroll">
          <div class="lanes">
            {#each board.lanes as l (l.name)}
              <section class="lane tone-{TONE[l.name.toLowerCase()] ?? 'neutral'}" class:thin={!l.cards.length} aria-label="{l.name}, {l.cards.length} cards">
                <div class="lh"><span class="ld" aria-hidden="true"></span><span class="ln">{l.name}</span><span class="lc tabular">{l.cards.length}</span></div>
                {#each l.cards as c, i (c.id ?? `${l.name}:${i}:${c.title}`)}
                  <div class="bcard" class:done={c.checked || l.name.toLowerCase() === 'done'}>
                    <span class="ct">{c.title}</span>
                    {#if c.section}<span class="cs">{c.section}</span>{/if}
                    {#if l.name.toLowerCase() === 'testing' && c.id}<span class="ctry"><TryButton project={p} cardId={c.id} title={c.title} /></span>{/if}
                  </div>
                {:else}
                  <div class="none">Empty</div>
                {/each}
              </section>
            {/each}
          </div>
        </div>
        {#if board.missingLanes.length}<p class="miss"><Icon name="alert" size={14} />The board has no {board.missingLanes.join(', ')} lane{board.missingLanes.length > 1 ? 's' : ''}. <a class="link" href="#/projects/{id}?tab=settings">Add them in Settings</a></p>{/if}
      {/if}
    {:else if tab === 'runs'}
      <Panel padding="none" label="Runs in {p.name}">
        {#if runs === null}
          <div class="rsk">{#each Array(5) as _, k (k)}<Skeleton h={52} r={10} />{/each}</div>
        {:else if runs.length}
          {#each runs.slice(0, 60) as r (r.id)}<RunRow run={app.finished[r.id] ?? r} />{/each}
          <a class="all link link-nav" href="#/history?view=runs">Every run in Activity</a>
        {:else}
          <EmptyState icon="runs" title="No runs in this project yet" />
        {/if}
      </Panel>
    {:else if tab === 'report'}
      <ProjectReport projectId={id} />
    {:else}
      <ProjectEdit {id} embedded />
    {/if}
  </div>

  {#if editing}<BoardEditor project={p} onsaved={loadBoard} onclose={() => (editing = false)} />{/if}
{/if}

<style>
  .nb-acts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }
  .phead {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px 20px;
    margin-bottom: 18px;
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 14px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 19px;
    font-weight: 700;
  }
  .who {
    flex: 1 1 280px;
    min-width: 0;
  }
  .nl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
  }
  h1 {
    font-size: calc(26px * var(--fs));
    line-height: calc(32px * var(--fs));
    font-weight: 650;
    letter-spacing: -0.025em;
    outline: none;
    overflow-wrap: anywhere;
  }
  .path {
    margin-top: 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .sw {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-height: var(--ctl-md);
    padding: 0 12px 0 14px;
    border: 1px solid var(--line);
    border-radius: var(--r-full);
    font-size: calc(13px * var(--fs));
    color: var(--ink-2);
  }
  .badge {
    margin-left: 2px;
  }
  .live {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    margin-bottom: 14px;
    padding: 10px 14px;
    border-radius: var(--r-lg);
    background: var(--usage-wash);
    color: var(--ink-1);
    font-size: calc(13px * var(--fs));
  }
  .lstep {
    margin-left: auto;
    color: var(--ink-3);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
    margin-bottom: 18px;
    overflow: hidden;
  }
  .st {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 14px 20px;
    border-right: 1px solid var(--line-subtle);
    margin-right: -1px;
  }
  .sl {
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  .sv {
    font-size: calc(22px * var(--fs));
    line-height: calc(28px * var(--fs));
    font-weight: 650;
    letter-spacing: -0.02em;
  }
  .su {
    font-size: calc(13px * var(--fs));
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .tabs {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    margin-bottom: 16px;
  }
  .tabs > :global(*:first-child) {
    flex: 1;
    min-width: 0;
  }
  .tab-acts {
    display: flex;
    align-items: center;
    gap: 4px;
    padding-bottom: 6px;
  }
  .tabpanel {
    min-width: 0;
  }
  .lanes-scroll {
    overflow-x: auto;
    margin: 0 calc(-1 * var(--gutter, 24px));
    padding: 0 var(--gutter, 24px) 8px;
    overscroll-behavior-x: contain;
  }
  .lanes {
    display: flex;
    gap: 12px;
    min-width: min-content;
  }
  .lane {
    flex: 0 0 240px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: calc(420px * min(var(--fs, 1), 1.25));
    padding: 12px;
    border: 1px solid var(--line-subtle);
    border-radius: 14px;
    background: var(--surface-2);
    box-sizing: border-box;
  }
  .lane.thin {
    flex-basis: 140px;
  }
  .lh {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 2px 4px;
  }
  .ld {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--tone, var(--ink-4));
  }
  .tone-week { --tone: var(--ink-3); }
  .tone-usage { --tone: var(--usage); }
  .tone-critical { --tone: var(--critical); }
  .tone-warning { --tone: var(--warning); }
  .tone-good { --tone: var(--good); }
  .ln {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13px * var(--fs));
    font-weight: 600;
  }
  .lc {
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .bcard {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface-1);
  }
  .bcard.done .ct {
    color: var(--ink-3);
  }
  .ct {
    font-size: calc(13px * var(--fs));
    line-height: calc(19px * var(--fs));
    overflow-wrap: anywhere;
  }
  .cs {
    font-size: calc(11.5px * var(--fs));
    color: var(--ink-3);
  }
  .ctry {
    display: flex;
  }
  .none {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 12px;
    border: 1px dashed var(--line-strong);
    border-radius: 10px;
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .miss {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 10px;
    font-size: calc(13px * var(--fs));
    color: var(--warning-ink);
  }
  .rsk {
    display: grid;
    gap: 6px;
    padding: 12px;
  }
  .all {
    display: inline-block;
    padding: 12px 16px;
    font-size: calc(13px * var(--fs));
  }
  @media (max-width: 767.98px) {
    .stats {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .st:nth-child(2n) {
      border-right: 0;
    }
    .st:nth-child(-n + 2) {
      border-bottom: 1px solid var(--line-subtle);
    }
    .st {
      padding: 12px 16px;
    }
    .et {
      display: none;
    }
    .mono {
      width: 44px;
      height: 44px;
      font-size: 15px;
    }
    h1 {
      font-size: calc(22px * var(--fs));
    }
    .lane {
      flex-basis: 220px;
      min-height: 280px;
    }
  }
</style>
