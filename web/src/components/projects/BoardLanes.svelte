<script lang="ts">
  import { tick } from 'svelte';
  import type { BoardView, CardView, Project } from '../../../../shared/types.ts';
  import { LANES } from '../../../../shared/types.ts';
  import { api, ApiError } from '../../lib/api.ts';
  import { app, simple, toast } from '../../lib/store.svelte.ts';
  import { continueCard } from '../../lib/actions.ts';
  import Icon from '../Icon.svelte';
  import TryButton from '../TryButton.svelte';
  import Popover from '../../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../../ui/Menu.svelte';
  import Dialog from '../../ui/Dialog.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import CardEditor from './CardEditor.svelte';
  import CardRunDialog from './CardRunDialog.svelte';
  import { tooltip } from '../../lib/tooltip.ts';

  // The project's board as lanes of cards the person can rearrange: drag a card to another place or lane, add one
  // at the bottom of a lane, or open a card's menu to move it (the way on a phone, where cards can't be dragged) or
  // delete it. Each edit is written to the board file at once, like an edit made in Obsidian.
  let { project, board = $bindable(), reload }: { project: Project; board: BoardView; reload: () => void } = $props();

  const TONE: Record<string, string> = { 'this week': 'week', doing: 'usage', blocked: 'critical', testing: 'warning', done: 'good' };
  const key = (name: string) => name.toLowerCase();

  /** A card as the board showed it: the server checks it is still there before it changes anything. */
  type Ref = { lane: string; index: number; title: string };

  // One edit at a time: the next is named by where the board shows its card, which is only sure once the last is written.
  // An edit asked for meanwhile waits its turn and runs on the board the last one returned; if its card is no longer
  // where it was, it is not made and the person is told.
  let busy = $state(false);
  const waiting: (() => void)[] = [];
  type Failure = { error: string; status: number | null };
  const DROPPED = Symbol('dropped');
  async function exclusive(still: (() => boolean) | null, job: () => Promise<Failure | null>): Promise<Failure | null | typeof DROPPED> {
    if (busy) await new Promise<void>((go) => waiting.push(go));
    else busy = true;
    try {
      if (still && !still()) return DROPPED;
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy = false;
    }
  }
  const stillThere = (ref: Ref) => () => board.lanes.find((l) => key(l.name) === key(ref.lane))?.cards[ref.index]?.title === ref.title;
  async function send(path: string, body: unknown, optimistic?: () => void): Promise<Failure | null> {
    optimistic?.();
    try {
      board = await api.post<BoardView>(`/projects/${project.id}/board/cards${path}`, body);
      return null;
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null;
      if ((status !== null && status !== 400) || optimistic) reload();
      return { error: (e as Error).message, status };
    }
  }
  async function edit(path: string, body: unknown, failed: string, optimistic?: () => void, ref?: Ref) {
    const r = await exclusive(ref ? stillThere(ref) : null, () => send(path, body, optimistic));
    if (r === DROPPED) {
      toast('info', 'Not done', 'The board changed before this edit could be made, so it was left out.');
      return false;
    }
    if (r) {
      toast('error', failed, r.error);
      return false;
    }
    return true;
  }
  /** For a dialog: the error to show beside the person's text (which stays), or null once it is written. */
  async function submit(path: string, body: unknown, ref: Ref): Promise<string | null> {
    const r = await exclusive(stillThere(ref), () => send(path, body));
    if (r === DROPPED) {
      reload();
      return 'The board changed, so this card is no longer where it was. The board has been reloaded; your text is still here.';
    }
    if (!r) return null;
    return r.status === 409 ? `${r.error} The board has been reloaded; your text is still here.` : r.error;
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
    void edit('/move', { card: from, to, index }, 'Could not move the card', () => moveLocally(from, to, index), from);
  }

  // A card with nothing but a title is deleted at once, with Undo in the toast. One with text, history or an id (autopilot
  // has worked on it) is asked about first, since its notes and history go with it and can't be put back.
  const plain = (c: CardView) => !c.id && !c.body.trim();
  let confirmDelete = $state<{ ref: Ref; card: CardView } | null>(null);
  let deleteOpen = $state(false);
  let deleting = $state(false);
  async function remove(ref: Ref, card: CardView) {
    if (!plain(card)) {
      confirmDelete = { ref, card };
      deleteOpen = true;
      return;
    }
    const ok = await edit('/delete', { card: ref }, 'Could not delete the card', () => {
      board.lanes.find((l) => key(l.name) === key(ref.lane))?.cards.splice(ref.index, 1);
    }, ref);
    if (ok) toast('info', 'Card deleted', ref.title, { action: { label: 'Undo', run: () => restore(ref) } });
  }
  async function reallyDelete() {
    if (!confirmDelete || deleting) return;
    const { ref } = confirmDelete;
    deleting = true;
    const ok = await edit('/delete', { card: ref }, 'Could not delete the card', () => {
      board.lanes.find((l) => key(l.name) === key(ref.lane))?.cards.splice(ref.index, 1);
    }, ref);
    deleting = false;
    if (ok) {
      deleteOpen = false;
      toast('info', 'Card deleted', ref.title);
    }
  }
  /** Undo of a delete: the card comes back at the bottom of its lane, then is moved to the place it had. */
  async function restore(ref: Ref) {
    if (!(await edit('', { lane: ref.lane, title: ref.title }, 'Could not bring the card back'))) return;
    const cards = board.lanes.find((l) => key(l.name) === key(ref.lane))?.cards;
    const at = (cards?.length ?? 1) - 1;
    if (at > ref.index) await edit('/move', { card: { lane: ref.lane, index: at, title: ref.title }, to: ref.lane, index: ref.index }, 'The card is back, but not in its old place');
  }

  // --- the dialogs of the card menu ---
  let editor = $state<{ ref: Ref; card: CardView } | null>(null);
  const saveCard = (ref: Ref) => (title: string, body: string) => submit('/edit', { card: ref, title, body }, ref);
  let answering = $state<{ ref: Ref } | null>(null);
  let answerOpen = $state(false);
  let answer = $state('');
  let answerError = $state('');
  let answerBusy = $state(false);
  async function sendAnswer() {
    const a = answer.trim();
    if (!answering || !a || answerBusy) return;
    answerBusy = true;
    answerError = '';
    const err = await submit('/answer', { card: answering.ref, answer: a }, answering.ref);
    answerBusy = false;
    if (err) answerError = err;
    else {
      answerOpen = false;
      toast('info', 'Sent back to This week', answering.ref.title);
    }
  }
  function runNext(ref: Ref) {
    void edit('/run-next', { card: ref }, 'Could not run it next', undefined, ref).then((ok) => ok && toast('info', 'Next up', `${ref.title} is first in This week.`));
  }
  // Running a card yourself: the dialog for it, and the card's task when it stopped partway and can continue.
  let running = $state<{ ref: Ref; card: CardView } | null>(null);
  let runOpen = $state(false);
  function waitingTask(title: string): number | null {
    const a = app.state?.autopilot;
    if (!a) return null;
    const paused = a.mode === 'paused' && a.current?.projectId === project.id && a.current.title === title ? a.current.taskId : 0;
    return paused || (a.waiting.find((w) => w.projectId === project.id && w.title === title)?.taskId ?? null);
  }
  const working = $derived(app.state?.autopilot.current?.projectId === project.id && (app.state.autopilot.mode === 'working' || app.state.autopilot.mode === 'pausing') ? app.state.autopilot.current.title : null);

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
  let menu = $state<{ ref: Ref; card: CardView; count: number; anchor: HTMLElement } | null>(null);
  let menuOpen = $state(false);
  const menuItems = $derived.by((): MenuItem[] => {
    if (!menu) return [];
    const { ref, count, card } = menu;
    const mine = key(ref.lane) === 'doing' && working === card.title;
    // A plain list gets Clauto's lanes when a card first goes there, so they're all offered.
    const lanes = board.format === 'list' ? [...LANES] : board.lanes.map((l) => l.name);
    const waits = !mine && waitingTask(card.title) !== null;
    const done = key(ref.lane) === 'done';
    return [
      { id: 'edit', label: 'Edit', icon: 'pencil' },
      ...(waits ? [{ id: 'continue', label: 'Continue', icon: 'play' }] : []),
      ...(mine || waits || done ? [] : [{ id: 'run', label: simple() ? 'Run…' : 'Run now…', icon: 'play' }]),
      ...(mine || simple() ? [] : [{ id: 'next', label: 'Run next', icon: 'arrow-up' }]),
      ...(key(ref.lane) === 'blocked' ? [{ id: 'answer', label: 'Answer & retry', icon: 'send' }] : []),
      { id: 'top', label: 'Move to top', icon: 'arrow-up', disabled: ref.index === 0 },
      { id: 'bottom', label: 'Move to bottom', icon: 'arrow-down', disabled: ref.index >= count - 1 },
      ...lanes.filter((n) => key(n) !== key(ref.lane)).map((n, i) => ({ id: `lane:${n}`, label: n, icon: 'arrow', group: 'Move to', separator: i === 0 })),
      { id: 'delete', label: 'Delete card', icon: 'trash', danger: true, separator: true },
    ];
  });
  function openMenu(e: MouseEvent, ref: Ref, card: CardView, count: number) {
    menu = { ref, card, count, anchor: e.currentTarget as HTMLElement };
    menuOpen = true;
  }
  function pick(item: MenuItem) {
    menuOpen = false;
    if (!menu) return;
    const { ref, count, card } = menu;
    if (item.id === 'edit') editor = { ref, card };
    else if (item.id === 'next') runNext(ref);
    else if (item.id === 'run') {
      running = { ref, card };
      runOpen = true;
    } else if (item.id === 'continue') {
      const id = waitingTask(card.title);
      if (id) void continueCard(id);
    }
    else if (item.id === 'answer') {
      answering = { ref };
      answer = '';
      answerError = '';
      answerOpen = true;
    } else if (item.id === 'top') move(ref, ref.lane, 0);
    else if (item.id === 'bottom') move(ref, ref.lane, count - 1);
    else if (item.id === 'delete') void remove(ref, card);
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
              <button type="button" class="ct ctbtn" onclick={() => (editor = { ref: { lane: l.name, index: i, title: c.title }, card: c })}>{c.title}</button>
              {#if simple() && key(l.name) === 'this week' && working !== c.title}
                <button
                  type="button"
                  class="cmenu btn btn-ghost btn-icon btn-sm"
                  aria-label="Run {c.title}"
                  use:tooltip={'Run this card: write its prompt, pick a model'}
                  disabled={busy}
                  onclick={() => {
                    running = { ref: { lane: l.name, index: i, title: c.title }, card: c };
                    runOpen = true;
                  }}
                ><Icon name="play" size={14} /></button>
              {/if}
              <button
                type="button"
                class="cmenu btn btn-ghost btn-icon btn-sm"
                aria-label="Edit, move or delete {c.title}"
                aria-haspopup="menu"
                aria-expanded={menuOpen && menu?.ref.lane === l.name && menu.ref.index === i}
                disabled={busy}
                onclick={(e) => openMenu(e, { lane: l.name, index: i, title: c.title }, c, count)}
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

{#if running}
  {#key running.ref.title + running.ref.index}
    <CardRunDialog bind:open={runOpen} {project} card={running.card} ref={running.ref} onclose={() => (running = null)} />
  {/key}
{/if}

{#if editor}
  {#key editor.ref.title + editor.ref.index}
    <CardEditor card={editor.card} lane={editor.ref.lane} save={saveCard(editor.ref)} onclose={() => (editor = null)} />
  {/key}
{/if}

<Dialog bind:open={answerOpen} title="Answer and retry" description={answering?.ref.title} size="sm" dismissible={!answerBusy}>
  <div class="ans">
    <label class="alabel" for="answer-text">What it needs to know</label>
    <textarea id="answer-text" class="input" rows="5" bind:value={answer} maxlength="4000" readonly={answerBusy} onkeydown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void sendAnswer(); } }}></textarea>
    <p class="ahelp">Added to the card, which then goes to the top of This week for another try.</p>
    {#if answerError}<p class="aerr" role="alert"><Icon name="alert" size={15} /><span>{answerError}</span></p>{/if}
  </div>
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (answerOpen = false)} disabled={answerBusy}>Cancel</button>
    <button type="button" class="btn btn-primary" onclick={sendAnswer} disabled={!answer.trim() || answerBusy} aria-busy={answerBusy || undefined}>{#if answerBusy}<Spinner size={16} />{/if}Answer &amp; retry</button>
  {/snippet}
</Dialog>

<Dialog bind:open={deleteOpen} title="Delete this card?" description={confirmDelete?.ref.title} size="sm" dismissible={!deleting}>
  <p class="adel">Its notes and history go with it, and it can't be brought back.</p>
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (deleteOpen = false)} disabled={deleting}>Keep it</button>
    <button type="button" class="btn btn-danger-solid" onclick={reallyDelete} disabled={deleting} aria-busy={deleting || undefined}>{#if deleting}<Spinner size={16} />{/if}Delete card</button>
  {/snippet}
</Dialog>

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
  .ctbtn {
    padding-block: 2px 0;
    border: 0;
    border-radius: 4px;
    background: none;
    color: inherit;
    font: inherit;
    font-size: calc(13px * var(--fs));
    line-height: calc(19px * var(--fs));
    text-align: left;
    cursor: pointer;
  }
  .ctbtn:hover {
    text-decoration: underline;
    text-decoration-color: var(--line-strong);
    text-underline-offset: 3px;
  }
  .ans {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .alabel {
    font-size: calc(13px * var(--fs));
    font-weight: 550;
  }
  .ans textarea {
    width: 100%;
    box-sizing: border-box;
    padding: 8px 10px;
    resize: vertical;
  }
  @media (pointer: coarse) {
    .ans textarea {
      font-size: max(16px, calc(13px * var(--fs)));
    }
  }
  .ahelp,
  .adel {
    font-size: calc(13px * var(--fs));
    line-height: calc(19px * var(--fs));
    color: var(--ink-3);
  }
  .adel {
    color: var(--ink-1);
  }
  .aerr {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 8px 10px;
    border-radius: var(--r-md);
    background: var(--warning-wash);
    color: var(--warning-ink);
    font-size: calc(13px * var(--fs));
    overflow-wrap: anywhere;
  }
  .aerr :global(svg) {
    flex: none;
    margin-top: 2px;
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
