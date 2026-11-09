<script lang="ts">
  import { untrack } from 'svelte';
  import type { BoardView, CardView, Project } from '../../../shared/types.ts';
  import { limitsFor } from '../../../shared/limits.ts';
  import Icon from '../components/Icon.svelte';
  import Toggle from '../components/Toggle.svelte';
  import TryButton from '../components/TryButton.svelte';
  import AutopilotDial from '../components/AutopilotDial.svelte';
  import AutopilotProvider from '../components/AutopilotProvider.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import StatusDot from '../ui/StatusDot.svelte';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { autopilot, pending, setProjectEnabled } from '../lib/actions.ts';
  import { elapsed } from '../lib/format.ts';
  import { monogram } from '../lib/monogram.ts';
  import { projectIcon } from '../lib/projectIcon.ts';
  import { openStatus } from '../lib/commands.svelte.ts';
  import { STAGES, stageOf } from '../lib/stages.ts';
  import { autopilotView } from '../shell/status.svelte.ts';

  // Autopilot as a playlist: what is playing, then every enabled project's This week in the order autopilot takes
  // them (projects by priority, cards by board order), and beside it what steers it: effort, account, hours, limits.
  const s = $derived(app.state!);
  const ap = $derived(autopilotView());
  const cur = $derived(s.autopilot.current && s.autopilot.current.taskId ? s.autopilot.current : null);
  const working = $derived(!!ap?.working && !!cur);
  const curProject = $derived(cur ? s.projects.find((p) => p.id === cur.projectId) : null);
  const stage = $derived(cur ? stageOf(cur.step) : -1);

  // Each project's This week, read from its board; reloaded when a card moves on it.
  let weeks = $state<Record<number, CardView[] | 'error'>>({});
  function load(p: Project) {
    api.get<BoardView>(`/projects/${p.id}/board`)
      .then((v) => (weeks[p.id] = v.lanes.find((l) => l.name.toLowerCase() === 'this week')?.cards.filter((c) => !c.checked) ?? []))
      .catch(() => (weeks[p.id] = 'error'));
  }
  $effect(() => {
    const ids = s.projects.map((p) => p.id).join(',');
    void ids;
    untrack(() => s.projects.forEach(load));
  });
  $effect(() => {
    const e = app.lastBoardEvent;
    if (!e) return;
    untrack(() => {
      const p = s.projects.find((x) => x.id === e.projectId);
      if (p) load(p);
    });
  });

  const count = (p: Project, lane: string) => s.boards.find((b) => b.projectId === p.id)?.counts?.[lane] ?? 0;
  const boardError = (p: Project) => s.boards.find((b) => b.projectId === p.id)?.error ?? null;
  // Numbered across the whole queue, the card in hand first.
  const groups = $derived.by(() => {
    let n = cur ? 1 : 0;
    return s.projects
      .filter((p) => p.enabled)
      .map((p, i) => {
        const w = weeks[p.id];
        const cards = Array.isArray(w) ? w.filter((c) => !(cur && cur.projectId === p.id && c.title === cur.title)).map((c) => ({ c, n: ++n })) : [];
        return { p, rank: s.projects.indexOf(p) + 1, i, mark: monogram(p.name), cards, loading: w === undefined, failed: w === 'error' };
      });
  });
  const queued = $derived(groups.reduce((t, g) => t + g.cards.length, 0));
  const full = $derived(groups.filter((g) => g.cards.length || g.loading || g.failed || g.p.id === cur?.projectId));
  const empty = $derived(groups.filter((g) => !full.includes(g)));
  const paused = $derived(s.projects.filter((p) => !p.enabled));

  // The switches: a failed change redraws from what the server has.
  let rev = $state<Record<number, number>>({});
  async function toggle(p: Project, on: boolean) {
    const ok = await setProjectEnabled(p, on);
    if (!ok) rev[p.id] = (rev[p.id] ?? 0) + 1;
    else toast('info', `${p.name} ${on ? 'enabled' : 'paused'}`, '');
  }

  const lim = $derived(limitsFor(s.settings, s.settings.providers[0] ?? 'claude'));
  const hours = $derived(s.settings.activeHours);
  const span = $derived.by(() => {
    const m = (t: string) => { const [h, mm] = t.split(':').map(Number); return h * 60 + mm; };
    const d = ((m(hours.end) - m(hours.start)) + 1440) % 1440 || 1440;
    return `${Math.floor(d / 60)} h${d % 60 ? ` ${d % 60} m` : ''}`;
  });
  // The hours as a ring: midnight at the top, the active span as an arc.
  const ring = $derived.by(() => {
    const m = (t: string) => { const [h, mm] = t.split(':').map(Number); return (h * 60 + mm) % 1440; };
    const a = (min: number) => (min / 1440) * 2 * Math.PI - Math.PI / 2;
    const p = (min: number) => `${(50 + 40 * Math.cos(a(min))).toFixed(2)} ${(50 + 40 * Math.sin(a(min))).toFixed(2)}`;
    const s0 = m(hours.start), e0 = m(hours.end);
    const len = ((e0 - s0) + 1440) % 1440 || 1440;
    return { d: `M ${p(s0)} A 40 40 0 ${len > 720 ? 1 : 0} 1 ${p(e0 === s0 ? s0 - 1 : e0)}`, label: `${Math.round(len / 60)} h` };
  });
  const statusText = $derived(ap ? (working ? `Working · card 1 of ${queued + 1}` : ap.time ? `${ap.headline} · ${ap.time}` : ap.headline) : '');
</script>

<header class="qhead">
  <div class="qt">
    <h1 tabindex="-1">Queue</h1>
    <p>Autopilot plays This week from the top: projects in priority order, cards in board order.</p>
  </div>
  <div class="qctl">
    {#if ap}<span class="pill tone-{ap.tone}"><StatusDot tone={ap.tone} size="sm" /><span class="tabular">{statusText}</span></span>{/if}
    <button type="button" class="btn btn-ghost" disabled={!ap?.stoppable} onclick={() => openStatus(true)}>Stop now…</button>
    {#if s.autopilot.enabled}
      <button type="button" class="btn btn-secondary" aria-busy={pending.autopilot === 'pause' || undefined} onclick={() => autopilot('pause')}>
        {#if pending.autopilot === 'pause'}<Spinner size={15} />{:else}<Icon name="pause" size={15} />{/if}{working ? 'Pause after this card' : 'Pause'}
      </button>
    {:else}
      <button type="button" class="btn btn-primary" disabled={!s.projects.some((p) => p.enabled)} aria-busy={pending.autopilot === 'start' || undefined} onclick={() => autopilot('start')}>
        {#if pending.autopilot === 'start'}<Spinner size={15} />{:else}<Icon name="play" size={15} fill />{/if}{s.autopilot.mode === 'paused' ? 'Resume' : 'Start autopilot'}
      </button>
    {/if}
  </div>
</header>

<div class="cols">
  <div class="list">
    {#if cur && curProject}
      {@const mk = monogram(curProject.name)}
      <section class="playing" aria-label="Now playing">
        <span class="mono lg" style="--c: {mk.color}" aria-hidden="true" use:projectIcon={curProject.id}>{mk.letters}</span>
        <div class="pl-t">
          <div class="eyebrow">{working ? 'Now playing' : 'Paused on'}</div>
          <div class="pl-title" title={cur.title}>{cur.title}</div>
          <div class="pl-sub">{curProject.name} · {cur.step}{cur.pick ? ` · ${cur.pick.replace('/', ' · ')}` : ''}</div>
        </div>
        <div class="pl-prog">
          <div class="segs" aria-hidden="true">{#each STAGES as name, i (name)}<span class:done={i < stage} class:on={i === stage}></span>{/each}</div>
          <div class="pl-meta"><span>{STAGES[Math.max(0, stage)]}</span><span class="tabular">{elapsed(cur.startedAt, app.now)}</span></div>
        </div>
      </section>
    {/if}

    {#each full as g (g.p.id)}
      <section class="group panel panel-flush" aria-labelledby="qg-{g.p.id}">
        <div class="g-head">
          <span class="rank tabular" aria-label="Priority {g.rank}">{g.rank}</span>
          <span class="mono" style="--c: {g.mark.color}" aria-hidden="true" use:projectIcon={g.p.id}>{g.mark.letters}</span>
          <a id="qg-{g.p.id}" class="g-name" href="#/projects/{g.p.id}">{g.p.name}</a>
          <span class="sp"></span>
          <span class="counts tabular">
            <span>Backlog <b>{count(g.p, 'Backlog')}</b></span><span>This week <b>{count(g.p, 'This week')}</b></span><span>Doing <b>{count(g.p, 'Doing')}</b></span><span class:bad={count(g.p, 'Blocked') > 0}>Blocked <b>{count(g.p, 'Blocked')}</b></span><span>Testing <b>{count(g.p, 'Testing')}</b></span>
          </span>
          {#key rev[g.p.id] ?? 0}<Toggle bare checked={g.p.enabled} label="Autopilot works on {g.p.name}" onchange={(on) => toggle(g.p, on)} />{/key}
        </div>
        {#if boardError(g.p) || g.failed}
          <p class="g-err"><Icon name="alert" size={14} />{boardError(g.p) ?? 'The board could not be read'}</p>
        {:else if g.loading}
          <div class="g-sk"><Skeleton h={44} r={10} /><Skeleton h={44} r={10} /></div>
        {:else if g.cards.length}
          <ol class="cards">
            {#each g.cards as { c, n } (c.id ?? `${g.p.id}:${c.title}`)}
              <li class="crow">
                <span class="num tabular">{n}</span>
                <span class="ct" title={c.title}>{c.title}</span>
                {#if c.section}<span class="sec">{c.section}</span>{/if}
                <TryButton project={g.p} cardId={c.id} title={c.title} />
              </li>
            {/each}
          </ol>
        {:else}
          <p class="g-none">Nothing else in This week. <a class="link" href="#/projects/{g.p.id}">Open the board</a></p>
        {/if}
      </section>
    {:else}
      {#if !cur}
        <section class="panel empty-q">
          <Icon name="board" size={20} />
          <div><strong>The queue is empty.</strong><span>{s.projects.length ? 'Move a card into This week on a board, or turn a project on.' : 'Connect a project to give autopilot work.'}</span></div>
          <a class="btn btn-secondary btn-sm" href={s.projects.length ? '#/projects' : '#/projects/new'}>{s.projects.length ? 'Open projects' : 'Connect a project'}</a>
        </section>
      {/if}
    {/each}

    {#if empty.length || paused.length}
      <section class="panel panel-flush rest" aria-label="Projects with nothing queued">
        {#each empty as g (g.p.id)}
          <div class="r-row">
            <span class="rank tabular">{g.rank}</span>
            <span class="mono sm" style="--c: {g.mark.color}" aria-hidden="true" use:projectIcon={g.p.id}>{g.mark.letters}</span>
            <a class="r-name" href="#/projects/{g.p.id}">{g.p.name}</a>
            <span class="r-meta">{count(g.p, 'Backlog') ? `Nothing in This week · ${count(g.p, 'Backlog')} in Backlog` : 'Nothing in This week'}</span>
            {#key rev[g.p.id] ?? 0}<Toggle bare checked={g.p.enabled} label="Autopilot works on {g.p.name}" onchange={(on) => toggle(g.p, on)} />{/key}
          </div>
        {/each}
        {#each paused as p (p.id)}
          {@const mk = monogram(p.name)}
          <div class="r-row off">
            <span class="rank tabular">{s.projects.indexOf(p) + 1}</span>
            <span class="mono sm" style="--c: {mk.color}" aria-hidden="true" use:projectIcon={p.id}>{mk.letters}</span>
            <a class="r-name" href="#/projects/{p.id}">{p.name}</a>
            <span class="r-meta">Paused: autopilot skips it</span>
            {#key rev[p.id] ?? 0}<Toggle bare checked={p.enabled} label="Autopilot works on {p.name}" onchange={(on) => toggle(p, on)} />{/key}
          </div>
        {/each}
        <a class="r-foot link link-nav" href="#/projects">Change the priority order</a>
      </section>
    {/if}
  </div>

  <aside class="drive panel panel-flush" aria-label="How autopilot drives">
    <section class="d-sec" aria-labelledby="d-eff">
      <div class="d-head"><h2 id="d-eff" class="eyebrow">Effort</h2><span class="note">from the next card</span></div>
      <div class="d-dial"><AutopilotDial size={232} /></div>
    </section>
    <section class="d-sec" aria-label="Which account autopilot runs on">
      <AutopilotProvider id="q-provider" />
    </section>
    <section class="d-sec hours" aria-labelledby="d-hrs">
      <svg class="clock" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="40" fill="none" class="c-track" stroke-width="7"></circle>
        {#if hours.enabled}<path d={ring.d} fill="none" class="c-arc" stroke-width="7" stroke-linecap="round"></path>{/if}
        <text x="50" y="56" text-anchor="middle" class="c-t">{hours.enabled ? ring.label : '24 h'}</text>
      </svg>
      <div class="h-t">
        <h2 id="d-hrs" class="eyebrow">Active hours</h2>
        {#if hours.enabled}
          <div class="h-big tabular">{hours.start} – {hours.end}</div>
          <div class="note">Autopilot starts cards only in these {span}.</div>
        {:else}
          <div class="h-big">Any time</div>
          <div class="note">No hours set: autopilot may start a card whenever there is room.</div>
        {/if}
        <a class="link small" href="#/settings/schedule">Change hours</a>
      </div>
    </section>
    <section class="d-sec" aria-labelledby="d-lim">
      <h2 id="d-lim" class="eyebrow">Limits</h2>
      <dl class="lims">
        <dt>Stops at, each window</dt><dd class="tabular">{lim.windowBudgetPct}%</dd>
        <dt>Stops at, each week</dt><dd class="tabular">{lim.weeklyCapPct}%</dd>
        <dt>After the weekly reset</dt><dd>{s.settings.resumeOnWeeklyReset ? 'Resumes' : 'Waits for you'}</dd>
      </dl>
      <a class="link small" href="#/settings/limits">Edit limits</a>
    </section>
  </aside>
</div>

<style>
  .qhead {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 14px 24px;
    margin-bottom: 20px;
  }
  .qt {
    flex: 1 1 320px;
    min-width: 0;
  }
  h1 {
    font-size: calc(26px * var(--fs));
    line-height: calc(32px * var(--fs));
    font-weight: 650;
    letter-spacing: -0.025em;
    outline: none;
  }
  .qt p {
    margin-top: 4px;
    font-size: calc(14px * var(--fs));
    color: var(--ink-2);
  }
  .qctl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 28px;
    padding: 0 12px;
    border-radius: var(--r-full);
    background: var(--surface-3);
    font-size: calc(12.5px * var(--fs));
    font-weight: 600;
    color: var(--ink-2);
  }
  .pill.tone-working { background: var(--good-wash); color: var(--good-ink); }
  .pill.tone-warning,
  .pill.tone-pausing { background: var(--warning-wash); color: var(--warning-ink); }
  .pill.tone-idle,
  .pill.tone-waiting { background: var(--usage-wash); color: var(--usage-ink); }
  .cols {
    display: flex;
    flex-wrap: wrap;
    gap: 20px;
    align-items: flex-start;
  }
  .list {
    flex: 999 1 560px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .drive {
    flex: 1 1 340px;
    min-width: 0;
  }
  .eyebrow {
    font-size: calc(11px * var(--fs));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 11px;
    font-weight: 700;
  }
  .mono.lg {
    width: 52px;
    height: 52px;
    border-radius: 12px;
    font-size: 17px;
  }
  .mono.sm {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    font-size: 9.5px;
  }
  .playing {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px 18px;
    padding: 16px 18px;
    border: 1px solid color-mix(in srgb, var(--usage) 30%, var(--line));
    border-radius: 16px;
    background: linear-gradient(180deg, var(--usage-wash), transparent), var(--surface-1);
  }
  .pl-t {
    flex: 1 1 260px;
    min-width: 0;
  }
  .playing .eyebrow {
    color: var(--usage-ink);
  }
  .pl-title {
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(18px * var(--fs));
    font-weight: 600;
  }
  .pl-sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13px * var(--fs));
    color: var(--ink-2);
  }
  .pl-prog {
    flex: 0 1 240px;
    min-width: 180px;
  }
  .segs {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 3px;
  }
  .segs span {
    height: 4px;
    border-radius: 2px;
    background: var(--line);
  }
  .segs .done { background: var(--good); }
  .segs .on { background: linear-gradient(90deg, var(--usage-hi), var(--usage)); }
  .pl-meta {
    display: flex;
    justify-content: space-between;
    margin-top: 6px;
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .g-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    min-height: 56px;
    padding: 10px 14px 10px 16px;
    box-sizing: border-box;
  }
  .rank {
    width: 16px;
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .g-name {
    font-size: calc(15px * var(--fs));
    font-weight: 600;
    color: var(--ink-1);
  }
  .g-name:hover,
  .r-name:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .sp {
    flex: 1;
  }
  .counts {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .counts b {
    font-weight: 600;
    color: var(--ink-2);
  }
  .counts .bad b {
    color: var(--critical-ink);
  }
  .cards {
    margin: 0;
    padding: 0 8px 8px;
    list-style: none;
  }
  .crow {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    padding: 2px 6px 2px 10px;
    border-top: 1px solid var(--line-subtle);
  }
  .num {
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
    text-align: right;
  }
  .ct {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sec {
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .g-sk {
    display: grid;
    gap: 6px;
    padding: 0 14px 14px;
  }
  .g-none,
  .g-err {
    margin: 0 14px 14px 48px;
    padding: 10px 14px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-md);
    font-size: calc(13px * var(--fs));
    color: var(--ink-3);
  }
  .g-err {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    border-style: solid;
    border-color: var(--line);
    color: var(--warning-ink);
    overflow-wrap: anywhere;
  }
  .empty-q {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 16px;
    color: var(--ink-3);
  }
  .empty-q div {
    flex: 1 1 240px;
    display: flex;
    flex-direction: column;
  }
  .empty-q strong {
    color: var(--ink-1);
  }
  .rest {
    padding: 4px 0;
  }
  .r-row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    padding: 4px 14px 4px 16px;
    border-bottom: 1px solid var(--line-subtle);
  }
  .r-name {
    font-weight: 500;
    color: var(--ink-1);
  }
  .r-meta {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  .r-row.off .r-name {
    color: var(--ink-3);
  }
  .r-foot {
    display: inline-block;
    padding: 12px 16px 10px;
    font-size: calc(13px * var(--fs));
  }
  .d-sec {
    padding: 16px 20px 18px;
    border-bottom: 1px solid var(--line-subtle);
  }
  .d-sec:last-child {
    border-bottom: 0;
  }
  .d-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .note {
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  .d-dial {
    display: flex;
    justify-content: center;
    margin-top: 10px;
  }
  .hours {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .clock {
    flex: none;
    width: 88px;
    height: 88px;
  }
  .c-track {
    stroke: var(--usage-track);
  }
  .c-arc {
    stroke: var(--usage);
  }
  .c-t {
    fill: var(--ink-1);
    font-size: 17px;
    font-weight: 650;
  }
  .h-t {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .h-big {
    margin-top: 4px;
    font-size: calc(18px * var(--fs));
    font-weight: 600;
  }
  .small {
    margin-top: 4px;
    font-size: calc(13px * var(--fs));
  }
  .lims {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 8px 12px;
    margin: 10px 0 8px;
    font-size: calc(13px * var(--fs));
  }
  .lims dt {
    color: var(--ink-2);
  }
  .lims dd {
    margin: 0;
    font-weight: 600;
  }
  @media (max-width: 767.98px) {
    h1 {
      font-size: calc(22px * var(--fs));
    }
    .counts {
      display: none;
    }
    .crow {
      grid-template-columns: 22px minmax(0, 1fr) auto;
    }
    .sec {
      display: none;
    }
  }
</style>
