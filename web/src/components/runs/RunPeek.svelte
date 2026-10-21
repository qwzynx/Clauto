<script lang="ts">
  import { untrack } from 'svelte';
  import type { RunSummary } from '../../../../shared/types.ts';
  import { PROVIDER_SHORT } from '../../../../shared/types.ts';
  import Panel from '../../ui/Panel.svelte';
  import Gauge from '../../ui/Gauge.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import CopyButton from '../../ui/CopyButton.svelte';
  import Icon from '../Icon.svelte';
  import RunStatus from './RunStatus.svelte';
  import { fitOf, firstLine } from './fit.ts';
  import { api } from '../../lib/api.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { dateTime, duration, pct, range } from '../../lib/format.ts';

  // The run picked in the History table, beside it: what it was, what it used against its estimate, how it ended.
  // `run` is the row's copy (shown at once); the result text comes with the full run.
  let { run }: { run: RunSummary } = $props();

  let result = $state<string | null>(null);
  let loaded = $state(false);
  let seq = 0;
  $effect(() => {
    const id = run.id;
    const ended = run.status !== 'running';
    void ended;
    untrack(() => {
      const mine = ++seq;
      loaded = false;
      result = null;
      api.get<RunSummary>(`/runs/${id}`)
        .then((r) => { if (mine === seq) { result = r.resultText ?? r.error ?? null; loaded = true; } })
        .catch(() => { if (mine === seq) loaded = true; });
    });
  });

  const project = $derived(run.projectId !== null ? app.state?.projects.find((p) => p.id === run.projectId)?.name ?? null : null);
  const fit = $derived(fitOf(run));
  const w = $derived(run.estimate?.window ?? null);
  const running = $derived(run.status === 'running');
  const STATUS: Record<RunSummary['status'], string> = { running: 'Running', done: 'Finished', error: 'Failed', killed: 'Stopped' };
  const statusText = $derived(
    `${STATUS[run.status]}${run.endedAt ? ` after ${duration(run.endedAt - run.startedAt)}` : running ? ` · ${duration(app.now - run.startedAt)}` : ''}`,
  );
  const kindName = $derived(run.kind === 'prompt' ? 'Prompt' : run.kind === 'task' ? 'Task' : run.kind === 'ideas' ? 'Ideas' : run.kind === 'branch' ? 'Branch' : run.kind);
  // The estimate band and the actual on one scale, a little past the larger of them.
  const scale = $derived(Math.max(1, (w?.hi ?? 0), run.actualWindow ?? 0) * 1.2);
  const at = (v: number) => `${Math.min(100, (v / scale) * 100).toFixed(1)}%`;
</script>

<Panel as="aside" class="peek" label="Run {run.id}">
  <header class="head">
    <div class="k">{[kindName, project, dateTime(run.startedAt)].filter(Boolean).join(' · ')}</div>
    <h2 class="t clamp-3" title={firstLine(run.prompt)}>{firstLine(run.prompt)}</h2>
    <div class="st"><RunStatus status={run.status} size={14} /><span class="tabular">{statusText}</span></div>
  </header>

  <div class="use">
    <Gauge size="lg" label="5-hour window" value={running ? null : run.actualWindow} sub="of window" />
    <dl class="nums">
      <div><dt>Estimated</dt><dd class="tabular">{w ? range(w.lo, w.hi) : '—'}</dd></div>
      <div><dt>Used</dt><dd class="tabular">{running ? 'running…' : pct(run.actualWindow, 2)}</dd></div>
      <div><dt>Week</dt><dd class="tabular">{running ? '—' : pct(run.actualWeek, 2)}</dd></div>
      {#if w && !running && run.actualWindow !== null}
        <div class="bar" aria-hidden="true">
          <span class="band" style="left: {at(w.lo)}; width: calc({at(w.hi)} - {at(w.lo)})"></span>
          <span class="tick" style="left: {at(run.actualWindow)}"></span>
        </div>
      {/if}
      {#if fit}<div class="fit" class:ok={fit.ok}><dt class="sr-only">Versus estimate</dt><dd>{fit.text}</dd></div>{/if}
    </dl>
  </div>

  <dl class="facts">
    <div><dt>Model</dt><dd>{PROVIDER_SHORT[run.provider]} · {run.model} · {run.effort}</dd></div>
    {#if run.preset}<div><dt>Level</dt><dd>{run.preset}</dd></div>{/if}
    <div><dt>Started</dt><dd class="tabular">{dateTime(run.startedAt)}</dd></div>
  </dl>

  <section class="res" aria-label="Result">
    <div class="res-h">{run.status === 'error' ? 'Error' : 'Result'}</div>
    {#if !loaded}
      <div class="res-sk"><Skeleton h={12} /><Skeleton h={12} w="85%" /><Skeleton h={12} w="60%" /></div>
    {:else if result}
      <p class="res-t" class:bad={run.status === 'error'}>{result}</p>
    {:else}
      <p class="res-t none">{running ? 'Still running.' : 'No result text.'}</p>
    {/if}
  </section>

  <div class="acts">
    <a class="btn btn-secondary btn-sm" href="#/runs/{run.id}">Open the full run <Icon name="arrow" size={14} /></a>
    <CopyButton text={run.prompt} label="Copy the prompt" />
  </div>
</Panel>

<style>
  :global(.peek) {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  .k {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
  .t {
    margin-top: 4px;
    font-size: calc(16px * var(--fs, 1));
    line-height: calc(22px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }
  .clamp-3 {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  .st {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-top: 8px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .use {
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 14px 0;
    border-block: 1px solid var(--line-subtle);
  }
  .nums {
    flex: 1;
    display: grid;
    gap: 6px;
    min-width: 0;
    font-size: calc(13px * var(--fs, 1));
  }
  .nums > div {
    display: flex;
    justify-content: space-between;
    gap: 10px;
  }
  .nums dt {
    color: var(--ink-3);
  }
  .bar {
    position: relative;
    height: 6px;
    margin-top: 4px;
    border-radius: 3px;
    background: var(--usage-track);
  }
  .band {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 3px;
    background: var(--hatch);
    opacity: 0.7;
  }
  .tick {
    position: absolute;
    top: -3px;
    width: 3px;
    height: 12px;
    margin-left: -1px;
    border-radius: 2px;
    background: var(--ink-1);
  }
  .fit dd {
    color: var(--warning-ink);
  }
  .fit.ok dd {
    color: var(--good-ink);
  }
  .facts {
    display: grid;
    font-size: calc(13px * var(--fs, 1));
  }
  .facts > div {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    padding: 8px 0;
    border-top: 1px solid var(--line-subtle);
  }
  .facts > div:first-child {
    border-top: 0;
    padding-top: 0;
  }
  .facts dt {
    color: var(--ink-3);
  }
  .facts dd {
    min-width: 0;
    text-align: right;
    overflow-wrap: anywhere;
  }
  .res-h {
    margin-bottom: 6px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .res-sk {
    display: grid;
    gap: 8px;
    padding: 12px 14px;
  }
  .res-t {
    max-height: calc(220px * min(var(--fs, 1), 1.25));
    overflow: auto;
    padding: 12px 14px;
    border: 1px solid var(--line-subtle);
    border-radius: var(--r-md);
    background: var(--surface-2);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--ink-2);
  }
  .res-t.bad {
    color: var(--critical-ink);
  }
  .res-t.none {
    color: var(--ink-3);
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
</style>
