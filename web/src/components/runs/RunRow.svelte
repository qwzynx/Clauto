<script lang="ts">
  import type { RunSummary } from '../../../../shared/types.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { ago, duration, pct, range } from '../../lib/format.ts';
  import RunStatus from './RunStatus.svelte';
  import { fitOf, firstLine } from './fit.ts';
  import { liveLine } from './liveLine.ts';

  // Phone and tablet: a two-line row. Running rows tick their elapsed time and show the last log line.
  let { run: r }: { run: RunSummary } = $props();
  const running = $derived(r.status === 'running');
  const fit = $derived(fitOf(r));
  const tail = $derived(running ? liveLine(r.id) : '');
</script>

<a class="row row-interactive run" href="#/runs/{r.id}" aria-label="Run {r.id}: {firstLine(r.prompt)}">
  <RunStatus status={r.status} />
  <span class="mid">
    <span class="row-title">{firstLine(r.prompt)}</span>
    <span class="row-meta">
      {r.provider === 'codex' ? 'Codex' : r.provider === 'antigravity' ? 'Antigravity' : 'Claude'} · {r.model} · {r.effort} · {r.kind} ·
      {#if running}<span class="tabular live">{duration(app.now - r.startedAt)}</span>{:else}{ago(r.startedAt, app.now)}{/if}
      {#if r.status === 'error' || r.status === 'killed'}<span class:bad={r.status === 'error'}> · {r.status}</span>{/if}
    </span>
    {#if tail}<span class="row-meta tail" title={tail}>{tail}</span>{/if}
  </span>
  <span class="end tabular">
    {#if !running}
      <span class="used">{pct(r.actualWindow, 2)}{#if fit}<span class="fit" class:ok={fit.ok} title={fit.text}><span aria-hidden="true">{fit.glyph}</span><span class="sr-only">{fit.text}</span></span>{/if}</span>
    {/if}
    {#if r.estimate?.window}<span class="row-meta">est {range(r.estimate.window.lo, r.estimate.window.hi)}</span>{/if}
  </span>
</a>

<style>
  .run {
    align-items: start;
    padding-block: 12px;
  }
  .run > :global(:first-child) {
    margin-top: 2px;
  }
  .mid {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .tail {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: calc(11.5px * var(--fs, 1));
  }
  .live {
    color: var(--usage-ink);
  }
  .bad {
    color: var(--critical-ink);
  }
  .end {
    display: grid;
    justify-items: end;
    gap: 2px;
    text-align: right;
    white-space: nowrap;
  }
  .used {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
  }
  .fit {
    margin-left: 4px;
    font-weight: 500;
    color: var(--ink-3);
  }
  .fit.ok {
    color: var(--good-ink);
  }
</style>
