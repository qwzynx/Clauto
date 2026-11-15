<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { PROVIDER_SHORT, type AppState, type RunSummary } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import StopMenu from '../StopMenu.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import EffortBars from './EffortBars.svelte';
  import RunsOnMenu from './RunsOnMenu.svelte';
  import ModelSwitch from './ModelSwitch.svelte';
  import WaitingCards from './WaitingCards.svelte';
  import { api } from '../../lib/api.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { media } from '../../lib/media.svelte.ts';
  import { autopilot, cancelNote, cardPending, pending, steer } from '../../lib/actions.ts';
  import { queue, useQueue } from '../../lib/queue.svelte.ts';
  import { clock, clockTight, countdownShort, modelName } from '../../lib/format.ts';
  import { monogram } from '../../lib/monogram.ts';
  import { projectIcon } from '../../lib/projectIcon.ts';
  import { openStatus } from '../../lib/commands.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { STAGES, nextCard, stageOf } from '../../lib/stages.ts';
  import { autopilotView } from '../../shell/status.svelte.ts';

  // Autopilot on its own, apart from the projects it works in: its state and controls along the top, the card in hand
  // (the project is only a chip on it) with a dial for its five stages, then what it prints or what it takes next, and
  // how it runs (effort, account, which projects are on) along the foot. Every setting autopilot has is on this panel.
  let { s }: { s: AppState } = $props();

  useQueue();

  const ap = $derived(autopilotView());
  const cur = $derived(s.autopilot.current && s.autopilot.current.taskId ? s.autopilot.current : null);
  const working = $derived(!!ap?.working && !!cur);
  const next = $derived(cur ? null : nextCard(s));
  const projectId = $derived(cur?.projectId ?? next?.projectId ?? null);
  const project = $derived(projectId !== null ? (s.projects.find((p) => p.id === projectId) ?? null) : null);
  const mark = $derived(project ? monogram(project.name) : null);
  const stage = $derived(cur ? stageOf(cur.step, cur.phase) : -1);
  const enabled = $derived(s.projects.filter((p) => p.enabled));

  // ---- the card -----------------------------------------------------------------------------------------------
  const pad = (n: number) => String(n).padStart(2, '0');
  const stopwatch = (ms: number) => {
    const t = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    return h ? `${h}:${pad(m)}:${pad(t % 60)}` : `${m}:${pad(t % 60)}`;
  };
  // The dial's face: how long the card has run, or until autopilot looks again.
  const face = $derived.by(() => {
    if (working && cur) return { num: stopwatch(app.now - cur.startedAt), cap: STAGES[stage] ?? 'elapsed' };
    if (cur) return { num: `${stage + 1}/${STAGES.length}`, cap: 'paused' };
    const wake = s.autopilot.nextWakeAt;
    if ((ap?.mode === 'waiting' || ap?.mode === 'idle') && wake && wake > app.now) return { num: countdownShort(wake, app.now), cap: `until ${clock(wake)}` };
    if (ap?.mode === 'off') return { num: 'Off', cap: 'autopilot' };
    return { num: '–', cap: ap?.headline.toLowerCase() ?? '' };
  });
  const kicker = $derived(working ? 'Card in hand' : cur ? 'Paused card' : next ? 'Up next' : '');
  const where = $derived(working && cur ? cur.step : cur ? `paused · ${cur.step}` : next ? 'first in This week' : '');
  const pick = $derived(cur?.pick ? cur.pick.split('/') : []);
  const tags = $derived(
    cur && working
      ? [
          ...(cur.provider ? [{ t: PROVIDER_SHORT[cur.provider], kind: `acct ${cur.provider}`, tip: 'The account it runs on' }] : []),
          ...(pick[0] ? [{ t: modelName(pick[0]), kind: 'model', tip: 'Model' }] : []),
          ...(pick[1] ? [{ t: pick[1][0].toUpperCase() + pick[1].slice(1), kind: 'effort', tip: 'Effort' }] : []),
        ]
      : [],
  );
  // Not working: why, in one line, with where to go about it.
  const reason = $derived.by(() => {
    if (working) return null;
    if (!enabled.length)
      return s.projects.length
        ? { tone: 'off', title: 'No project is on', text: 'Turn a project on and autopilot takes cards from its This week lane.', href: '#/projects', link: 'Open projects' }
        : { tone: 'off', title: 'No projects yet', text: 'Connect a git repository and its Kanban board to give autopilot work.', href: '#/projects/new', link: 'Connect a project' };
    if (cur) return { tone: 'warning', title: 'Paused on this card', text: 'It carries on from there when you resume.', href: null, link: '' };
    if (!next) return { tone: 'off', title: 'Nothing in This week', text: 'Move a card into This week on a board and autopilot picks it up.', href: '#/projects', link: 'Open projects' };
    const why = s.autopilot.reason && !['stopped', 'starting', s.autopilot.mode].includes(s.autopilot.reason) ? s.autopilot.reason : '';
    if (s.autopilot.enabled) return { tone: 'usage', title: ap?.mode === 'waiting' ? 'Waiting' : 'Waiting to start', text: why || 'It starts when the pace and the limits allow.', href: null, link: '' };
    return { tone: 'off', title: ap?.mode === 'paused' ? 'Paused' : 'Ready when you are', text: why || 'Start autopilot and it takes this card first.', href: null, link: '' };
  });

  // ---- live output: the card's run, found once per task (retried until it exists), then its lines as they stream in ----
  let runId = $state<number | null>(null);
  // The task `runId` belongs to, so a new task never shows the last one's lines.
  let runFor = 0;
  $effect(() => {
    const task = cur?.taskId ?? 0;
    const live = working;
    // A new run of the same task (a retry, the self-check) streams under an id this panel hasn't seen: look again.
    const ended = runId !== null && !!app.finished[runId];
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stale = false;
    untrack(() => {
      if (!task) {
        runId = null;
        runFor = 0;
        return;
      }
      if (runFor !== task) {
        runId = null;
        runFor = task;
      }
      if (runId !== null && !(live && ended)) return;
      const known = runId;
      let attempt = 0;
      const look = async () => {
        try {
          const list = await api.get<RunSummary[]>('/runs?limit=8&kind=task');
          if (stale) return;
          // A paused card has no running run: its latest one is the one to show.
          const hit = list.find((r) => r.taskId === task && r.status === 'running' && r.id !== known) ?? (live ? undefined : list.find((r) => r.taskId === task));
          if (hit) {
            runId = hit.id;
            return;
          }
        } catch {
          if (stale) return;
        }
        // The run row may not exist yet: ask again, a little less often each time.
        timer = setTimeout(look, Math.min(5000, 700 * 1.6 ** attempt++));
      };
      void look();
    });
    return () => {
      stale = true;
      if (timer) clearTimeout(timer);
    };
  });
  const lines = $derived(runId !== null ? (app.logs[runId] ?? []).slice(-30) : []);
  const GLYPH = { tool: '›', error: '!', info: '·', text: '' } as const;

  // ---- up next: every enabled project's This week, in the order autopilot takes them (the shared queue read) ------------
  const names = $derived(new Map(s.projects.map((p) => [p.id, p])));
  const queued = $derived(
    queue.view
      ? queue.view.projects.flatMap((qp) => {
          const p = names.get(qp.projectId);
          return p ? qp.items.filter((i) => !i.running).map((i) => ({ p, title: i.title, mark: monogram(p.name) })) : [];
        })
      : enabled.flatMap((p) => {
          const t = s.boards.find((b) => b.projectId === p.id)?.next;
          return t && !(cur && cur.projectId === p.id && t === cur.title) ? [{ p, title: t, mark: monogram(p.name) }] : [];
        }),
  );
  // Cards past the ones the queue describes still count: they are "more in the queue".
  const queueTotal = $derived(queue.view ? queue.view.projects.reduce((n, qp) => n + qp.total - qp.items.filter((i) => i.running).length, 0) : queued.length);
  const QUEUE_SHOWN = 8;

  // Output while a card runs, else what comes next; a tab picked by hand holds until autopilot starts or stops a card.
  let tabPick = $state<'output' | 'queue' | null>(null);
  $effect(() => {
    void working;
    untrack(() => (tabPick = null));
  });
  const tab = $derived(tabPick ?? (working || cur ? 'output' : 'queue'));

  const pauseLabel = $derived(working ? 'Pause after this card' : 'Pause');
  const pauseTip = $derived(working ? 'The card finishes first, then autopilot pauses' : 'Pause autopilot');
  const pauseBusy = $derived(pending.autopilot === 'pause' || pending.autopilot === 'pause-after');

  // ---- steering: a note to the running card ---------------------------------------------------------------------
  let note = $state('');
  let noteEl = $state<HTMLTextAreaElement>();
  function grow() {
    if (!noteEl) return;
    noteEl.style.height = 'auto';
    noteEl.style.height = `${Math.min(noteEl.scrollHeight, 120)}px`;
  }
  async function send() {
    if (!note.trim() || cardPending.steer) return;
    if (await steer(note)) {
      note = '';
      await tick();
      grow();
    }
  }
  function noteKey(e: KeyboardEvent) {
    // Enter sends; Shift+Enter (or an IME composing) is a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    }
  }
  const startLabel = $derived(ap?.mode === 'paused' ? 'Resume' : 'Start autopilot');
  // What a note does depends on where the card is: only a run in progress can be interrupted.
  const noteHelp = $derived.by(() => {
    if (!cur) return '';
    if (!working) return 'The card takes the note when it continues.';
    if (cur.phase === 'committing') return 'The card is being committed: it is too late for a note.';
    if (cur.phase === 'testing' || cur.phase === 'starting') return 'Nothing is running to interrupt right now: the note goes with the card’s next step.';
    return 'The note interrupts the current step and the same chat continues with it.';
  });
  // The model can be changed while the card's own provider is at work or waiting, not during the other provider's review or the commit.
  const canSwitch = $derived(!!cur?.provider && cur.phase !== 'reviewing' && cur.phase !== 'committing');
</script>

<section class="ap panel panel-flush" aria-labelledby="ap-h">
  <header class="head">
    <h2 id="ap-h" class="eyebrow">Autopilot</h2>
    {#if ap}
      <!-- How long, or until when, is on the dial below: the pill only names the state. -->
      <span class="pill tone-{ap.tone}" role="status"><StatusDot tone={ap.tone} size="sm" />{ap.headline}</span>
    {/if}
    <span class="sp"></span>
    {#if s.autopilot.enabled}
      <button type="button" class="btn btn-secondary btn-sm" aria-label={pauseLabel} aria-busy={pauseBusy || undefined} disabled={!!pending.autopilot} use:tooltip={pauseTip} onclick={() => autopilot(working ? 'pause-after' : 'pause')}>
        {#if pauseBusy}<Spinner size={14} />{:else}<Icon name="pause" size={14} />{/if}<span class="hide-phone">{pauseLabel}</span>
      </button>
    {:else}
      <button type="button" class="btn btn-primary btn-sm" aria-busy={pending.autopilot === 'start' || undefined} disabled={!enabled.length || !!pending.autopilot} onclick={() => autopilot('start')}>
        {#if pending.autopilot === 'start'}<Spinner size={14} />{:else}<Icon name="play" size={14} fill />{/if}{startLabel}
      </button>
    {/if}
    {#if ap?.stoppable}
      <StopMenu small tip={ap.working ? '' : 'Skip, take or stop the paused card'} onstopnow={() => openStatus(true)} />
    {:else}
      <button type="button" class="btn btn-ghost btn-icon btn-sm" disabled aria-label="Stop: nothing is running" use:tooltip={'Nothing to stop: no card is running'}><Icon name="stop" size={13} /></button>
    {/if}
  </header>

  <div class="hero">
    <div class="dial" role="img" aria-label={stage >= 0 ? `Stage ${stage + 1} of ${STAGES.length}, ${STAGES[stage]}; ${working ? `running for ${face.num}` : 'paused'}` : `No card in progress; ${face.num} ${face.cap}`}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        {#each STAGES as name, i (name)}
          <circle class="seg" class:done={i < stage} class:on={i === stage} class:held={i === stage && !working} cx="60" cy="60" r="50" pathLength="100" stroke-width="9" stroke-dasharray="18.3 100" transform="rotate({-87 + 72 * i} 60 60)" />
        {/each}
      </svg>
      <div class="face">
        <span class="fnum tabular" class:held={!!cur && !working}>{face.num}</span>
        <span class="fcap">{face.cap}</span>
      </div>
    </div>

    <div class="job">
      <div class="kick">
        {#if kicker}<span class="kl">{kicker}</span>{/if}
        {#if project && mark}
          <a class="pchip" href="#/projects/{project.id}" title={project.dir}><span class="mono" style="--c: {mark.color}" aria-hidden="true" use:projectIcon={project.id}>{mark.letters}</span>{project.name}</a>
        {/if}
        {#if where}<span class="where">{where}</span>{/if}
      </div>
      <div class="title" title={cur?.title ?? next?.title ?? reason?.title ?? ''}>{cur?.title ?? next?.title ?? reason?.title ?? ''}</div>
      {#if reason && (cur || next)}
        <div class="reason tone-{reason.tone}">
          <Icon name={reason.tone === 'warning' ? 'pause' : 'clock'} size={14} />
          <span class="rt"><strong>{reason.title}</strong> · {reason.text}</span>
          {#if reason.href}<a class="link" href={reason.href}>{reason.link}</a>{/if}
        </div>
      {:else if reason}
        <p class="rtext">{reason.text} {#if reason.href}<a class="link link-nav" href={reason.href}>{reason.link}</a>{/if}</p>
      {:else if tags.length || cur?.why || cur?.chatOf}
        <div class="tags">
          {#each tags as t (t.kind)}<span class="ptag {t.kind}" use:tooltip={t.tip}>{t.t}</span>{/each}
          {#if cur?.chatOf}<span class="ptag chat" title={cur.chatOf}>same chat as "{cur.chatOf}"</span>{/if}
          {#if cur?.why}<span class="why" title={cur.why}>{cur.why}</span>{/if}
        </div>
      {/if}
      {#if cur}
        <ol class="stages" aria-label="Card progress">
          {#each STAGES as name, i (name)}
            <li class:done={i < stage} class:on={i === stage} class:held={i === stage && !working} aria-current={i === stage ? 'step' : undefined}><span class="sd" aria-hidden="true"></span>{name}</li>
          {/each}
        </ol>
      {/if}
    </div>
  </div>

  {#if cur}
    <form class="steer" onsubmit={(e) => { e.preventDefault(); void send(); }}>
      {#if cur.note}
        <p class="noted">
          <Icon name="pencil" size={13} /><span class="nt" title={cur.note}>Waiting for its next step: {cur.note}</span>
          <button type="button" class="btn btn-ghost btn-xs" onclick={() => cancelNote()} disabled={cardPending.act}>Take back</button>
        </p>
      {/if}
      <div class="steer-row">
        <textarea
          bind:this={noteEl}
          bind:value={note}
          class="input"
          rows="1"
          maxlength="4000"
          placeholder={working ? 'Tell it something...' : 'Leave a note for when it continues...'}
          aria-label={working ? 'Note for the running card' : 'Note for the paused card'}
          aria-describedby="steer-help"
          readonly={cardPending.steer}
          disabled={cur.phase === 'committing'}
          oninput={grow}
          onkeydown={noteKey}
        ></textarea>
        <button type="submit" class="btn btn-secondary btn-icon" aria-label="Send note" aria-busy={cardPending.steer || undefined} disabled={!note.trim() || cardPending.steer || cur.phase === 'committing'} use:tooltip={'Send note · Enter'}>
          {#if cardPending.steer}<Spinner size={15} />{:else}<Icon name="send" size={15} />{/if}
        </button>
        {#if canSwitch && cur.provider}<ModelSwitch provider={cur.provider} pick={cur.pick} title={cur.title} />{/if}
      </div>
      <p id="steer-help" class="hint">{noteHelp}</p>
    </form>
  {/if}

  <WaitingCards {s} />

  <div class="detail">
    <div class="tabs" role="tablist" aria-label="Autopilot detail">
      <button type="button" role="tab" id="ap-tab-out" aria-controls="ap-pane" aria-selected={tab === 'output'} onclick={() => (tabPick = 'output')}>{working ? 'Live output' : 'Output'}</button>
      <button type="button" role="tab" id="ap-tab-q" aria-controls="ap-pane" aria-selected={tab === 'queue'} onclick={() => (tabPick = 'queue')}>Up next{#if queued.length}<span class="n tabular">{queueTotal}</span>{/if}</button>
      <span class="sp"></span>
      {#if tab === 'output' && runId !== null}<a class="link small" href="#/runs/{runId}">Full log <Icon name="external" size={12} /></a>{/if}
      {#if tab === 'queue' && queued.length}<a class="link small" href="#/queue">Queue <Icon name="chevron" size={12} /></a>{/if}
    </div>

    <div id="ap-pane" class="pane" role="tabpanel" aria-labelledby={tab === 'output' ? 'ap-tab-out' : 'ap-tab-q'}>
      {#if tab === 'output'}
        {#if cur}
          <!-- The newest line sits at the bottom; older ones scroll off the top. -->
          <ol class="term" aria-label="Live output" aria-live="off">
            {#each lines as l, i (i)}
              <li class="ln {l.kind}"><span class="at tabular">{l.at ? clockTight(l.at) : ''}</span><span class="g" aria-hidden="true">{GLYPH[l.kind]}</span><span class="lt">{l.line}</span></li>
            {:else}
              <li class="ln info"><span class="at tabular">{clockTight(cur.startedAt)}</span><span class="g" aria-hidden="true">·</span><span class="lt">{working ? `${cur.step}…` : `Paused · ${cur.step}`}</span></li>
            {/each}
          </ol>
        {:else}
          <div class="empty">
            <strong>Nothing running</strong>
            <span>The last card's output is in its run, under Today.</span>
          </div>
        {/if}
      {:else if queued.length}
        <ol class="queue" aria-label="Cards autopilot takes next">
          {#each queued.slice(0, QUEUE_SHOWN) as q, i (`${q.p.id}:${q.title}:${i}`)}
            <li class:first={i === 0}>
              <span class="qn tabular">{i + 1}</span>
              <span class="mono sm" style="--c: {q.mark.color}" aria-hidden="true" use:projectIcon={q.p.id}>{q.mark.letters}</span>
              <span class="qt" title={q.title}>{q.title}</span>
              <span class="qp">{q.p.name}</span>
            </li>
          {/each}
        </ol>
        {#if queueTotal > Math.min(queued.length, QUEUE_SHOWN)}<a class="link link-nav more" href="#/queue">{queueTotal - Math.min(queued.length, QUEUE_SHOWN)} more in the queue</a>{/if}
      {:else}
        <div class="empty">
          <strong>Nothing queued</strong>
          <span>{enabled.length ? 'Cards in This week on the enabled projects show here.' : 'Turn a project on to give autopilot work.'}</span>
        </div>
      {/if}
    </div>
  </div>

  <footer class="foot">
    <EffortBars />
    <RunsOnMenu />
    <span class="sp"></span>
    {#if s.projects.length}
      <a class="on" href="#/projects" use:tooltip={`${enabled.length} of ${s.projects.length} projects are on for autopilot`}>
        <span class="dots" aria-hidden="true">{#each s.projects.slice(0, 8) as p (p.id)}<span class="pd" class:lit={p.enabled}></span>{/each}</span>
        <span class="ontxt tabular" aria-hidden="true">{enabled.length}/{s.projects.length} on</span>
        <span class="sr-only">{enabled.length} of {s.projects.length} projects on</span>
      </a>
    {/if}
  </footer>
</section>

<style>
  .ap {
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow: hidden;
    container-type: inline-size;
  }
  /* A narrow panel keeps its foot on one line: the projects that are on as dots alone (the count is in the tooltip). */
  @container (max-width: 489px) {
    .ontxt {
      display: none;
    }
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 54px;
    padding: 8px 14px 8px 20px;
    box-sizing: border-box;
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
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 26px;
    min-width: 0;
    padding: 0 11px 0 9px;
    border-radius: var(--r-full);
    background: var(--surface-3);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 650;
    color: var(--ink-2);
    white-space: nowrap;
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
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: calc(12.5px * var(--fs, 1));
  }

  /* ---- the card ---- */
  .hero {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px 20px;
    padding: 14px 20px 12px;
  }
  .dial {
    position: relative;
    flex: none;
    width: 104px;
    height: 104px;
  }
  .dial svg {
    display: block;
    width: 100%;
    height: 100%;
  }
  .seg {
    fill: none;
    stroke: var(--line);
    transition: stroke var(--dur-3);
  }
  .seg.done {
    stroke: var(--good);
  }
  .seg.on {
    stroke: var(--usage);
  }
  .seg.held {
    stroke: var(--warning);
  }
  .face {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
  }
  .fnum {
    font-family: var(--font-mono);
    font-size: calc(21px * min(var(--fs, 1), 1.15));
    line-height: 1;
    font-weight: 600;
    color: var(--ink-1);
  }
  .fnum.held {
    color: var(--warning-ink);
  }
  .fcap {
    max-width: 88px;
    margin-top: 5px;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: calc(10.5px * min(var(--fs, 1), 1.15));
    font-weight: 550;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
    color: var(--ink-3);
  }
  .job {
    flex: 1 1 240px;
    min-width: 0;
    container-type: inline-size;
  }
  .kick {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    min-height: 22px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .kl {
    flex: none;
    font-size: calc(10.5px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  .pchip {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 22px;
    max-width: 50%;
    padding: 0 9px 0 3px;
    border-radius: var(--r-full);
    background: var(--surface-3);
    color: var(--ink-1);
    font-weight: 550;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pchip:hover {
    background: color-mix(in srgb, var(--ink-1) 10%, var(--surface-3));
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 17px;
    height: 17px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 8.5px;
    font-weight: 700;
  }
  .mono.sm {
    width: 20px;
    height: 20px;
    font-size: 9px;
  }
  .where {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    margin-top: 8px;
    font-size: calc(18px * var(--fs, 1));
    line-height: calc(25px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.015em;
    overflow-wrap: anywhere;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 10px;
    min-width: 0;
  }
  .ptag {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 22px;
    padding: 0 8px;
    border-radius: 6px;
    background: var(--surface-3);
    color: var(--ink-2);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 550;
    white-space: nowrap;
  }
  .ptag.acct::before,
  .ptag.model::before {
    content: '';
    width: 7px;
    height: 7px;
    border-radius: 2px;
    background: var(--limit);
  }
  .ptag.acct.codex::before {
    background: var(--series-aqua);
  }
  .ptag.acct.antigravity::before {
    background: var(--series-violet);
  }
  .ptag.model::before {
    background: var(--usage);
  }
  .ptag.chat {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .steer {
    padding: 0 20px 12px;
  }
  .steer-row {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .steer textarea.input {
    flex: 1;
    min-width: 0;
    min-height: 40px;
    max-height: 120px;
    resize: none;
    padding: 9px 12px;
  }
  .steer .hint {
    margin-top: 6px;
    font-size: calc(12px * var(--fs, 1));
  }
  .noted {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    margin-bottom: 8px;
    padding: 5px 6px 5px 10px;
    border-radius: var(--r-md);
    background: var(--surface-3);
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-2);
  }
  .noted :global(svg) {
    flex: none;
    color: var(--ink-3);
  }
  .nt {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .why {
    flex: 1 1 120px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .reason {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 10px;
    padding: 7px 10px;
    border-radius: var(--r-md);
    background: var(--surface-3);
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-2);
  }
  .reason :global(svg) {
    flex: none;
    color: var(--ink-3);
  }
  .reason.tone-usage {
    background: var(--usage-wash);
  }
  .reason.tone-usage :global(svg),
  .reason.tone-usage strong {
    color: var(--usage-ink);
  }
  .reason.tone-warning {
    background: var(--warning-wash);
  }
  .reason.tone-warning :global(svg),
  .reason.tone-warning strong {
    color: var(--warning-ink);
  }
  .rt {
    flex: 1;
    min-width: 0;
  }
  .reason strong {
    font-weight: 650;
    color: var(--ink-1);
  }
  .reason .link {
    flex: none;
    font-size: calc(12.5px * var(--fs, 1));
  }
  .rtext {
    margin-top: 6px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .stages {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    margin: 12px 0 0;
    padding: 0;
    list-style: none;
    font-size: calc(11.5px * var(--fs, 1));
    color: var(--ink-3);
  }
  /* Too narrow for the five names on one line: the dial's segments and its caption carry the stage instead. */
  @container (max-width: 339px) {
    .stages {
      display: none;
    }
  }
  .stages li {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }
  .stages li.done,
  .stages li.on {
    color: var(--ink-1);
  }
  .stages li.on {
    font-weight: 650;
  }
  .sd {
    width: 7px;
    height: 7px;
    box-sizing: border-box;
    border-radius: 50%;
    border: 1.5px solid var(--line-strong);
  }
  .done .sd {
    border: 0;
    background: var(--good);
  }
  .on .sd {
    border: 0;
    background: var(--usage);
    box-shadow: 0 0 0 3px var(--usage-wash);
  }
  .on.held .sd {
    background: var(--warning);
    box-shadow: 0 0 0 3px var(--warning-wash);
  }

  /* ---- output and up next: one box of one height, whichever it shows ---- */
  .detail {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0 20px 14px;
  }
  .tabs {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-bottom: 8px;
  }
  [role='tab'] {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 0 12px;
    border-radius: var(--r-sm);
    color: var(--ink-3);
    font-size: calc(12.5px * var(--fs, 1));
    font-weight: 500;
    transition: background-color var(--dur-2), color var(--dur-2);
  }
  [role='tab']:hover {
    color: var(--ink-1);
  }
  [role='tab'][aria-selected='true'] {
    background: var(--surface-3);
    color: var(--ink-1);
    font-weight: 600;
  }
  .n {
    color: var(--ink-3);
    font-weight: 500;
  }
  .pane {
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    min-height: 96px;
  }
  .term {
    flex: 1 1 0;
    min-height: 0;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    gap: 2px;
    margin: 0;
    padding: 12px 14px;
    list-style: none;
    overflow: hidden;
    background: var(--surface-2);
    border: 1px solid var(--line-subtle);
    border-radius: var(--r-lg);
    font-family: var(--font-mono);
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
  }
  .ln {
    flex: none;
    display: flex;
    gap: 10px;
    min-width: 0;
    white-space: nowrap;
    color: var(--ink-2);
  }
  .ln:last-child {
    color: var(--ink-1);
  }
  .at {
    flex: none;
    min-width: 5ch;
    color: var(--ink-4);
  }
  .g {
    flex: none;
    width: 1ch;
    color: var(--ink-3);
  }
  .ln.tool .g {
    color: var(--usage-ink);
  }
  .ln.error,
  .ln.error .g {
    color: var(--critical-ink);
  }
  .ln.info {
    color: var(--ink-3);
  }
  .lt {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .empty {
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 16px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-lg);
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-3);
    text-align: center;
  }
  .empty strong {
    color: var(--ink-1);
    font-weight: 600;
  }
  .queue {
    flex: 1 1 0;
    min-height: 0;
    margin: 0;
    padding: 0;
    list-style: none;
    overflow: hidden;
  }
  .queue li {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 36px;
  }
  /* A rail through the numbers, from the first to the last. */
  .queue li::before {
    content: '';
    position: absolute;
    left: 11px;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--line);
  }
  .queue li:first-child::before {
    top: 50%;
  }
  .queue li:last-child::before {
    bottom: 50%;
  }
  .queue li:only-child::before {
    display: none;
  }
  .qn {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--surface-3);
    color: var(--ink-2);
    box-shadow: 0 0 0 3px var(--surface-1);
    font-size: calc(11px * min(var(--fs, 1), 1.15));
    font-weight: 700;
  }
  .first .qn {
    background: var(--usage-solid);
    color: #fff;
  }
  .qt {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .first .qt {
    color: var(--ink-1);
    font-weight: 600;
  }
  .qp {
    flex: none;
    max-width: 30%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(11.5px * var(--fs, 1));
    color: var(--ink-3);
  }
  .more {
    margin-top: 6px;
    font-size: calc(12.5px * var(--fs, 1));
  }

  /* ---- how it runs ---- */
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
    min-height: 52px;
    padding: 8px 16px 8px 20px;
    box-sizing: border-box;
    border-top: 1px solid var(--line-subtle);
    border-radius: 0 0 16px 16px;
    background: var(--surface-2);
  }
  .on {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-2);
    white-space: nowrap;
  }
  .on:hover {
    color: var(--ink-1);
  }
  .dots {
    display: inline-flex;
    gap: 3px;
  }
  .pd {
    width: 8px;
    height: 8px;
    box-sizing: border-box;
    border-radius: 50%;
    border: 1.5px solid var(--line-strong);
  }
  .pd.lit {
    border: 0;
    background: var(--good);
  }
  @media (max-width: 767.98px) {
    .head {
      padding-left: 16px;
    }
    .hide-phone {
      display: none;
    }
    .hero {
      padding: 14px 16px 12px;
    }
    .dial {
      width: 96px;
      height: 96px;
    }
    /* The panel is as tall as what it holds: nothing to share out, so nothing grows or shrinks. */
    .detail {
      flex: none;
      padding: 0 16px 14px;
    }
    .pane {
      flex: none;
      min-height: 120px;
    }
    .empty {
      flex: none;
      min-height: 120px;
      box-sizing: border-box;
    }
    .term,
    .queue {
      flex: none;
      max-height: 230px;
    }
    .foot {
      padding: 8px 16px;
      border-radius: 0 0 14px 14px;
    }
  }
  @media (forced-colors: active) {
    .seg.on,
    .seg.held {
      stroke: Highlight;
    }
    .seg.done {
      stroke: CanvasText;
    }
  }
</style>
