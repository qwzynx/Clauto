<script lang="ts">
  import { untrack } from 'svelte';
  import type { RunSummary, RunTask } from '../../../shared/types.ts';
  import { limitsFor } from '../../../shared/limits.ts';
  import { api, ApiError } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { copyText } from '../lib/clipboard.ts';
  import { ago, dateTime, duration, pct, range } from '../lib/format.ts';
  import { pending, stopRun } from '../lib/actions.ts';
  import PageHeader from '../ui/PageHeader.svelte';
  import StatusBadge from '../ui/StatusBadge.svelte';
  import Panel from '../ui/Panel.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import RouteSkeleton from '../ui/RouteSkeleton.svelte';
  import LogView from '../ui/LogView.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import CopyButton from '../ui/CopyButton.svelte';
  import Icon from '../components/Icon.svelte';
  import RunStatus from '../components/runs/RunStatus.svelte';
  import EstimateBar from '../components/EstimateBar.svelte';
  import RunSection from '../components/runs/RunSection.svelte';
  import { fitOf } from '../components/runs/fit.ts';
  import { parseLog } from '../components/runs/parseLog.ts';
  import { followUp } from '../components/runs/nav.ts';

  let { id }: { id: number } = $props();
  type Detail = RunSummary & { log: string; tokens: Record<string, number> | null; appended: string };

  let run = $state<Detail | null>(null);
  let error = $state('');
  let notFound = $state(false);
  let loading = $state(true);
  // How many of the run's log lines (counted from its start) had already arrived when the stored log was fetched
  // (they are in it). app.logs[id] drops its oldest lines when it grows long, so a plain array index would drift.
  let liveBase = 0;
  const received = () => (app.logBase[id] ?? 0) + (app.logs[id]?.length ?? 0);
  let seq = 0;

  async function load() {
    const my = ++seq;
    loading = true;
    error = '';
    notFound = false;
    try {
      const base = received();
      const r = await api.get<Detail>(`/runs/${id}`);
      if (my !== seq) return;
      run = r;
      liveBase = base;
    } catch (e) {
      if (my !== seq) return;
      if (e instanceof ApiError && e.status === 404) notFound = true;
      else error = e instanceof Error ? e.message : 'Request failed';
    } finally {
      if (my === seq) loading = false;
    }
  }
  $effect(() => {
    void id;
    untrack(() => {
      run = null;
      load();
    });
  });
  // The run finished: show its final status right away, then fetch the stored log and numbers.
  $effect(() => {
    const f = app.finished[id];
    if (!f) return;
    untrack(() => {
      if (run) run = { ...run, ...f };
      load();
    });
  });

  // A card's run: the card, and the chat it belongs to.
  let task = $state<RunTask | null>(null);
  let taskSeq = 0;
  $effect(() => {
    const rid = id;
    const isTask = run?.kind === 'task';
    void run?.status;
    untrack(() => {
      const my = ++taskSeq;
      if (!isTask) {
        task = null;
        return;
      }
      api.get<RunTask | null>(`/runs/${rid}/task`)
        .then((t) => {
          if (my === taskSeq) task = t;
        })
        .catch(() => {
          if (my === taskSeq) task = null;
        });
    });
  });
  // Pushing happens on the project page, where the branch can be reviewed first.
  const pushable = $derived(!!task?.branch && ['testing', 'done'].includes(task.state.toLowerCase()) && !!run?.projectId);

  const running = $derived(run?.status === 'running');
  const lines = $derived(
    run ? (running ? [...parseLog(run.log), ...(app.logs[id] ?? []).slice(Math.max(0, liveBase - (app.logBase[id] ?? 0)))] : parseLog(run.log)) : [],
  );
  const fit = $derived(run ? fitOf(run) : null);
  const project = $derived(run?.projectId ? app.state?.projects.find((p) => p.id === run!.projectId)?.name : undefined);
  const projectHref = $derived(run?.projectId ? `#/projects/${run.projectId}` : null);
  const api$ = $derived(run ? app.state?.providerUsage[run.provider]?.source === 'api' : false);
  // The bar shows usage *now*, so it only reads true for a run that is fresh.
  const barUsage = $derived(run && (running || Date.now() - run.startedAt < 30 * 60_000) ? app.state?.providerUsage[run.provider] : undefined);
  const tokens = $derived(
    run?.tokens
      ? Object.entries(run.tokens)
          .filter(([, v]) => v)
          .map(([k, v]) => `${v.toLocaleString()} ${k.replace(/_/g, ' ')}`)
      : [],
  );

  async function copyPrompt() {
    if (!run) return;
    if (await copyText(run.prompt)) toast('info', 'Prompt copied');
    else toast('error', "Couldn't copy", 'Your browser blocked clipboard access.');
  }
</script>

<PageHeader title="Run #{id}" back={{ href: '#/history?view=runs', label: 'Runs' }}>
  {#snippet actions()}
    {#if run}
      <StatusBadge status={run.status} />
      <span class="tag">{run.kind}</span>
      <span class="gap" aria-hidden="true"></span>
      <button type="button" class="btn btn-secondary btn-sm" onclick={copyPrompt}><Icon name="copy" size={14} />Copy prompt</button>
      {#if run.kind === 'prompt' && !running}
        <button type="button" class="btn btn-secondary btn-sm" onclick={() => followUp(run!.id)}><Icon name="arrow" size={14} />Follow up</button>
      {/if}
      {#if run.kind === 'task' && !running && pushable}
        <a class="btn btn-secondary btn-sm" href="#/projects/{run.projectId}"><Icon name="git-merge" size={14} />Follow up in Review & push</a>
      {/if}
      {#if running}
        <button type="button" class="btn btn-danger btn-sm" disabled={pending.runs[id]} aria-busy={pending.runs[id] || undefined} onclick={() => stopRun(id)}>
          {#if pending.runs[id]}<Spinner size={14} />{:else}<Icon name="stop" size={14} />{/if}Stop
        </button>
      {/if}
    {/if}
  {/snippet}
</PageHeader>

{#if notFound}
  <Panel>
    <ErrorState icon="search" title="Run #{id} not found" description="It may have been deleted, or the link is wrong.">
      {#snippet action()}<a class="btn btn-sm" href="#/history?view=runs">Back to runs</a>{/snippet}
    </ErrorState>
  </Panel>
{:else if error && !run}
  <Panel><ErrorState title="Couldn't load run #{id}" description={error} onretry={load} retrying={loading} /></Panel>
{:else if !run}
  <RouteSkeleton route="run" />
{:else}
  <div class="stack">
    <Panel label="Run facts">
      <dl class="facts">
        <div><dt>Provider</dt><dd>{run.provider === 'codex' ? 'Codex (ChatGPT)' : run.provider === 'antigravity' ? 'Antigravity' : 'Claude'}</dd></div>
        <div><dt>Model</dt><dd>{run.model}</dd></div>
        <div><dt>Effort</dt><dd>{run.effort}</dd></div>
        {#if run.provider === 'codex' || run.provider === 'antigravity'}
          <div><dt>Used</dt><dd class="tabular">{run.tokens ? ((run.tokens.input ?? 0) + (run.tokens.output ?? 0) + (run.tokens.cacheRead ?? 0)).toLocaleString() : '–'}<span class="sub"> tokens</span></dd></div>
        {:else}
        <div><dt>Used</dt><dd class="tabular">{running ? '–' : pct(run.actualWindow, 2)}<span class="sub"> of 5h</span></dd></div>
        <div>
          <dt>Estimated</dt>
          <dd class="tabular">
            {run.estimate?.window ? range(run.estimate.window.lo, run.estimate.window.hi) : '–'}
            {#if fit}<span class="fit" class:ok={fit.ok} title={fit.text}><span aria-hidden="true">{fit.glyph}</span><span class="sr-only">{fit.text}</span></span>{/if}
          </dd>
        </div>
        {/if}
      </dl>
      {#if run.provider === 'claude' && (run.estimate || run.actualWindow !== null)}
        <div class="bar"><EstimateBar estimate={run.estimate} usage={barUsage} actual={run.actualWindow} budget={app.state ? limitsFor(app.state.settings, run.provider).windowBudgetPct : undefined} /></div>
      {/if}
      <div class="info tabular">
        <span><span class="k">Started</span> {dateTime(run.startedAt)}</span>
        <span><span class="k">{running ? 'Running for' : 'Took'}</span> {running ? duration(app.now - run.startedAt) : run.endedAt ? duration(run.endedAt - run.startedAt) : '–'}</span>
        {#if run.costUnits}<span>{api$ ? `$${run.costUnits.toFixed(3)}` : `${run.costUnits.toFixed(3)} cost units`}</span>{/if}
        {#if project}<span><span class="k">Project</span> {#if projectHref}<a class="link" href={projectHref}>{project}</a>{:else}{project}{/if}</span>{/if}
      </div>
      {#if run.sessionId}
        <div class="info chat-id"><span class="k">Chat id</span><code class="sid">{run.sessionId}</code><CopyButton text={run.sessionId} label="Copy chat id" size="xs" /></div>
      {/if}
      {#if tokens.length}
        <div class="info tabular"><span class="k">Tokens</span> {#each tokens as t, i (t)}<span>{t}</span>{/each}</div>
      {/if}
    </Panel>

    {#if task}
      <Panel label="Card">
        <div class="card-t">
          <strong class="card-title">{task.title}</strong>
          <span class="tag">{task.state}</span>
          {#if task.round > 1}<span class="tag">Round {task.round}</span>{/if}
        </div>
        <div class="info">
          {#if task.branch}<span><span class="k">Branch</span> <code class="sid">{task.branch}</code></span>{/if}
          {#if projectHref && project}<span><span class="k">Project</span> <a class="link" href={projectHref}>{project}</a></span>{/if}
        </div>
        {#if task.chatOf}<p class="hint">Continues the chat of "{task.chatOf.title}".</p>{/if}
        {#if task.chat.length > 1}
          <h3 class="chat-h">This chat</h3>
          <ul class="chat" aria-label="Runs of this chat">
            {#each task.chat as c (c.runId)}
              <li class:cur={c.runId === id}>
                <RunStatus status={c.status} size={14} />
                {#if c.runId === id}<span class="ct" aria-current="true">{c.title} <span class="k">· this run</span></span>{:else}<a class="ct link" href="#/runs/{c.runId}">{c.title}</a>{/if}
                <span class="when k tabular">{ago(c.startedAt, app.now)}</span>
              </li>
            {/each}
          </ul>
        {/if}
      </Panel>
    {/if}

    <RunSection title="Prompt" copy={run.prompt} copyLabel="Copy prompt">
      <pre class="txt mono">{run.prompt}</pre>
      <p class="hint">Sent unchanged.</p>
    </RunSection>

    {#if run.appended}
      <RunSection title="Appended instructions" copy={run.appended}>
        <pre class="txt mono dim">{run.appended}</pre>
      </RunSection>
    {/if}

    {#if run.resultText}
      <RunSection title="Result" copy={run.resultText}>
        <div class="txt prose">{run.resultText}</div>
      </RunSection>
    {/if}

    {#if run.error}
      <RunSection title="Error" tone="alert-critical" copy={run.error}>
        <pre class="txt mono err">{run.error}</pre>
      </RunSection>
    {/if}

    <RunSection title="Log" copy={() => lines.map((l) => (l.kind === 'text' ? l.line : `[${l.kind}] ${l.line}`)).join('\n')} copyLabel="Copy log">
      {#snippet meta()}{#if running}<span class="tag tag-usage">live</span>{/if}{/snippet}
      <LogView {lines} {running} label="Log of run {id}" empty="(empty)" maxHeight="60dvh" toolbar={false} />
    </RunSection>
  </div>
{/if}

<style>
  .stack {
    display: grid;
    gap: 16px;
    min-width: 0;
  }
  .gap {
    flex: 1 1 0;
  }
  .facts {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 16px;
  }
  .facts dt {
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .facts dd {
    margin-top: 4px;
    font-size: calc(16px * var(--fs, 1));
    line-height: calc(22px * var(--fs, 1));
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .sub {
    margin-left: 4px;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 400;
    color: var(--ink-3);
  }
  .fit {
    margin-left: 4px;
    font-size: calc(14px * var(--fs, 1));
    font-weight: 500;
    color: var(--ink-3);
  }
  .fit.ok {
    color: var(--good-ink);
  }
  .bar {
    margin-top: 18px;
    padding-top: 16px;
    border-top: 1px solid var(--line-subtle);
  }
  .info {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 14px;
    margin-top: 12px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    color: var(--ink-2);
  }
  .bar + .info {
    margin-top: 14px;
  }
  .k {
    color: var(--ink-3);
  }
  .txt {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .mono {
    font-family: var(--font-mono);
    font-size: calc(13px * var(--fs, 1));
    line-height: 1.6;
  }
  .dim {
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-2);
  }
  .err {
    color: var(--critical-ink);
  }
  .prose {
    font-size: calc(14px * var(--fs, 1));
    line-height: 1.6;
    max-width: 75ch;
  }
  .hint {
    margin-top: 8px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
.card-t {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
  }
  .card-title {
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: calc(15px * var(--fs, 1));
  }
  .sid {
    font-family: var(--font-mono);
    font-size: calc(12.5px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .chat-id {
    align-items: center;
    gap: 6px;
  }
  .chat-h {
    margin-top: 16px;
    font-size: calc(11px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .chat {
    margin: 6px 0 0;
    padding: 0;
    list-style: none;
  }
  .chat li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 34px;
    border-top: 1px solid var(--line-subtle);
    font-size: calc(13px * var(--fs, 1));
  }
  .chat li.cur {
    font-weight: 600;
  }
  .chat .ct {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .when {
    flex: none;
  }
  @media (max-width: 767.98px) {
    .facts {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px 16px;
    }
  }
</style>
