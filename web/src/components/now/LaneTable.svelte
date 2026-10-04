<script lang="ts">
  import type { BoardSummary, Project } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import { media } from '../../lib/media.svelte.ts';
  import { a11y } from '../../lib/a11y.svelte.ts';

  // Enabled projects with their lane counts. ≥1024: a table (at 100% text or smaller: its columns are sized for that);
  // below, and with larger text: two-line rows.
  let {
    projects,
    boards,
    more = 0,
    onship,
  }: { projects: Project[]; boards: BoardSummary[]; more?: number; onship: (p: Project) => void } = $props();

  const board = (p: Project) => boards.find((b) => b.projectId === p.id);
  const n = (p: Project, lane: string) => board(p)?.counts[lane] ?? 0;
  const rank = (p: Project) => projects.findIndex((x) => x.id === p.id) + 1;
</script>

{#snippet ready(p: Project)}
  {@const r = board(p)?.ready ?? 0}
  {#if r > 0}
    <button type="button" class="ready" aria-label="Review & push {p.name} ({r} ready)" onclick={() => onship(p)}>
      <span class="badge badge-usage tabular">{r}</span><Icon name="chevron" size={14} />
    </button>
  {/if}
{/snippet}

{#if media.lg && a11y.textSize <= 100}
  <table class="table lt">
    <colgroup>
      <col style="width: 21%" /><col style="width: 9%" /><col style="width: 11%" /><col style="width: 9%" /><col style="width: 11%" /><col style="width: 11%" /><col /><col style="width: 52px" />
    </colgroup>
    <thead>
      <tr>
        <th>Project</th><th class="num">Backlog</th><th class="num">This week</th><th class="num">Doing</th><th class="num">Blocked</th><th class="num">Testing</th><th>Next</th><th><span class="sr-only">Ready to push</span></th>
      </tr>
    </thead>
    <tbody>
      {#each projects as p (p.id)}
        {@const b = board(p)}
        <tr>
          <td class="name"><span class="rank tabular">{rank(p)}</span><a href="#/projects/{p.id}" class="pname" title={p.name}>{p.name}</a></td>
          {#if b?.error}
            <td colspan="5" class="err" title={b.error}><Icon name="alert" size={14} /> board error: {b.error}</td>
            <td></td>
          {:else}
            <td class="num">{n(p, 'Backlog')}</td>
            <td class="num">{n(p, 'This week')}</td>
            <td class="num">{n(p, 'Doing')}</td>
            <td class="num" class:bad={n(p, 'Blocked') > 0}><span class="bn">{#if n(p, 'Blocked') > 0}<Icon name="block" size={13} />{/if}{n(p, 'Blocked')}</span></td>
            <td class="num">{n(p, 'Testing')}</td>
            <td class="next" title={b?.next ?? ''}>{b?.next ?? ''}</td>
          {/if}
          <td class="rd">{@render ready(p)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{:else}
  <p class="legend">BL backlog · TW this week · D doing · B blocked · T testing</p>
  <ul class="rows">
    {#each projects as p (p.id)}
      {@const b = board(p)}
      <li class="r">
        <div class="r1">
          <span class="rank tabular">{rank(p)}</span>
          <a href="#/projects/{p.id}" class="pname" title={p.name}>{p.name}</a>
        </div>
        {#if b?.error}
          <span class="err r2" title={b.error}><Icon name="alert" size={14} /> board error: {b.error}</span>
        {:else}
          <span class="counts tabular r2">
            <span><span class="sr-only">Backlog </span><span aria-hidden="true">BL</span> {n(p, 'Backlog')}</span>
            <span><span class="sr-only">This week </span><span aria-hidden="true">TW</span> {n(p, 'This week')}</span>
            <span><span class="sr-only">Doing </span><span aria-hidden="true">D</span> {n(p, 'Doing')}</span>
            <span class:bad={n(p, 'Blocked') > 0}><span class="sr-only">Blocked </span>{#if n(p, 'Blocked') > 0}<Icon name="block" size={12} />{:else}<span aria-hidden="true">B</span>{/if} {n(p, 'Blocked')}</span>
            <span><span class="sr-only">Testing </span><span aria-hidden="true">T</span> {n(p, 'Testing')}</span>
          </span>
        {/if}
        <span class="rd">{@render ready(p)}</span>
        {#if b?.next && !b.error}<div class="r3" title={b.next}>Next: {b.next}</div>{/if}
      </li>
    {/each}
  </ul>
{/if}
{#if more > 0}<a href="#/projects" class="link link-nav more">+{more} more</a>{/if}

<style>
  .legend {
    margin: 0 0 2px;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .r {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    column-gap: 10px;
    align-items: center;
    min-width: 0;
    padding: 7px 0;
    border-top: 1px solid var(--line-subtle);
  }
  .r:first-child {
    border-top: 0;
  }
  .r1 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }
  .r2 {
    min-width: 0;
  }
  .r3 {
    grid-column: 1 / -1;
    min-width: 0;
    margin-top: 1px;
    padding-left: 18px;
    overflow: hidden;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-2);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rank {
    flex: none;
    min-width: 10px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .pname {
    min-width: 0;
    overflow: hidden;
    font-size: calc(14px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pname:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .counts {
    display: inline-flex;
    gap: 10px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-2);
    white-space: nowrap;
  }
  .counts > span {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .bad {
    color: var(--critical-ink);
    font-weight: 600;
  }
  .err {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
    font-size: calc(12px * var(--fs, 1));
    color: var(--critical-ink);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ready {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 32px;
    min-height: 32px;
    padding: 0 4px;
    border-radius: var(--r-sm);
    color: var(--ink-3);
  }
  .ready:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  @media (pointer: coarse) {
    .ready {
      min-width: 44px;
      min-height: 44px;
      justify-content: flex-end;
    }
  }
  .more {
    display: inline-block;
    margin-top: 6px;
    font-size: calc(13px * var(--fs, 1));
  }
  .lt {
    table-layout: fixed;
    width: 100%;
  }
  .lt .name {
    display: table-cell;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lt .name .rank {
    display: inline-block;
    margin-right: 8px;
  }
  .lt .name .pname {
    display: inline-block;
    max-width: calc(100% - 22px);
    vertical-align: bottom;
  }
  .bn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }
  .lt .next {
    overflow: hidden;
    color: var(--ink-2);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lt .rd {
    text-align: right;
  }
  .lt .err {
    display: table-cell;
  }
</style>
