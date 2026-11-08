<script lang="ts">
  import { tick } from 'svelte';
  import type { BoardView, CardView, Project } from '../../../../shared/types.ts';
  import { LANES } from '../../../../shared/types.ts';
  import { api, ApiError } from '../../lib/api.ts';
  import { toast } from '../../lib/store.svelte.ts';
  import Icon from '../Icon.svelte';
  import TryButton from '../TryButton.svelte';
  import Popover from '../../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../../ui/Menu.svelte';

  // The project's board as lanes of cards the person can rearrange: drag a card to another place or lane, add one
  // at the bottom of a lane, or open a card's menu to move it (the way on a phone, where cards can't be dragged) or
  // delete it. Each edit is written to the board file at once, like an edit made in Obsidian.
  let { project, board = $bindable(), reload }: { project: Project; board: BoardView; reload: () => void } = $props();

  const TONE: Record<string, string> = { 'this week': 'week', doing: 'usage', blocked: 'critical', testing: 'warning', done: 'good' };
  const key = (name: string) => name.toLowerCase();

  /** A card as the board showed it: the server checks it is still there before it changes anything. */
  type Ref = { lane: string; index: number; title: string };

  // One edit at a time: the next is named by where the board shows its card, which is only sure once the last is written.
  let busy = $state(false);
  async function edit(path: string, body: unknown, failed: string, optimistic?: () => void) {
    if (busy) return false;
    busy = true;
    optimistic?.();
    try {
      board = await api.post<BoardView>(`/projects/${project.id}/board/cards${path}`, body);
      return true;
    } catch (e) {
      toast('error', failed, (e as Error).message);
      if (e instanceof ApiError && e.status !== 400) reload();
      else if (optimistic) reload();
      return false;
    } finally {
      busy = false;
    }
  }

  /** Show the move straight away; the board the server sends back replaces it. */
  function moveLocally(from: Ref, to: string, index: number | undefined) {
    const src = board.lanes.find((l) => key(l.name) === key(from.lane));
    const dst = board.lanes.find((l) => key(l.name) === key(to));
    if (!src || !dst) return;
    const [card] = src.cards.splice(from.index, 1);
    if (!card) return;
    dst.cards.splice(index === undefined ? 0 : Math.min(index, dst.cards.length), 0, { ...card, checked: key(to) === 'done' });
  }

  function move(from: Ref, to: string, index?: number) {
    if (key(from.lane) === key(to) && (index === undefined || index === from.index)) return;
    void edit('/move', { card: from, to, index }, 'Could not move the card', () => moveLocally(from, to, index));
  }

  async function remove(ref: Ref) {
    const ok = await edit('/delete', { card: ref }, 'Could not delete the card', () => {
      board.lanes.find((l) => key(l.name) === key(ref.lane))?.cards.splice(ref.index, 1);
    });
    if (ok) toast('info', 'Card deleted', ref.title);
  }

  // --- adding ---
  let adding = $state<string | null>(null);
  let draft = $state('');
  let field = $state<HTMLTextAreaElement | null>(null);
  async function startAdd(lane: string) {
    adding = lane;
    draft = '';
    await tick();
    field?.focus();
  }
  async function add() {
    const title = draft.replace(/\s+/g, ' ').trim();
    if (!title || !adding) return;
    const lane = adding;
    const ok = await edit('', { lane, title }, 'Could not add the card', () => {
      board.lanes.find((l) => key(l.name) === key(lane))?.cards.push({ id: null, title, body: '', checked: key(lane) === 'done' });
    });
    if (ok) draft = '';
    // Stays open for the next card.
    await tick();
    field?.focus();
  }
  function addKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void add();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      adding = null;
    }
  }

  // --- the card menu ---
  let menu = $state<{ ref: Ref; count: number; anchor: HTMLElement } | null>(null);
  let menuOpen = $state(false);
  const menuItems = $derived.by((): MenuItem[] => {
    if (!menu) return [];
    const { ref, count } = menu;
    // A plain list gets Clauto's lanes when a card first goes there, so they're all offered.
    const lanes = board.format === 'list' ? [...LANES] : board.lanes.map((l) => l.name);
    return [
      { id: 'top', label: 'Move to top', icon: 'arrow-up', disabled: ref.index === 0 },
      { id: 'bottom', label: 'Move to bottom', icon: 'arrow-down', disabled: ref.index >= count - 1 },
      ...lanes.filter((n) => key(n) !== key(ref.lane)).map((n, i) => ({ id: `lane:${n}`, label: n, icon: 'arrow', group: 'Move to', separator: i === 0 })),
      { id: 'delete', label: 'Delete card', icon: 'trash', danger: true, separator: true },
    ];
  });
  function openMenu(e: MouseEvent, ref: Ref, count: number) {
    menu = { ref, count, anchor: e.currentTarget as HTMLElement };
    menuOpen = true;
  }
  function pick(item: MenuItem) {
    menuOpen = false;
    if (!menu) return;
    const { ref, count } = menu;
    if (item.id === 'top') move(ref, ref.lane, 0);
    else if (item.id === 'bottom') move(ref, ref.lane, count - 1);
    else if (item.id === 'delete') void remove(ref);
    else if (item.id.startsWith('lane:')) move(ref, item.id.slice(5));
  }

  // --- dragging ---
  let drag = $state<Ref | null>(null);
  /** Where it would land: the place among the lane's other cards. */
  let drop = $state<{ lane: string; index: number } | null>(null);
  function dragStart(e: DragEvent, ref: Ref) {
    if (busy) return e.preventDefault();
    drag = ref;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', ref.title);
    }
  }
  function dragOver(e: DragEvent, lane: string) {
    if (!drag) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const others = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.bcard:not(.dragging)')];
    const at = others.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    const index = at < 0 ? others.length : at;
    if (drop?.lane !== lane || drop.index !== index) drop = { lane, index };
  }
  function dragLeave(e: DragEvent) {
    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) drop = null;
  }
  function dropOn(e: DragEvent) {
    e.preventDefault();
    if (drag && drop) move(drag, drop.lane, drop.index);
    drag = drop = null;
  }
  const isDone = (lane: string, c: CardView) => c.checked || key(lane) === 'done';
</script>

<div class="lanes-scroll">
  <div class="lanes" class:busy aria-busy={busy || undefined}>
    {#each board.lanes as l (l.name)}
      {@const count = l.cards.length}
      {@const shown = drag && key(drag.lane) === key(l.name) ? count - 1 : count}
      <section
        class="lane tone-{TONE[key(l.name)] ?? 'neutral'}"
        class:thin={!count && adding !== l.name}
        class:over={drop?.lane === l.name}
        aria-label="{l.name}, {count} cards"
        ondragover={(e) => dragOver(e, l.name)}
        ondragleave={dragLeave}
        ondrop={dropOn}
      >
        <div class="lh"><span class="ld" aria-hidden="true"></span><span class="ln">{l.name}</span><span class="lc tabular">{count}</span></div>
        {#if count || drop?.lane === l.name}
        <div class="cards" role="list">
        {#each l.cards as c, i (c.id ?? `${l.name}:${i}:${c.title}`)}
          {@const dragged = !!drag && key(drag.lane) === key(l.name) && drag.index === i}
          {@const k = drag && key(drag.lane) === key(l.name) && i > drag.index ? i - 1 : i}
          {#if !dragged && drop?.lane === l.name && drop.index === k}<div class="slot" aria-hidden="true"></div>{/if}
          <div
            class="bcard"
            class:done={isDone(l.name, c)}
            class:dragging={dragged}
            role="listitem"
            draggable={!busy}
            ondragstart={(e) => dragStart(e, { lane: l.name, index: i, title: c.title })}
            ondragend={() => (drag = drop = null)}
          >
            <div class="ctop">
              <span class="ct">{c.title}</span>
              <button
                type="button"
                class="cmenu btn btn-ghost btn-icon btn-sm"
                aria-label="Move or delete {c.title}"
                aria-haspopup="menu"
                aria-expanded={menuOpen && menu?.ref.lane === l.name && menu.ref.index === i}
                disabled={busy}
                onclick={(e) => openMenu(e, { lane: l.name, index: i, title: c.title }, count)}
              ><Icon name="more" size={15} /></button>
            </div>
            {#if c.section}<span class="cs">{c.section}</span>{/if}
            {#if key(l.name) === 'testing' && c.id}<span class="ctry"><TryButton {project} cardId={c.id} title={c.title} /></span>{/if}
          </div>
        {/each}
        {#if drop?.lane === l.name && drop.index === shown}<div class="slot" aria-hidden="true"></div>{/if}
        </div>
        {:else if adding !== l.name}
          <div class="none">Empty</div>
        {/if}
        {#if adding === l.name}
          <form class="add" onsubmit={(e) => { e.preventDefault(); void add(); }}>
            <textarea bind:this={field} bind:value={draft} rows="2" maxlength="500" placeholder="Card title" aria-label="New card in {l.name}" onkeydown={addKey}></textarea>
            <div class="add-acts">
              <button type="submit" class="btn btn-primary btn-sm" disabled={busy || !draft.trim()}>Add card</button>
              <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Stop adding cards" onclick={() => (adding = null)}><Icon name="close" size={15} /></button>
            </div>
          </form>
        {:else}
          <button type="button" class="addbtn" onclick={() => startAdd(l.name)}><Icon name="plus" size={14} />Add a card</button>
        {/if}
      </section>
    {/each}
  </div>
</div>

<Popover bind:open={menuOpen} anchor={menu?.anchor} placement="bottom-end" width={240} sheetOnPhone title={menu?.ref.title ?? 'Card'} label="Card actions">
  <Menu items={menuItems} onselect={pick} label="Card actions" />
</Popover>

<style>
  .lanes-scroll {
    overflow-x: auto;
    margin: 0 calc(-1 * var(--gutter, 24px));
    padding: 0 var(--gutter, 24px) 8px;
    overscroll-behavior-x: contain;
  }
  .lanes {
    display: flex;
    gap: 12px;
    min-width: min-content;
  }
  .lane {
    flex: 0 0 240px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: calc(420px * min(var(--fs, 1), 1.25));
    padding: 12px;
    border: 1px solid var(--line-subtle);
    border-radius: 14px;
    background: var(--surface-2);
    box-sizing: border-box;
    transition: border-color 120ms ease;
  }
  .lane.thin {
    flex-basis: 140px;
  }
  .lane.over {
    border-color: var(--tone, var(--line-strong));
  }
  .lh {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 2px 4px;
  }
  .ld {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--tone, var(--ink-4));
  }
  .tone-week { --tone: var(--ink-3); }
  .tone-usage { --tone: var(--usage); }
  .tone-critical { --tone: var(--critical); }
  .tone-warning { --tone: var(--warning); }
  .tone-good { --tone: var(--good); }
  .ln {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13px * var(--fs));
    font-weight: 600;
  }
  .lc {
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .cards {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .bcard {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 6px 10px 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface-1);
  }
  .bcard[draggable='true'] {
    cursor: grab;
  }
  .bcard.dragging {
    opacity: 0.4;
  }
  .busy .bcard {
    cursor: progress;
  }
  .bcard.done .ct {
    color: var(--ink-3);
  }
  .ctop {
    display: flex;
    align-items: flex-start;
    gap: 4px;
  }
  .ct {
    flex: 1;
    min-width: 0;
    padding-top: 2px;
    font-size: calc(13px * var(--fs));
    line-height: calc(19px * var(--fs));
    overflow-wrap: anywhere;
  }
  .cmenu {
    flex: none;
    margin: -4px 0 -4px;
    color: var(--ink-3);
  }
  /* With a mouse the menu button shows on hover or focus; on touch it is always there. */
  @media (hover: hover) and (pointer: fine) {
    .cmenu {
      opacity: 0;
    }
    .bcard:hover .cmenu,
    .cmenu:focus-visible,
    .cmenu[aria-expanded='true'] {
      opacity: 1;
    }
  }
  .cs {
    font-size: calc(11.5px * var(--fs));
    color: var(--ink-3);
  }
  .ctry {
    display: flex;
  }
  .slot {
    flex: none;
    height: 3px;
    margin: -2px 2px;
    border-radius: 2px;
    background: var(--tone, var(--accent, var(--ink-2)));
  }
  .none {
    display: grid;
    place-items: center;
    min-height: 64px;
    padding: 12px;
    border: 1px dashed var(--line-strong);
    border-radius: 10px;
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .addbtn {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 0 8px;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--ink-3);
    font: inherit;
    font-size: calc(12.5px * var(--fs));
    cursor: pointer;
    text-align: left;
  }
  .addbtn:hover,
  .addbtn:focus-visible {
    background: var(--surface-1);
    color: var(--ink-1);
  }
  .add {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .add textarea {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
    padding: 8px 10px;
    border: 1px solid var(--line-strong);
    border-radius: 10px;
    background: var(--surface-1);
    color: var(--ink-1);
    font: inherit;
    font-size: calc(13px * var(--fs));
    line-height: calc(19px * var(--fs));
  }
  .add-acts {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  @media (max-width: 767.98px) {
    .lane {
      flex-basis: 220px;
      min-height: 280px;
    }
    .addbtn {
      min-height: 44px;
    }
  }
</style>
