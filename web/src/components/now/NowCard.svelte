<script lang="ts">
  import { untrack } from 'svelte';
  import { PROVIDER_SHORT, type AppState, type BoardView, type RunSummary } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import { api } from '../../lib/api.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { autopilot, pending } from '../../lib/actions.ts';
  import { elapsed } from '../../lib/format.ts';
  import { monogram } from '../../lib/monogram.ts';
  import { openStatus, shell } from '../../lib/commands.svelte.ts';
  import { STAGES, nextCard, stageOf } from '../../lib/stages.ts';
  import { autopilotView } from '../../shell/status.svelte.ts';

  // The Cockpit's main card: the project autopilot is in, the card it is on and how far along, and what it is
  // printing. With nothing running it shows the card that comes next and the button that starts it. The body keeps
  // one height either way, so starting or finishing a card never moves the page under it.
  let { s }: { s: AppState } = $props();
  const ap = $derived(autopilotView());
  const cur = $derived(s.autopilot.current && s.autopilot.current.taskId ? s.autopilot.current : null);
  const working = $derived(!!ap?.working && !!cur);
  const next = $derived(cur ? null : nextCard(s));
  const projectId = $derived(cur?.projectId ?? next?.projectId ?? null);
  const project = $derived(projectId !== null ? (s.projects.find((p) => p.id === projectId) ?? null) : null);
  const mark = $derived(project ? monogram(project.name) : null);
  const board = $derived(projectId !== null ? s.boards.find((b) => b.projectId === projectId) : undefined);
  const n = (lane: string) => board?.counts?.[lane] ?? 0;
  const lanes = $derived([
    { name: 'This week', n: n('This week'), tone: 'week' },
    { name: 'Doing', n: n('Doing'), tone: 'usage' },
    { name: 'Blocked', n: n('Blocked'), tone: 'critical' },
    { name: 'Testing', n: n('Testing'), tone: 'warning' },
  ]);
  const stage = $derived(cur ? stageOf(cur.step) : -1);
  const enabledCount = $derived(s.projects.filter((p) => p.enabled).length);

  // The live output: the running task's run, found once per task, then its lines as they stream in.
  let runId = $state<number | null>(null);
  let lookedFor = -1;
  $effect(() => {
    const task = cur?.taskId ?? 0;
    const live = working;
    untrack(() => {
      if (!task || !live) {
        runId = null;
        lookedFor = -1;
        return;
      }
      if (task === lookedFor && runId !== null) return;
      lookedFor = task;
      api.get<RunSummary[]>('/runs?limit=8&kind=task')
        .then((list) => { if (lookedFor === task) runId = list.find((r) => r.taskId === task && r.status === 'running')?.id ?? null; })
        .catch(() => {});
    });
  });
  // A new run of the task (a retry, the self-check) starts streaming under an id this card hasn't seen: look again.
  $effect(() => {
    const ids = Object.keys(app.logs).length;
    void ids;
    untrack(() => {
      if (working && runId !== null && app.finished[runId]) lookedFor = -1;
    });
  });
  const lines = $derived(runId !== null ? (app.logs[runId] ?? []).slice(-7) : []);

  // Waiting on a card: the rest of that project's This week, so the box says what follows it.
  let week = $state<string[]>([]);
  let weekFor = -1;
  $effect(() => {
    const id = !working ? projectId : null;
    void app.lastBoardEvent;
    untrack(() => {
      if (id === null) {
        week = [];
        weekFor = -1;
        return;
      }
      weekFor = id;
      api.get<BoardView>(`/projects/${id}/board`)
        .then((v) => { if (weekFor === id) week = (v.lanes.find((l) => l.name === 'This week')?.cards ?? []).map((c) => c.title).filter((t) => t !== next?.title).slice(0, 4); })
        .catch(() => { if (weekFor === id) week = []; });
    });
  });

  const status = $derived.by(() => {
    if (!ap) return { text: '', tone: 'off' as const };
    if (working && cur) return { text: `${ap.headline} · ${elapsed(cur.startedAt, app.now)}`, tone: ap.tone };
    return { text: ap.time ? `${ap.headline} · ${ap.time}` : ap.headline, tone: ap.tone };
  });
  const idle = $derived.by(() => {
    if (!enabledCount) return { title: s.projects.length ? 'No project is enabled' : 'No projects yet', text: s.projects.length ? 'Turn a project on and autopilot takes cards from its This week lane.' : 'Connect a git repository and its Kanban board to give autopilot work.', href: s.projects.length ? '#/projects' : '#/projects/new', link: s.projects.length ? 'Open projects' : 'Connect a project' };
    if (cur && !working) return { title: 'Paused on this card', text: 'It carries on when you resume.', href: null, link: '' };
    if (!next) return { title: 'Nothing in This week', text: 'Move a card into This week on a board and autopilot picks it up.', href: '#/projects', link: 'Open projects' };
    const why = s.autopilot.reason && !['stopped', 'starting', s.autopilot.mode].includes(s.autopilot.reason) ? s.autopilot.reason : '';
    return { title: s.autopilot.enabled ? 'Waiting to start' : 'Ready when you are', text: why || (s.autopilot.enabled ? 'It starts when the pace and the limits allow.' : 'Start autopilot and it takes this card first.'), href: null, link: '' };
  });
</script>

<section class="now panel panel-flush" aria-labelledby="now-h">
  <header class="head">
    <h2 id="now-h" class="eyebrow">{working ? 'Now running' : 'Autopilot'}</h2>
    {#if ap}<span class="pill tone-{status.tone}"><StatusDot tone={status.tone} size="sm" /><span class="tabular">{status.text}</span></span>{/if}
    <span class="sp"></span>
    {#if s.projects.length}<a href="#/projects" class="link link-nav small">{enabledCount}/{s.projects.length} enabled</a>{/if}
  </header>

  <div class="body">
    {#if project && mark}
      <div class="proj">
        <span class="mono" style="--c: {mark.color}" aria-hidden="true">{mark.letters}</span>
        <div class="pinfo">
          <a class="pname" href="#/projects/{project.id}">{project.name}</a>
          <span class="ppath" title={project.dir}>{project.dir}</span>
        </div>
        <ul class="lanes" aria-label="{project.name} board">
          {#each lanes as l (l.name)}
            <li class="lane tone-{l.tone}"><span class="ld" aria-hidden="true"></span>{l.name}<strong class="tabular">{l.n}</strong></li>
          {/each}
        </ul>
      </div>
    {/if}

    <div class="info">
      <div class="kicker">{working ? 'Card in hand' : cur ? 'Paused card' : next ? 'Up next' : ''}</div>
      <div class="title" title={cur?.title ?? next?.title ?? ''}>{cur?.title ?? next?.title ?? idle.title}</div>
      <div class="why">{cur ? (cur.why ?? cur.pick ?? cur.step) : next ? 'First in This week, in project priority order' : idle.text}</div>
    </div>

    <ol class="stages" aria-label="Card progress">
      {#each STAGES as name, i (name)}
        <li class:done={i < stage} class:on={i === stage} aria-current={i === stage ? 'step' : undefined}><span class="bar" aria-hidden="true"></span><span class="sl"><span class="sd" aria-hidden="true"></span>{name}</span></li>
      {/each}
    </ol>

    <div class="detail">
      {#if working && cur}
        <div class="out" aria-label="Live output">
          <div class="out-h"><span>Live output</span>{#if runId !== null}<a class="link" href="#/runs/{runId}">Full log</a>{/if}</div>
          <!-- A scrollable region must be focusable so keyboard users can scroll it. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <ol class="lines" tabindex="0" aria-live="off">
            {#each lines as l, i (i)}
              <li class="ln {l.kind}">{l.kind === 'tool' ? '→ ' : ''}{l.line}</li>
            {:else}
              <li class="ln info">{cur.step}…</li>
            {/each}
          </ol>
        </div>
        <dl class="facts">
          <div><dt>Elapsed</dt><dd class="big tabular">{elapsed(cur.startedAt, app.now)}</dd></div>
          <div><dt>Step</dt><dd>{cur.step}</dd></div>
          {#if cur.pick}<div><dt>Model</dt><dd>{cur.pick.replace('/', ' · ')}</dd></div>{/if}
          {#if cur.provider}<div><dt>Account</dt><dd>{PROVIDER_SHORT[cur.provider]}</dd></div>{/if}
        </dl>
      {:else}
        <div class="idle">
          <div class="idle-t">
            <strong>{idle.title}</strong>
            <span>{idle.text}</span>
            {#if idle.href}<a class="link link-nav" href={idle.href}>{idle.link}</a>{/if}
            {#if week.length && project}
              <div class="then">
                <span class="then-h">Then, in {project.name}</span>
                <ol>{#each week as t, k (k)}<li title={t}>{t}</li>{/each}</ol>
              </div>
            {/if}
          </div>
          {#if !s.autopilot.enabled && enabledCount}
            <button type="button" class="btn btn-primary" aria-busy={pending.autopilot === 'start' || undefined} onclick={() => autopilot('start')}>
              {#if pending.autopilot === 'start'}<Spinner size={15} />{:else}<Icon name="play" size={15} fill />{/if}{s.autopilot.mode === 'paused' ? 'Resume' : 'Start autopilot'}
            </button>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  <footer class="foot">
    <!-- Both stay in place whatever autopilot is doing (disabled when they do nothing), so nothing beside them moves. -->
    <button type="button" class="btn btn-secondary btn-sm" disabled={!s.autopilot.enabled} aria-busy={pending.autopilot === 'pause' || undefined} onclick={() => autopilot('pause')}>
      {#if pending.autopilot === 'pause'}<Spinner size={14} />{:else}<Icon name="pause" size={14} />{/if}<span class="lbl" data-label="Pause after this card"><span>{working ? 'Pause after this card' : 'Pause'}</span></span>
    </button>
    <button type="button" class="btn btn-ghost btn-sm" disabled={!ap?.stoppable} onclick={() => openStatus(true)}>Stop now…</button>
    <span class="sp"></span>
    {#if project}
      {#if board?.ready}<span class="ready"><strong class="tabular">{board.ready}</strong> ready to push</span>{/if}
      <button type="button" class="btn btn-secondary btn-sm" onclick={() => (shell.ship = project)}><Icon name="git-merge" size={14} />Review &amp; push</button>
    {/if}
  </footer>
</section>

<style>
  .now {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 0 20px;
    border-bottom: 1px solid var(--line-subtle);
  }
  .eyebrow {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 24px;
    padding: 0 10px;
    border-radius: var(--r-full);
    background: var(--surface-3);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-2);
  }
  .pill.tone-working {
    background: var(--good-wash);
    color: var(--good-ink);
  }
  .pill.tone-warning,
  .pill.tone-pausing {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  .pill.tone-waiting,
  .pill.tone-idle {
    background: var(--usage-wash);
    color: var(--usage-ink);
  }
  .sp {
    flex: 1;
  }
  .small {
    font-size: calc(13px * var(--fs, 1));
  }
  .body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding: 20px;
  }
  .proj {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 14px;
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 11px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 14px;
    font-weight: 700;
  }
  .pinfo {
    flex: 1 1 200px;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .pname {
    font-size: calc(15px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
  }
  .pname:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .ppath {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .lanes {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .lane {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 26px;
    padding: 0 10px;
    border-radius: var(--r-full);
    background: var(--surface-3);
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-2);
  }
  .lane strong {
    color: var(--ink-1);
    font-weight: 650;
  }
  .ld {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--tone, var(--ink-4));
  }
  .tone-week { --tone: var(--ink-3); }
  .tone-usage { --tone: var(--usage); }
  .tone-critical { --tone: var(--critical); }
  .tone-warning { --tone: var(--warning); }
  .kicker {
    min-height: calc(16px * var(--fs, 1));
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .title {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    margin-top: 4px;
    font-size: calc(24px * var(--fs, 1));
    line-height: calc(31px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: -0.02em;
    overflow-wrap: anywhere;
  }
  .why {
    margin-top: 6px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .stages {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .stages li {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .bar {
    height: 4px;
    border-radius: 2px;
    background: var(--line);
    transition: background-color var(--dur-3);
  }
  .done .bar {
    background: var(--good);
  }
  .on .bar {
    background: linear-gradient(90deg, var(--usage-hi), var(--usage));
  }
  .sl {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .done .sl,
  .on .sl {
    color: var(--ink-1);
  }
  .on .sl {
    font-weight: 600;
  }
  .sd {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--line-strong);
  }
  .done .sd {
    background: var(--good);
  }
  .on .sd {
    background: var(--usage);
  }
  /* A phone has room for the current stage's name only; the bars still show how far along it is. */
  @media (max-width: 767.98px) {
    .stages li:not(.on) .sl {
      visibility: hidden;
    }
    .stages li.on .sl {
      overflow: visible;
    }
  }
  /* One height whether it shows the output or the idle note. */
  .detail {
    flex: 1;
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    min-height: calc(176px * min(var(--fs, 1), 1.25));
  }
  .out {
    flex: 999 1 360px;
    display: flex;
    flex-direction: column;
    min-width: 0;
    border: 1px solid var(--line-subtle);
    border-radius: var(--r-lg);
    background: var(--surface-2);
    overflow: hidden;
  }
  .out-h {
    display: flex;
    justify-content: space-between;
    padding: 8px 12px;
    border-bottom: 1px solid var(--line-subtle);
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .lines {
    flex: 1;
    margin: 0;
    padding: 10px 12px 12px;
    list-style: none;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    gap: 4px;
    max-height: calc(150px * min(var(--fs, 1), 1.25));
    overflow: hidden;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-2);
  }
  .ln {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ln:last-child {
    color: var(--ink-1);
  }
  .ln.error {
    color: var(--critical-ink);
  }
  .ln.info {
    color: var(--ink-3);
  }
  .facts {
    flex: 1 1 200px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 0;
    font-size: calc(13px * var(--fs, 1));
  }
  .facts dt {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .facts .big {
    font-size: calc(26px * var(--fs, 1));
    line-height: calc(32px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .idle {
    flex: 1;
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 16px;
    padding: 18px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-lg);
  }
  .idle-t {
    flex: 1 1 260px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    font-size: calc(13.5px * var(--fs, 1));
    color: var(--ink-2);
  }
  .then {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--line-subtle);
  }
  .then-h {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .then ol {
    margin: 6px 0 0;
    padding: 0 0 0 18px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    color: var(--ink-1);
  }
  .then li {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .idle-t strong {
    font-size: calc(15px * var(--fs, 1));
    color: var(--ink-1);
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
    min-height: 56px;
    padding: 10px 20px;
    border-top: 1px solid var(--line-subtle);
    background: var(--surface-2);
    box-sizing: border-box;
  }
  .lbl {
    display: inline-grid;
    justify-items: start;
  }
  .lbl > span,
  .lbl::after {
    grid-area: 1 / 1;
  }
  .lbl::after {
    content: attr(data-label);
    height: 0;
    overflow: hidden;
    visibility: hidden;
  }
  .ready {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .ready strong {
    color: var(--ink-1);
  }
</style>
