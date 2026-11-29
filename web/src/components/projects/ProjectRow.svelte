<script lang="ts">
  import type { BoardSummary, Project } from '../../../../shared/types.ts';
  import { app, simple } from '../../lib/store.svelte.ts';
  import { media } from '../../lib/media.svelte.ts';
  import { go } from '../../lib/router.svelte.ts';
  import Icon from '../Icon.svelte';
  import RunMenu from './RunMenu.svelte';
  import TerminalButton from './TerminalButton.svelte';
  import Toggle from '../Toggle.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import { monogram } from '../../lib/monogram.ts';
  import { projectIcon } from '../../lib/projectIcon.ts';

  let {
    p,
    index,
    count,
    board,
    drag = null,
    onmove,
    onreview,
    ontoggle,
    ondragarm,
    draggable = false,
    ondragstart,
    ondragenter,
    ondragend,
    sync = 0,
  }: {
    p: Project;
    index: number;
    count: number;
    board: BoardSummary | undefined;
    /** Bumped when the switch must be redrawn from the server's state (a failed change, an Undo). */
    sync?: number;
    /** Drop indicator while a drag is over this row. */
    drag?: 'above' | 'below' | 'self' | null;
    onmove: (delta: number) => void;
    onreview: () => void;
    ontoggle: (on: boolean) => void;
    ondragarm: (armed: boolean) => void;
    draggable?: boolean;
    ondragstart?: (e: DragEvent) => void;
    ondragenter?: (e: DragEvent) => void;
    ondragend?: (e: DragEvent) => void;
  } = $props();

  const mark = $derived(monogram(p.name));
  const working = $derived(app.state?.autopilot.current?.projectId === p.id ? app.state.autopilot.current : null);
  const ready = $derived(board?.ready ?? 0);
  const counts = $derived(board?.counts ?? {});
  const n = (k: string) => counts[k] ?? 0;
  const hasCounts = $derived(Object.keys(counts).length > 0);
  // The board error can be long: it is cut to one line, and opens in full on a click or key press.
  let errOpen = $state(false);

  // Alt+↑/↓ reorders, from the grip or anywhere in the row (the label says so).
  function key(e: KeyboardEvent) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    onmove(e.key === 'ArrowUp' ? -1 : 1);
  }
  // A click anywhere on the box opens the project, except on its own controls (and the menus they open,
  // which sit inside it), or when it ends a text selection, such as copying the path.
  function openProject(e: MouseEvent) {
    if (e.defaultPrevented || e.button !== 0) return;
    const t = e.target as Element;
    if (t.closest('a, button, input, select, textarea, label, [role="menuitem"], [role="menuitemradio"], [role="option"], [role="switch"], [popover], dialog')) return;
    if (getSelection()?.toString()) return;
    go(`/projects/${p.id}`);
  }
  // Plain ↑/↓ on a grip only moves between the rows' grips.
  function gripKey(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const row = (e.currentTarget as HTMLElement).closest('li');
    const next = e.key === 'ArrowUp' ? row?.previousElementSibling : row?.nextElementSibling;
    next?.querySelector<HTMLElement>('.grip')?.focus();
  }
</script>

<!-- The row's keyboard, click and drag handlers are extras on top of real controls (the name link, the grip, the arrows): the row itself has no role. -->
<div class="prow" role="presentation" class:paused={!p.enabled && !simple()} class:drag-above={drag === 'above'} class:drag-below={drag === 'below'} class:dragging={drag === 'self'} onclick={openProject} onkeydown={key} {draggable} {ondragstart} {ondragenter} {ondragend}>
  <div class="prio-wrap" class:touch={media.coarse}>
    {#if media.coarse}
      <button type="button" class="btn btn-ghost btn-icon" aria-label="Move {p.name} up" disabled={index === 0} onclick={() => onmove(-1)}><Icon name="chevron-up" size={18} /></button>
      <span class="prio tabular" title="Priority {index + 1}" aria-hidden="true">{index + 1}</span>
      <button type="button" class="btn btn-ghost btn-icon" aria-label="Move {p.name} down" disabled={index === count - 1} onclick={() => onmove(1)}><Icon name="chevron-down" size={18} /></button>
    {:else}
      <button
        type="button"
        class="grip"
        aria-label="Reorder {p.name}, position {index + 1} of {count}. Drag, or use Alt with the arrow keys"
        onpointerdown={() => ondragarm(true)}
        onpointerup={() => ondragarm(false)}
        onpointercancel={() => ondragarm(false)}
        onkeydown={gripKey}
      ><Icon name="grip" size={16} /></button>
      <span class="prio tabular" title="Priority {index + 1}" aria-hidden="true">{index + 1}</span>
    {/if}
  </div>

  <div class="main">
    <div class="name-line">
      <span class="pmark" style="--c: {mark.color}" aria-hidden="true" use:projectIcon={p.id}>{mark.letters}</span>
      <a class="name" href="#/projects/{p.id}">{p.name}</a>
      {#if !p.enabled && !simple()}<span class="tag">paused</span>{/if}
    </div>
    <div class="path" title={p.dir}>{p.dir || 'no folder set'}</div>
    {#if p.model || p.testCommand || p.pushBranch || p.allowPush || p.autoDone || !p.autoPermissions}
      <div class="tags">
        {#if p.model}<span class="tag">{p.model}{p.effort ? ` · ${p.effort}` : ''}</span>{/if}
        {#if p.testCommand}<span class="tag mono" title="Test command">{p.testCommand}</span>{/if}
        {#if p.pushBranch}<span class="tag mono" title="Push branch">→ {p.pushBranch}</span>{/if}
        {#if p.allowPush}<span class="tag tag-warning" title={simple() ? 'Card runs may push clauto/* branches' : 'Autopilot may push clauto/* branches'}><Icon name="lock-open" size={12} />push allowed</span>{/if}
        {#if p.autoDone}<span class="tag">auto-Done</span>{/if}
        {#if !p.autoPermissions}<span class="tag" title="Only listed permission rules are allowed">allowlist only</span>{/if}
      </div>
    {/if}
    <div class="live">
      {#if working}
        <span class="working"><Spinner size={12} label="Working" />working<span class="sep">·</span><span class="step">{working.step}</span></span>
      {:else if board?.error}
        <span class="lanes warn" class:open={errOpen}>
          <Icon name="alert" size={13} />
          <button type="button" class="errtxt" aria-expanded={errOpen} onclick={() => (errOpen = !errOpen)}>{board.error}</button>
        </span>
      {:else if hasCounts}
        <span class="lanes" aria-label="Board: {n('This week')} this week, {n('Doing')} doing, {n('Blocked')} blocked, {n('Testing')} testing">
          <span title="This week">{n('This week')} this week</span>
          {#if n('Doing')}<span title="Doing">{n('Doing')} doing</span>{/if}
          {#if n('Blocked')}<span class="blocked" title="Blocked"><Icon name="block" size={12} />{n('Blocked')} blocked</span>{/if}
          {#if n('Testing')}<span title="Testing">{n('Testing')} testing</span>{/if}
        </span>
      {/if}
    </div>
  </div>

  <div class="ship">
    <TerminalButton project={p} />
    <RunMenu project={p} />
    <button type="button" class="btn btn-secondary btn-sm" onclick={onreview} title="Review and push finished cards">
      <Icon name="git-merge" size={16} />Review &amp; push{#if ready}<span class="badge" aria-label="{ready} ready">{ready}</span>{/if}
    </button>
  </div>

  <div class="side">
    {#if !simple()}{#key sync}<Toggle bare checked={p.enabled} label={p.name} onchange={ontoggle} />{/key}{/if}
    <a href="#/projects/{p.id}" class="btn btn-ghost btn-icon btn-sm" aria-label="Edit {p.name}"><Icon name="chevron" size={18} /></a>
  </div>
</div>

<style>
  .prow {
    position: relative;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas:
      'prio main side'
      'prio ship ship';
    column-gap: 12px;
    row-gap: 10px;
    align-items: start;
    padding: 14px 12px 12px 16px;
    border-top: 1px solid var(--line-subtle);
    cursor: pointer;
    transition: background var(--dur-2);
  }
  /* The hairline sits between rows, not above the first: each row now lives in its own <li> (the list animates them). */
  :global(.pitem:first-child) > .prow {
    border-top: 0;
  }
  .prow:hover {
    background: var(--hover);
  }
  .prow.dragging {
    opacity: 0.4;
  }
  .prow.drag-above::before,
  .prow.drag-below::after {
    content: '';
    position: absolute;
    left: 8px;
    right: 8px;
    height: 2px;
    border-radius: 2px;
    background: var(--focus);
    z-index: 2;
  }
  .prow.drag-above::before {
    top: -1px;
  }
  .prow.drag-below::after {
    bottom: -1px;
  }
  .prio-wrap {
    grid-area: prio;
    grid-row: 1 / span 2;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .prio-wrap.touch {
    flex-direction: column;
    gap: 0;
    margin: -6px 0;
  }
  @media (min-width: 768px) {
    .prio-wrap {
      grid-row: auto;
    }
  }
  .prio {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: var(--r-sm);
    background: var(--surface-2);
    box-shadow: inset 0 0 0 1px var(--line-subtle);
    font-size: calc(13px * var(--fs, 1));
    font-weight: 650;
    color: var(--ink-2);
  }
  .grip {
    display: grid;
    place-items: center;
    width: 24px;
    height: 28px;
    border-radius: var(--r-xs);
    color: var(--ink-3);
    cursor: grab;
    touch-action: none;
  }
  .grip:hover {
    color: var(--ink-1);
    background: var(--hover);
  }
  .grip:active {
    cursor: grabbing;
  }
  .grip:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 0;
  }
  .main {
    grid-area: main;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .name-line {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    min-height: 28px;
  }
  .pmark {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 7px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 10px;
    font-weight: 700;
  }
  .paused .pmark {
    opacity: 0.55;
  }
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(15px * var(--fs, 1));
    line-height: calc(22px * var(--fs, 1));
    font-weight: 600;
    letter-spacing: -0.005em;
    border-radius: var(--r-xs);
  }
  .name:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-thickness: 1px;
  }
  .paused .name {
    color: var(--ink-3);
    font-weight: 550;
  }
  .paused .name-line .tag {
    flex-shrink: 0;
  }
  .path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }
  .tag.mono {
    font-family: var(--font-mono);
    font-size: calc(11.5px * var(--fs, 1));
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .live {
    margin-top: 2px;
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-2);
    min-width: 0;
  }
  .live:empty {
    display: none;
  }
  /* Counts are separated by spacing only: a text "·" could start a wrapped line. */
  .lanes {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 14px;
    min-width: 0;
  }
  .working {
    display: flex;
    align-items: center;
    gap: 2px 6px;
    min-width: 0;
  }
  .lanes span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-variant-numeric: tabular-nums;
  }
  .working .sep {
    color: var(--ink-3);
  }
  .blocked {
    color: var(--critical-ink);
  }
  .lanes.warn {
    flex-wrap: nowrap;
    color: var(--warning-ink);
  }
  .lanes.warn :global(svg) {
    flex-shrink: 0;
  }
  .errtxt {
    min-width: 0;
    overflow: hidden;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: inherit;
  }
  .errtxt:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .lanes.warn.open {
    align-items: flex-start;
  }
  .lanes.warn.open .errtxt {
    overflow: visible;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .lanes.warn.open :global(svg) {
    margin-top: 2px;
  }
  .working {
    flex-wrap: nowrap;
    color: var(--usage-ink);
    font-weight: 550;
  }
  .working .step {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 450;
    color: var(--ink-2);
  }
  .ship {
    grid-area: ship;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .ship .btn {
    gap: 6px;
  }
  .side {
    grid-area: side;
    display: flex;
    align-items: center;
    gap: 2px;
    margin-right: -4px;
  }
  @media (min-width: 768px) {
    .prow {
      grid-template-columns: auto minmax(0, 1fr) auto auto;
      grid-template-areas: 'prio main ship side';
      align-items: center;
      column-gap: 16px;
      padding: 14px 12px 14px 16px;
    }
    .side {
      gap: 8px;
    }
  }
</style>
