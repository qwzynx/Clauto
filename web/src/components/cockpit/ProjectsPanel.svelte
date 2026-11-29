<script lang="ts">
  import type { AppState, Project } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import RunMenu from '../projects/RunMenu.svelte';
  import TerminalButton from '../projects/TerminalButton.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import { monogram } from '../../lib/monogram.ts';
  import { projectIcon } from '../../lib/projectIcon.ts';
  import { shell } from '../../lib/commands.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { nextCard } from '../../lib/stages.ts';
  import { simple } from '../../lib/store.svelte.ts';

  // The enabled projects in the order autopilot works through them. Each card is a board at a glance (a square per card,
  // grouped by lane), the card autopilot takes next there, and what you do with a project by hand: push what is
  // finished, run a branch, open a terminal.
  let { s }: { s: AppState } = $props();

  const LANES = [
    { name: 'This week', key: 'week' },
    { name: 'Doing', key: 'doing' },
    { name: 'Blocked', key: 'blocked' },
    { name: 'Testing', key: 'testing' },
    { name: 'Backlog', key: 'backlog' },
  ] as const;
  const MAX_SQUARES = 12;

  // Simple mode has no autopilot to switch a project off for: every project is listed.
  const enabled = $derived(simple() ? s.projects : s.projects.filter((p) => p.enabled));
  const off = $derived(s.projects.length - enabled.length);
  const cur = $derived(s.autopilot.current && s.autopilot.current.taskId ? s.autopilot.current : null);
  const working = $derived(s.autopilot.mode === 'working' || s.autopilot.mode === 'pausing');
  const nextId = $derived(cur || simple() ? null : (nextCard(s)?.projectId ?? null));

  const cards = $derived(
    enabled.map((p, i) => {
      const b = s.boards.find((x) => x.projectId === p.id);
      const n = (lane: string) => b?.counts?.[lane] ?? 0;
      const here = cur?.projectId === p.id;
      const status = b?.error
        ? { tone: 'critical', text: 'Board can’t be read' }
        : here && working
          ? { tone: 'good', text: simple() ? 'A card is running here' : 'Autopilot working here' }
          : here
            ? { tone: 'warning', text: simple() ? 'A card is paused here' : 'Autopilot paused here' }
            : n('Blocked') > 0
              ? { tone: 'critical', text: `${n('Blocked')} blocked` }
              : nextId === p.id
                ? { tone: 'usage', text: 'Autopilot goes here next' }
                : { tone: 'off', text: n('This week') ? `${n('This week')} in This week` : 'Idle' };
      return {
        p,
        rank: i + 1,
        mark: monogram(p.name),
        board: b,
        ready: b?.ready ?? 0,
        status,
        live: here,
        groups: LANES.map((l) => ({ ...l, n: n(l.name) })),
      };
    }),
  );
  const aria = (c: (typeof cards)[number]) => `${c.p.name} board: ${c.groups.map((g) => `${g.n} ${g.name}`).join(', ')}`;
  const ship = (p: Project) => (shell.ship = p);
</script>

<section class="pp panel panel-flush" aria-labelledby="pp-h">
  <header class="head">
    <h2 id="pp-h" class="eyebrow">Projects</h2>
    {#if enabled.length && !simple()}<span class="sub">in autopilot order{off ? ` · ${off} off` : ''}</span>{/if}
    <span class="sp"></span>
    {#if s.projects.length > 1}
      <a href="#/projects" class="btn btn-ghost btn-icon btn-sm" aria-label="Change the order" use:tooltip={'Change the order'}><Icon name="sliders" size={16} /></a>
    {/if}
    <a href="#/projects/new" class="btn btn-ghost btn-icon btn-sm" aria-label="Add a project" use:tooltip={'Add a project'}><Icon name="plus" size={16} /></a>
  </header>

  {#if cards.length}
    <ul class="key" aria-label="Card lanes">
      {#each LANES as l (l.key)}<li><span class="sq {l.key}" aria-hidden="true"></span>{l.name}</li>{/each}
    </ul>
    <ul class="list">
      {#each cards as c (c.p.id)}
        <li class="pc" class:live={c.live} class:working={c.live && working}>
          <div class="top">
            <span class="mono" style="--c: {c.mark.color}" aria-hidden="true" use:projectIcon={c.p.id}>{c.mark.letters}</span>
            <div class="id">
              <div class="nm">{#if !simple()}<span class="rank tabular">{c.rank}</span>{/if}<a href="#/projects/{c.p.id}" title={c.p.dir}>{c.p.name}</a></div>
              <div class="st tone-{c.status.tone}"><span class="sd" aria-hidden="true"></span>{c.status.text}</div>
            </div>
            {#if c.ready > 0}
              <button type="button" class="btn btn-primary btn-sm push" aria-label="Review and push {c.p.name}: {c.ready} ready" use:tooltip={`Review & push · ${c.ready} finished ${c.ready === 1 ? 'branch' : 'branches'}`} onclick={() => ship(c.p)}>
                <Icon name="arrow-up" size={13} />Review & push {c.ready}
              </button>
            {/if}
          </div>

          {#if c.board?.error}
            <p class="err" title={c.board.error}><Icon name="alert" size={13} />{c.board.error}</p>
          {:else}
            <div class="strip" role="img" aria-label={aria(c)}>
              {#each c.groups as g (g.key)}
                <span class="grp" use:tooltip={`${g.name}: ${g.n}`}>
                  {#if g.n}<span class="sqs" aria-hidden="true">{#each Array(Math.min(g.n, MAX_SQUARES)) as _, k (k)}<span class="sq {g.key}"></span>{/each}{#if g.n > MAX_SQUARES}<span class="plus">+</span>{/if}</span>{/if}
                  <span class="gn tabular" class:zero={!g.n} class:bad={g.key === 'blocked' && g.n > 0}>{g.n}</span>
                </span>
              {/each}
            </div>
            <div class="next" title={c.board?.next ?? ''}>
              <span class="nk">{simple() ? 'Top' : 'Next'}</span><span class="nt" class:none={!c.board?.next}>{c.board?.next ?? 'Nothing in This week'}</span>
            </div>
          {/if}

          <div class="acts">
            <RunMenu project={c.p} compact />
            <TerminalButton project={c.p} label="Terminal" />
            {#if c.ready === 0}
              <button type="button" class="btn btn-secondary btn-sm" aria-label="Review and push {c.p.name}" use:tooltip={'Review & push'} onclick={() => ship(c.p)}><Icon name="arrow-up" size={13} />Review & push</button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {:else}
    <EmptyState compact icon="board" title={s.projects.length ? 'No project is on' : 'No projects yet'}>
      {#snippet action()}<a href={s.projects.length ? '#/projects' : '#/projects/new'} class="btn btn-sm">{s.projects.length ? 'Open projects' : 'Connect a project'}</a>{/snippet}
    </EmptyState>
  {/if}
</section>

<style>
  .pp {
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 54px;
    padding: 0 10px 0 20px;
    box-sizing: border-box;
  }
  .eyebrow {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .sub {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .sp {
    flex: 1;
  }
  .head .btn {
    color: var(--ink-3);
  }
  .key {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    margin: 0;
    padding: 0 20px 10px;
    list-style: none;
    font-size: calc(11px * var(--fs, 1));
    color: var(--ink-3);
  }
  .key li {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .key .sq {
    width: 8px;
    height: 8px;
  }
  /* A square per card: filled in its lane's color, Backlog hollow. */
  .sq {
    flex: none;
    width: 7px;
    height: 7px;
    box-sizing: border-box;
    border-radius: 2px;
    border: 1.5px solid var(--sq);
    background: var(--sq);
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
  .sq.backlog {
    --sq: var(--ink-4);
    background: transparent;
  }
  .list {
    flex: 1 1 0;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0 12px 12px;
    list-style: none;
  }
  .pc {
    flex: none;
    padding: 10px 12px 10px 14px;
    border-radius: var(--r-lg);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
  }
  .pc.live {
    background: var(--surface-2);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--warning) 35%, transparent);
  }
  .pc.live.working {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--good) 35%, transparent);
  }
  .top {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: var(--r-sm);
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 11px;
    font-weight: 700;
  }
  .id {
    flex: 1;
    min-width: 0;
  }
  .nm {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
  }
  .rank {
    font-size: calc(11px * var(--fs, 1));
    color: var(--ink-3);
  }
  .nm a {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(14px * var(--fs, 1));
    font-weight: 650;
    color: var(--ink-1);
  }
  .nm a:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .st {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 550;
    white-space: nowrap;
    color: var(--ink-3);
  }
  .sd {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--neutral);
  }
  .st.tone-good {
    color: var(--good-ink);
  }
  .st.tone-good .sd {
    background: var(--good);
  }
  .st.tone-warning {
    color: var(--warning-ink);
  }
  .st.tone-warning .sd {
    background: var(--warning);
  }
  .st.tone-critical {
    color: var(--critical-ink);
  }
  .st.tone-critical .sd {
    background: var(--critical);
  }
  .st.tone-usage {
    color: var(--usage-ink);
  }
  .st.tone-usage .sd {
    background: var(--usage);
  }
  .push {
    flex: none;
  }
  .strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    margin-top: 10px;
  }
  .grp {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .sqs {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .plus {
    font-size: 10px;
    line-height: 1;
    color: var(--ink-3);
  }
  .gn {
    font-size: calc(12px * var(--fs, 1));
    font-weight: 650;
    color: var(--ink-1);
  }
  .gn.zero {
    color: var(--ink-4);
  }
  .gn.bad {
    color: var(--critical-ink);
  }
  .next {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    margin-top: 8px;
    font-size: calc(12.5px * var(--fs, 1));
  }
  .nk {
    flex: none;
    font-size: calc(10.5px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .nt {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink-1);
  }
  .nt.none {
    color: var(--ink-3);
  }
  .err {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(12px * var(--fs, 1));
    color: var(--critical-ink);
  }
  .err :global(svg) {
    flex: none;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
  }
  .acts :global(.btn-sm) {
    min-height: 28px;
    padding: 0 10px;
    font-size: calc(12px * var(--fs, 1));
  }
  .acts :global(.btn-icon.btn-sm) {
    width: 28px;
    padding: 0;
  }
  @media (pointer: coarse) {
    .acts :global(.btn-sm) {
      min-height: 40px;
    }
    .acts :global(.btn-icon.btn-sm) {
      width: 40px;
    }
  }
  @media (max-width: 767.98px) {
    .list {
      flex: none;
      overflow: visible;
    }
  }
</style>
