<script lang="ts">
  import { fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import type { RunSummary } from '../../../../shared/types.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { dur, fadeDur } from '../../lib/motion.svelte.ts';
  import { ago, dateTime, duration, pct, range } from '../../lib/format.ts';
  import { go } from '../../lib/router.svelte.ts';
  import RunStatus from './RunStatus.svelte';
  import { fitOf, firstLine } from './fit.ts';
  import { liveLine } from './liveLine.ts';

  // Desktop (≥1024): one table. The whole row opens the run; the prompt cell holds the real link.
  // `still`: the whole list is being swapped (a filter, a longer page): its rows don't animate one by one.
  let { runs, still = false }: { runs: RunSummary[]; still?: boolean } = $props();
</script>

<table class="table runs">
  <thead>
    <tr>
      <th class="c-status"><span class="sr-only">Status</span></th>
      <th>Prompt</th>
      <th class="c-model">Model</th>
      <th class="c-kind">Kind</th>
      <th class="c-when">Started</th>
      <th class="num">Used</th>
      <th class="num">Estimate</th>
      <th class="c-fit"><span class="sr-only">Versus estimate</span></th>
    </tr>
  </thead>
  <tbody>
    {#each runs as r (r.id)}
      {@const fit = fitOf(r)}
      {@const running = r.status === 'running'}
      {@const tail = running ? liveLine(r.id) : ''}
      <tr
        onclick={(e) => !(e.target as HTMLElement).closest('a') && go(`/runs/${r.id}`)}
        animate:flip={{ duration: still ? 0 : dur(240) }}
        in:fade={{ duration: still ? 0 : fadeDur(200) }}
        out:fade={{ duration: still ? 0 : fadeDur(140) }}
      >
        <td class="c-status"><RunStatus status={r.status} /></td>
        <td class="c-prompt">
          <a class="link-row" href="#/runs/{r.id}" title={firstLine(r.prompt)}>{firstLine(r.prompt)}</a>
          {#if tail}<span class="tail" title={tail}>{tail}</span>{/if}
        </td>
        <td class="c-model" title={`${r.provider === 'codex' ? 'Codex' : 'Claude'} · ${r.model} · ${r.effort}`}><span class="t-small">{r.provider === 'codex' ? 'Codex' : 'Claude'} · {r.model} · {r.effort}</span></td>
        <td class="c-kind">{r.kind}</td>
        <td class="c-when tabular" title={dateTime(r.startedAt)}>
          {#if running}<span class="live">{duration(app.now - r.startedAt)}</span>{:else}{ago(r.startedAt, app.now)}{/if}
          {#if r.status === 'error'}<span class="bad"> · error</span>{:else if r.status === 'killed'}<span class="mute"> · killed</span>{/if}
        </td>
        <td class="num strong">{running ? '' : pct(r.actualWindow, 2)}</td>
        <td class="num mute">{r.estimate?.window ? range(r.estimate.window.lo, r.estimate.window.hi) : '–'}</td>
        <td class="c-fit">
          {#if fit}<span class="fit" class:ok={fit.ok} title={fit.text}><span aria-hidden="true">{fit.glyph}</span><span class="sr-only">{fit.text}</span></span>{/if}
        </td>
      </tr>
    {/each}
  </tbody>
</table>

<style>
  .runs {
    table-layout: fixed;
  }
  .runs tbody tr {
    cursor: pointer;
  }
  .runs td {
    height: 48px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .c-status {
    width: 44px;
    padding-right: 0;
  }
  .c-status :global(.rs) {
    vertical-align: middle;
  }
  .c-model {
    width: calc(140px * var(--fs, 1));
  }
  td.c-kind {
    text-transform: capitalize;
  }
  .c-kind {
    width: calc(76px * var(--fs, 1));
  }
  .c-when {
    width: calc(140px * var(--fs, 1));
  }
  .num {
    width: calc(104px * var(--fs, 1));
  }
  .c-fit {
    width: 40px;
    text-align: center;
  }
  .c-prompt {
    display: table-cell;
  }
  .link-row {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 500;
    color: var(--ink-1);
  }
  .link-row:hover {
    text-decoration: underline;
  }
  .link-row:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
    border-radius: 3px;
  }
  .tail {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    font-family: var(--font-mono);
    font-size: calc(11.5px * var(--fs, 1));
    color: var(--ink-3);
  }
  .runs td.c-prompt {
    height: auto;
    padding-block: 7px;
  }
  .strong {
    font-weight: 600;
  }
  .mute {
    color: var(--ink-3);
  }
  .live {
    color: var(--usage-ink);
  }
  .bad {
    color: var(--critical-ink);
  }
  .fit {
    font-weight: 500;
    color: var(--ink-3);
  }
  .fit.ok {
    color: var(--good-ink);
  }
</style>
