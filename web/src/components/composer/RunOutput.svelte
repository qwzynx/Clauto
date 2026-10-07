<script lang="ts">
  import type { RunSummary } from '../../../../shared/types.ts';
  import type { LogLine } from '../../lib/store.svelte.ts';
  import LogView from '../../ui/LogView.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import Icon from '../Icon.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { duration, elapsed } from '../../lib/format.ts';

  // The prompt run's live output: status, elapsed, Follow up, Details, close, and the streamed log.
  let {
    runId,
    startedAt,
    logs,
    done,
    onfollowup,
    onclose,
    maxHeight = '320px',
  }: { runId: number; startedAt: number | null; logs: LogLine[]; done: RunSummary | null; onfollowup: () => void; onclose: () => void; maxHeight?: string } = $props();

  const running = $derived(!done);
  const tone = $derived(running ? 'working' : done?.status === 'done' ? 'good' : 'critical');
  const status = $derived(running ? (logs.length ? 'running…' : 'Waiting for output…') : done!.status);
  const time = $derived(
    done ? (done.endedAt ? duration(done.endedAt - done.startedAt) : '') : startedAt ? elapsed(startedAt, app.now) : '',
  );
  const result = $derived(done?.resultText && !logs.some((l) => l.kind === 'text') ? done.resultText : null);
</script>

<section class="ro appear" aria-label="Run #{runId} output">
  <header class="rh">
    <StatusDot {tone} size="md" />
    <span class="rid">Run #{runId}</span>
    <span class="rs">{status}</span>
    {#if time}<span class="rt tabular">· {time}</span>{/if}
    <div class="ra">
      {#if done && done.status === 'done'}<button type="button" class="btn btn-ghost btn-sm" onclick={onfollowup}>Follow up</button>{/if}
      <a href="#/runs/{runId}" class="btn btn-ghost btn-sm">Details</a>
      <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Close output" onclick={onclose}><Icon name="close" size={16} /></button>
    </div>
  </header>
  <LogView lines={logs} {running} resultText={result} {maxHeight} empty="Waiting for output…" label="Run #{runId} output" />
  <span class="sr-only" aria-live="polite">{done ? `Run ${runId} ${done.status}` : ''}</span>
</section>

<style>
  .ro {
    grid-column: 1 / -1;
    min-width: 0;
  }
  .rh {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    min-height: 32px;
    margin-bottom: 8px;
    min-width: 0;
  }
  .rid {
    font-size: calc(14px * var(--fs, 1));
    font-weight: 600;
  }
  .rs,
  .rt {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .ra {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-left: auto;
  }
</style>
