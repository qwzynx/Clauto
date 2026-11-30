<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import type { AppState } from '../../../../shared/types.ts';
  import { BOX_SPECS, COLS, addBox, compact, defaultLayout, moveBox, removeBox, resizeBox, type BoxKind, type BoxOpts, type CockpitBox } from '../../../../shared/cockpit.ts';
  import BoxBody from './BoxBody.svelte';
  import AddBoxDialog from './AddBoxDialog.svelte';
  import BoxOptions from './BoxOptions.svelte';
  import Icon from '../Icon.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Kbd from '../../ui/Kbd.svelte';
  import { boxName, hiddenWhy, newBoxId } from './boxes.ts';
  import { resetCockpit, saveCockpit } from '../../lib/actions.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { motion } from '../../lib/motion.svelte.ts';

  // The Cockpit's boxes on a grid of 12 columns and rows 32px tall (shared/cockpit.ts keeps the rules). Arranging it
  // (`editing`), each box can be dragged by its middle to move it and by its corner to resize it, within the limits
  // its kind has; the keyboard does the same on the box in focus. Boxes in the way make room, and every box floats up
  // into any gap. Each change is saved on the server a moment later, so every device shows the same Cockpit. In a
  // narrow window the boxes stack in one column, in the order they read on the grid.
  let { s, editing = $bindable(false), intro = false }: { s: AppState; editing: boolean; intro?: boolean } = $props();

  const ROW = 32;
  const GAP = 16;
  const UY = ROW + GAP;
  /** Narrower than this, the boxes stack (the container query in the styles says the same). */
  const STACK_BELOW = 720;
  // Boxes whose content sets their height when they stack: the dials and numbers don't scroll well in a fixed one.
  const AUTO_STACK = new Set<BoxKind>(['usage', 'account', 'numbers', 'windows', 'heading']);

  let frameWidth = $state(0);
  const stacked = $derived(frameWidth > 0 && frameWidth < STACK_BELOW);

  // ---- the layout ----------------------------------------------------------------------------------------------
  /** The whole layout as changed here, until the server has it. */
  let local = $state<CockpitBox[] | null>(null);
  const stored = $derived(local ?? s.cockpit?.boxes ?? defaultLayout(s.settings.simpleMode).boxes);
  /** Boxes kept in the layout but not shown now (autopilot in simple mode, an account taken away). */
  const hidden = $derived(stored.filter((b) => hiddenWhy(b, s)));
  const shown = $derived(compact(stored.filter((b) => !hiddenWhy(b, s))));
  /** The boxes shown, as they are being arranged. */
  let work = $state<CockpitBox[] | null>(null);
  const view = $derived(work ?? shown);
  /** The order they read in: by row, then column. Stacked, they go in this order. */
  const order = $derived(new Map([...view].sort((a, b) => a.y - b.y || a.x - b.x).map((b, i) => [b.id, i])));
  const rows = $derived(view.reduce((n, b) => Math.max(n, b.y + b.h), 0));

  let history = $state<CockpitBox[][]>([]);
  const same = (a: CockpitBox[], b: CockpitBox[]) => JSON.stringify(a) === JSON.stringify(b);

  // Arranging starts from the boxes as shown; done, the saved layout takes over again.
  $effect(() => {
    if (editing && !untrack(() => work)) {
      untrack(() => {
        work = shown.map((b) => ({ ...b }));
        history = [];
      });
    } else if (!editing && untrack(() => work)) untrack(finish);
  });

  /** The layout to save: the boxes shown, then the hidden ones below them (where they show again if they come back). */
  function compose(vis: CockpitBox[]): CockpitBox[] {
    const end = vis.reduce((n, b) => Math.max(n, b.y + b.h), 0);
    return compact([...vis, ...hidden.map((b) => ({ ...b, y: b.y + end }))]);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  function queueSave() {
    if (!work) return;
    local = compose(work);
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), 500);
  }
  async function flush() {
    clearTimeout(timer);
    timer = undefined;
    const mine = local;
    if (!mine) return;
    const ok = await saveCockpit({ boxes: mine });
    if (ok && local === mine) local = null;
  }

  /** A change made: the one before can be undone, and it is saved. */
  function commit(next: CockpitBox[], before: CockpitBox[]) {
    if (same(next, before)) return false;
    history = [...history.slice(-49), before];
    work = next;
    queueSave();
    return true;
  }

  function undo() {
    const prev = history.at(-1);
    if (!prev) return;
    history = history.slice(0, -1);
    work = prev;
    queueSave();
    say('Undone');
  }

  async function reset() {
    if (!work) return;
    const before = work;
    clearTimeout(timer);
    timer = undefined;
    local = null;
    if (!(await resetCockpit())) return;
    history = [...history.slice(-49), before];
    work = compact(defaultLayout(s.settings.simpleMode).boxes.filter((b) => !hiddenWhy(b, s)));
    say('The Cockpit is back to how it came. Undo brings your layout back.');
  }

  // A change still waiting to be saved is saved as the page goes.
  onDestroy(() => {
    stopScroll();
    if (timer) void flush();
  });

  function finish() {
    if (timer) void flush();
    work = null;
    history = [];
    drag = null;
    optionsFor = null;
  }

  // ---- what is said to a screen reader ----
  let said = $state('');
  function say(text: string) {
    said = '';
    void tick().then(() => (said = text));
  }
  const where = (b: CockpitBox) => `column ${b.x + 1}, row ${b.y + 1}, ${b.w} columns wide and ${b.h} rows tall`;

  // ---- dragging -------------------------------------------------------------------------------------------------
  let gridEl = $state<HTMLElement>();
  let drag = $state<{
    id: string;
    mode: 'move' | 'resize';
    base: CockpitBox[];
    /** Where the pointer took hold, inside the box. */
    grabX: number;
    grabY: number;
    /** The box as it follows the pointer, in px from the grid's corner. */
    left: number;
    top: number;
    /** One column and the gap after it, in px. */
    ux: number;
    gridW: number;
    pointer: number;
    lastX: number;
    lastY: number;
  } | null>(null);

  function rectOf(b: CockpitBox, ux: number) {
    return { left: b.x * ux, top: b.y * UY, width: b.w * ux - GAP, height: b.h * UY - GAP };
  }

  function grab(e: PointerEvent, b: CockpitBox, mode: 'move' | 'resize') {
    if (e.button !== 0 || stacked || !work || !gridEl) return;
    e.preventDefault();
    const g = gridEl.getBoundingClientRect();
    const ux = (g.width + GAP) / COLS;
    const r = rectOf(b, ux);
    const el = e.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // a pointer that is already gone: the drag still follows the moves that reach the handle
    }
    el.focus({ preventScroll: true });
    drag = {
      id: b.id,
      mode,
      base: work,
      grabX: mode === 'move' ? e.clientX - g.left - r.left : e.clientX - g.left - (r.left + r.width),
      grabY: mode === 'move' ? e.clientY - g.top - r.top : e.clientY - g.top - (r.top + r.height),
      left: r.left,
      top: r.top,
      ux,
      gridW: g.width,
      pointer: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
    };
  }

  function follow(x: number, y: number) {
    if (!drag || !gridEl) return;
    drag.lastX = x;
    drag.lastY = y;
    const g = gridEl.getBoundingClientRect();
    const b = drag.base.find((v) => v.id === drag!.id)!;
    if (drag.mode === 'move') {
      const r = rectOf(b, drag.ux);
      drag.left = Math.min(Math.max(0, x - g.left - drag.grabX), drag.gridW - r.width);
      drag.top = Math.max(0, y - g.top - drag.grabY);
      work = moveBox(drag.base, drag.id, Math.round(drag.left / drag.ux), Math.round(drag.top / UY));
    } else {
      const r = rectOf(b, drag.ux);
      const width = x - g.left - drag.grabX - r.left;
      const height = y - g.top - drag.grabY - r.top;
      work = resizeBox(drag.base, drag.id, Math.round((width + GAP) / drag.ux), Math.round((height + GAP) / UY));
    }
    edgeScroll(y);
  }

  function release(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointer) return;
    const d = drag;
    drag = null;
    stopScroll();
    if (work && commit(work, d.base)) {
      const b = work.find((v) => v.id === d.id)!;
      say(`${boxName(b, s)}: ${where(b)}`);
    } else work = d.base;
  }

  function cancelDrag() {
    if (!drag) return;
    work = drag.base;
    drag = null;
    stopScroll();
    say('Put back');
  }

  // Near the top or bottom of the window while dragging, the page scrolls, and the box goes with the pointer.
  let scrolling = 0;
  let speed = 0;
  function scroller(): HTMLElement | null {
    for (let el = gridEl?.parentElement; el; el = el.parentElement) {
      const o = getComputedStyle(el).overflowY;
      if ((o === 'auto' || o === 'scroll') && el.scrollHeight > el.clientHeight) return el;
    }
    return document.scrollingElement as HTMLElement | null;
  }
  function edgeScroll(y: number) {
    const EDGE = 56;
    speed = y < EDGE ? -Math.ceil((EDGE - y) / 4) : y > innerHeight - EDGE ? Math.ceil((y - (innerHeight - EDGE)) / 4) : 0;
    if (speed && !scrolling) scrolling = requestAnimationFrame(step);
  }
  function step() {
    scrolling = 0;
    const el = scroller();
    if (!drag || !speed || !el) return;
    const before = el.scrollTop;
    el.scrollTop += speed;
    if (el.scrollTop !== before) follow(drag.lastX, drag.lastY);
    if (speed) scrolling = requestAnimationFrame(step);
  }
  function stopScroll() {
    speed = 0;
    if (scrolling) cancelAnimationFrame(scrolling);
    scrolling = 0;
  }

  // ---- the keyboard ----------------------------------------------------------------------------------------------
  // On a box's handle: an arrow moves it a column or past the box above or below; Shift and an arrow resize it.
  function key(e: KeyboardEvent, b: CockpitBox) {
    if (!work) return;
    if (e.key === 'Escape' && drag) {
      e.preventDefault();
      e.stopPropagation();
      cancelDrag();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      void remove(b);
      return;
    }
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const d = arrows[e.key];
    if (!d || drag) return;
    e.preventDefault();
    const before = work;
    let next: CockpitBox[];
    if (e.shiftKey) next = resizeBox(before, b.id, b.w + d[0], b.h + d[1]);
    else if (d[1] > 0) {
      // Down: past the nearest box below it (boxes float up, so one row down would float straight back).
      const below = before.filter((o) => o.id !== b.id && o.y >= b.y + b.h && o.x < b.x + b.w && b.x < o.x + o.w).sort((p, q) => p.y - q.y)[0];
      if (!below) return say(`${boxName(b, s)} is at the bottom`);
      next = moveBox(before, b.id, b.x, below.y);
    } else if (d[1] < 0) {
      const above = before.filter((o) => o.id !== b.id && o.y + o.h <= b.y && o.x < b.x + b.w && b.x < o.x + o.w).sort((p, q) => q.y - p.y)[0];
      if (!above) return say(`${boxName(b, s)} is at the top`);
      next = moveBox(before, b.id, b.x, above.y);
    } else next = moveBox(before, b.id, b.x + d[0], b.y);
    if (commit(next, before)) {
      const nb = next.find((v) => v.id === b.id)!;
      say(e.shiftKey ? `${boxName(nb, s)}: ${nb.w} columns wide and ${nb.h} rows tall` : `${boxName(nb, s)}: ${where(nb)}`);
    } else say(e.shiftKey ? `${boxName(b, s)} can't be that size` : `${boxName(b, s)} can't move that way`);
  }

  // ---- adding, removing, options ----
  let adding = $state(false);
  let addBtn = $state<HTMLButtonElement>();
  async function add(kind: BoxKind, opts?: BoxOpts) {
    if (!work) return;
    const id = newBoxId(kind);
    const next = addBox(work, kind, id, opts);
    commit(next, work);
    const b = next.find((v) => v.id === id)!;
    say(`${boxName(b, s)} added: ${where(b)}`);
    await tick();
    const el = document.getElementById(`ck-grab-${id}`);
    el?.scrollIntoView({ block: 'nearest', behavior: motion.reduced ? 'auto' : 'smooth' });
    el?.focus({ preventScroll: true });
  }
  async function remove(b: CockpitBox) {
    if (!work) return;
    const i = order.get(b.id) ?? 0;
    commit(removeBox(work, b.id), work);
    say(`${boxName(b, s)} removed. Undo puts it back.`);
    await tick();
    // Focus goes to the box that took its place in the reading order, else to "Add a box".
    const next = [...work].sort((p, q) => p.y - q.y || p.x - q.x)[Math.min(i, work.length - 1)];
    (next ? document.getElementById(`ck-grab-${next.id}`) : addBtn)?.focus({ preventScroll: true });
  }
  let optionsFor = $state<string | null>(null);
  let optionsAnchor = $state<HTMLElement | null>(null);
  const optionsBox = $derived(view.find((b) => b.id === optionsFor) ?? null);
  function setOpts(b: CockpitBox, opts: BoxOpts) {
    const base = work ?? shown;
    const next = base.map((v) => (v.id === b.id ? { ...v, opts } : v));
    if (work) commit(next, base);
    else {
      // Changed from inside a box while not arranging (a chart's measure): saved as it is.
      local = compose(next);
      void flush();
    }
  }

  function keydownWindow(e: KeyboardEvent) {
    if (!editing || adding || optionsFor) return;
    if (e.key === 'Escape' && drag) {
      cancelDrag();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
      e.preventDefault();
      undo();
    } else if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as HTMLElement | null)?.closest?.('dialog, [popover]')) {
      editing = false;
    }
  }

  const placeStyle = (b: CockpitBox) =>
    `--x: ${b.x}; --y: ${b.y}; --w: ${b.w}; --h: ${b.h}; --o: ${order.get(b.id) ?? 0}; --sh: ${b.h * UY - GAP}px;${intro ? ` --i: ${Math.min(order.get(b.id) ?? 0, 4) + 1};` : ''}`;
  const dragStyle = $derived(drag && drag.mode === 'move' ? `left: ${drag.left}px; top: ${drag.top}px;` : '');
  const sizeText = (b: CockpitBox) => `${b.w} × ${b.h}`;
</script>

<svelte:window onkeydown={keydownWindow} />

<div class="frame" bind:clientWidth={frameWidth}>
  {#if editing}
    <div class="bar" role="toolbar" aria-label="Arrange the Cockpit">
      <div class="bt">
        <strong>Arranging the Cockpit</strong>
        <span id="ck-help" class="hint">
          {#if stacked}
            Widen the window to move and resize boxes. Here you can add and remove them.
          {:else}
            Drag a box to move it, or its corner to resize it. On a box, the arrow keys move it, and Shift with an arrow resizes it.
          {/if}
        </span>
      </div>
      <div class="ba">
        <button type="button" class="btn btn-secondary btn-sm" bind:this={addBtn} onclick={() => (adding = true)}><Icon name="plus" size={15} />Add a box</button>
        <button type="button" class="btn btn-ghost btn-sm" disabled={!history.length} onclick={undo} use:tooltip={'Undo the last change'}><Icon name="undo" size={15} />Undo<Kbd keys={['mod', 'z']} /></button>
        <button type="button" class="btn btn-ghost btn-sm" onclick={reset} use:tooltip={'Back to the boxes Clauto comes with'}><Icon name="refresh" size={15} />Reset</button>
        <button type="button" class="btn btn-primary btn-sm" onclick={() => (editing = false)}><Icon name="check" size={15} />Done</button>
      </div>
      {#if hidden.length}
        <p class="hid">
          <Icon name="info" size={13} />{hidden.map((b) => `${boxName(b, s)} isn't shown: ${hiddenWhy(b, s)}.`).join(' ')}
        </p>
      {/if}
    </div>
  {/if}

  <div class="sr-only" aria-live="polite" aria-atomic="true">{said}</div>

  {#if view.length}
    <div
      class="grid"
      class:editing
      class:dragging={!!drag}
      bind:this={gridEl}
      style="--rows: {rows + (drag ? 3 : 0)}; --row: {ROW}px; --gap: {GAP}px;"
    >
      {#each view as b (b.id)}
        {@const live = drag?.id === b.id}
        {@const name = boxName(b, s)}
        <div class="cell" class:rise={intro} class:natural={AUTO_STACK.has(b.kind)} class:held={live} class:resizing={live && drag?.mode === 'resize'} style="{placeStyle(b)}{live ? dragStyle : ''}" data-box={b.kind}>
          <div class="content" inert={editing || undefined}>
            <BoxBody box={b} {s} onopts={(o) => setOpts(b, o)} />
          </div>
          {#if editing}
            <div class="chrome" class:stacked>
              {#if stacked}
                <span class="name">{name}</span>
              {:else}
                <button
                  type="button"
                  id="ck-grab-{b.id}"
                  class="grab"
                  aria-label="{name}: {where(b)}. Move or resize it"
                  aria-describedby="ck-help"
                  onpointerdown={(e) => grab(e, b, 'move')}
                  onpointermove={(e) => drag?.mode === 'move' && follow(e.clientX, e.clientY)}
                  onpointerup={release}
                  onpointercancel={release}
                  onkeydown={(e) => key(e, b)}
                >
                  <span class="gl"><Icon name="grip" size={16} /><span class="name">{name}</span><span class="size tabular">{sizeText(b)}</span></span>
                </button>
              {/if}
              <div class="tools">
                {#if BOX_SPECS[b.kind].opts?.length}
                  <button type="button" class="btn btn-secondary btn-icon btn-sm" aria-label="Choose what {name} shows" use:tooltip={'What it shows'} aria-haspopup="dialog" aria-expanded={optionsFor === b.id} onclick={(e) => { optionsAnchor = e.currentTarget; optionsFor = b.id; }}><Icon name="sliders" size={15} /></button>
                {/if}
                <button type="button" class="btn btn-secondary btn-icon btn-sm" aria-label="Remove {name}" use:tooltip={'Remove'} onclick={() => remove(b)}><Icon name="close" size={15} /></button>
              </div>
              {#if !stacked}
                <span
                  class="resize"
                  aria-hidden="true"
                  onpointerdown={(e) => grab(e, b, 'resize')}
                  onpointermove={(e) => drag?.mode === 'resize' && follow(e.clientX, e.clientY)}
                  onpointerup={release}
                  onpointercancel={release}
                ></span>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
      {#if drag}
        {@const target = view.find((b) => b.id === drag?.id)}
        {#if target}<div class="slot" style="--x: {target.x}; --y: {target.y}; --w: {target.w}; --h: {target.h};" aria-hidden="true"></div>{/if}
      {/if}
    </div>
  {:else}
    <div class="panel empty">
      <EmptyState icon="board" title="The Cockpit is empty" description="Add the boxes you want here: usage, your projects and boards, the day, and charts from Insights.">
        {#snippet action()}
          {#if editing}
            <button type="button" class="btn btn-primary btn-sm" onclick={() => (adding = true)}><Icon name="plus" size={15} />Add a box</button>
          {:else}
            <button type="button" class="btn btn-primary btn-sm" onclick={() => { editing = true; adding = true; }}><Icon name="plus" size={15} />Add a box</button>
          {/if}
        {/snippet}
      </EmptyState>
    </div>
  {/if}
</div>

{#if adding}
  <AddBoxDialog bind:open={adding} {s} boxes={[...(work ?? shown), ...hidden]} onadd={add} />
{/if}
{#if optionsBox}
  <BoxOptions open={!!optionsFor} anchor={optionsAnchor} box={optionsBox} {s} onchange={(o) => setOpts(optionsBox, o)} onclose={() => (optionsFor = null)} />
{/if}

<style>
  .frame {
    container-type: inline-size;
    min-width: 0;
  }
  /* ---- the bar while arranging ---- */
  .bar {
    position: sticky;
    top: 8px;
    z-index: 5;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 16px;
    margin-bottom: 16px;
    padding: 10px 12px 10px 16px;
    border: 1px solid color-mix(in srgb, var(--usage) 40%, var(--line));
    border-radius: 14px;
    background: color-mix(in srgb, var(--surface-1) 92%, var(--usage));
    box-shadow: var(--e2, 0 8px 24px -12px rgb(0 0 0 / 0.35));
  }
  .bt {
    flex: 1 1 320px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: calc(13px * var(--fs, 1));
  }
  .hint {
    color: var(--ink-3);
    font-size: calc(12.5px * var(--fs, 1));
  }
  .ba {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .hid {
    flex-basis: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }

  /* ---- the grid: each box placed by its column and row, as a share of the width and in rows of 32px ---- */
  .grid {
    position: relative;
    height: calc(var(--rows) * (var(--row) + var(--gap)) - var(--gap));
    min-width: 0;
  }
  .cell {
    position: absolute;
    left: calc((100% + var(--gap)) * var(--x) / 12);
    top: calc(var(--y) * (var(--row) + var(--gap)));
    width: calc((100% + var(--gap)) * var(--w) / 12 - var(--gap));
    height: calc(var(--h) * (var(--row) + var(--gap)) - var(--gap));
    min-width: 0;
    box-sizing: border-box;
  }
  .editing .cell {
    transition:
      left var(--dur-2, 160ms) var(--ease-out, ease-out),
      top var(--dur-2, 160ms) var(--ease-out, ease-out),
      width var(--dur-2, 160ms) var(--ease-out, ease-out),
      height var(--dur-2, 160ms) var(--ease-out, ease-out);
  }
  /* The box in hand follows the pointer, above the rest; while resizing it keeps to the grid. */
  .editing .cell.held {
    z-index: 3;
    transition: none;
  }
  .editing .cell.held.resizing {
    transition:
      width 80ms linear,
      height 80ms linear;
  }
  .content {
    height: 100%;
    min-height: 0;
  }
  .content > :global(*) {
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
  }
  /* Panels that don't fill a box by themselves: they scroll inside it. */
  .content > :global(.panel) {
    overflow: auto;
  }
  .editing .content {
    pointer-events: none;
    user-select: none;
  }

  /* ---- a box while arranging: a veil to hold it by, its name and size, remove, its options and a corner ---- */
  .chrome {
    position: absolute;
    inset: 0;
    border: 1.5px dashed color-mix(in srgb, var(--usage) 55%, transparent);
    border-radius: 16px;
    background: color-mix(in srgb, var(--surface-1) 55%, transparent);
    backdrop-filter: saturate(0.6);
  }
  .held .chrome {
    border-style: solid;
    border-color: var(--usage);
    box-shadow: 0 18px 40px -16px rgb(0 0 0 / 0.45);
  }
  .grab {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 12px;
    border: 0;
    border-radius: 16px;
    background: transparent;
    color: var(--ink-1);
    cursor: grab;
    touch-action: none;
  }
  .held .grab {
    cursor: grabbing;
  }
  .grab:focus-visible {
    outline: 2px solid var(--focus, var(--usage));
    outline-offset: 2px;
  }
  .gl {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--surface-1);
    box-shadow: var(--e1);
    font-size: calc(13px * var(--fs, 1));
    font-weight: 600;
  }
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .size {
    flex: none;
    font-weight: 500;
    color: var(--ink-3);
  }
  .tools {
    position: absolute;
    top: 8px;
    right: 8px;
    display: flex;
    gap: 4px;
  }
  .chrome.stacked {
    display: flex;
    align-items: flex-start;
    padding: 12px 14px;
  }
  .chrome.stacked .name {
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--surface-1);
    font-size: calc(13px * var(--fs, 1));
    font-weight: 600;
  }
  .resize {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 26px;
    height: 26px;
    border-bottom-right-radius: 16px;
    cursor: nwse-resize;
    touch-action: none;
    background:
      linear-gradient(135deg, transparent 0 52%, var(--usage) 52% 58%, transparent 58% 68%, var(--usage) 68% 74%, transparent 74%);
  }
  /* Where the box lands, under it while it is moved. */
  .slot {
    position: absolute;
    left: calc((100% + var(--gap)) * var(--x) / 12);
    top: calc(var(--y) * (var(--row) + var(--gap)));
    width: calc((100% + var(--gap)) * var(--w) / 12 - var(--gap));
    height: calc(var(--h) * (var(--row) + var(--gap)) - var(--gap));
    border-radius: 16px;
    background: color-mix(in srgb, var(--usage) 14%, transparent);
    border: 1.5px dashed var(--usage);
    box-sizing: border-box;
    transition:
      left 120ms ease-out,
      top 120ms ease-out,
      width 120ms ease-out,
      height 120ms ease-out;
    pointer-events: none;
  }
  /* The columns, faintly, while arranging. */
  .grid.editing::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 12px;
    background-image: repeating-linear-gradient(
      90deg,
      color-mix(in srgb, var(--usage) 5%, transparent) 0 calc((100% + var(--gap)) / 12 - var(--gap)),
      transparent calc((100% + var(--gap)) / 12 - var(--gap)) calc((100% + var(--gap)) / 12)
    );
    pointer-events: none;
  }
  .empty {
    padding: 28px 20px;
  }

  /* ---- narrow: one column, in reading order, each box as tall as its rows (or its content) ---- */
  @container (max-width: 719.98px) {
    /* On a phone the bar would cover too much of the screen to stay on it. */
    .bar {
      position: static;
    }
    .grid {
      display: flex;
      flex-direction: column;
      gap: 12px;
      height: auto;
    }
    .grid.editing::before {
      display: none;
    }
    .cell {
      position: relative;
      left: auto;
      top: auto;
      width: auto;
      height: var(--sh);
      order: var(--o);
    }
    .editing .cell {
      transition: none;
    }
    .cell.natural {
      height: auto;
    }
    .natural .content > :global(*) {
      height: auto;
    }
  }
</style>
