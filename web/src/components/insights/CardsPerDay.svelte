<script lang="ts">
  import InsightPanel from './InsightPanel.svelte';
  import { app, simple } from '../../lib/store.svelte.ts';
  import { weekdayShort } from '../../lib/format.ts';

  // The cards that moved on each of the last seven days: done, to Testing, blocked, stacked.
  let { box = false }: { box?: boolean } = $props();
  const s = $derived(app.state!);

  const cards = $derived.by(() => {
    const ds = s.stats.tasksPerDay.slice(-7);
    const top = Math.max(1, ...ds.map((d) => d.done + d.testing + d.blocked));
    const h = (n: number) => `${((n / top) * 100).toFixed(1)}%`;
    return {
      days: ds.map((d) => ({ day: weekdayShort(new Date(`${d.day}T12:00:00`).getTime()), done: h(d.done), testing: h(d.testing), blocked: h(d.blocked), tip: `${d.done} done, ${d.testing} to testing, ${d.blocked} blocked` })),
      done: ds.reduce((n, d) => n + d.done, 0),
      testing: ds.reduce((n, d) => n + d.testing, 0),
      blocked: ds.reduce((n, d) => n + d.blocked, 0),
      none: ds.every((d) => !d.done && !d.testing && !d.blocked),
    };
  });
</script>

<InsightPanel title="Cards per day" sub="the last 7 days" subInline {box}>
  <div class="stack" class:fill={box} class:quiet={cards.none} role="img" aria-label="Last 7 days: {cards.done} done, {cards.testing} to testing, {cards.blocked} blocked">
    {#each cards.days as d, i (i)}
      <span class="scol" title={d.tip}>
        <span class="sg done" style="height: {d.done}"></span>
        <span class="sg testing" style="height: {d.testing}"></span>
        <span class="sg blocked" style="height: {d.blocked}"></span>
      </span>
    {/each}
    {#if cards.none}<span class="none-note">{simple() ? 'No cards moved in the last 7 days.' : 'No cards moved by autopilot in the last 7 days.'}</span>{/if}
  </div>
  <div class="xax" aria-hidden="true">{#each cards.days as d, i (i)}<span>{d.day}</span>{/each}</div>
  <div class="legend">
    <span><span class="sw done"></span>Done ({cards.done})</span>
    <span><span class="sw testing"></span>Testing ({cards.testing})</span>
    <span><span class="sw blocked"></span>Blocked ({cards.blocked})</span>
  </div>
</InsightPanel>

<style>
  .stack {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: 14px;
    height: 180px;
    margin-top: 16px;
    border-bottom: 1px solid var(--line);
  }
  .stack.fill {
    flex: 1 1 auto;
    height: auto;
    min-height: 70px;
    margin-top: 10px;
  }
  .none-note {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    text-align: center;
    font-size: calc(13px * var(--fs));
    color: var(--ink-3);
  }
  .scol {
    flex: 1;
    display: flex;
    flex-direction: column-reverse;
    gap: 2px;
    height: 100%;
  }
  .sg {
    border-radius: 4px;
  }
  .sg.done,
  .sw.done { background: var(--good); }
  .sg.testing,
  .sw.testing { background: var(--warning); }
  .sg.blocked,
  .sw.blocked { background: var(--critical); }
  .xax {
    display: flex;
    gap: 14px;
    margin-top: 8px;
    font-size: calc(11.5px * var(--fs));
    color: var(--ink-3);
  }
  .xax span {
    flex: 1;
    text-align: center;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    margin-top: 12px;
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-2);
  }
  .legend > span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .sw {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 3px;
  }
</style>
