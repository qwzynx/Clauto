<script lang="ts">
  import { tick } from 'svelte';
  import type { AppState, WaitingTask } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import Popover from '../../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../../ui/Menu.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import { acceptCard, cancelNote, cardPending, skipCard, skipCheck, steer, stopWaitingCard } from '../../lib/actions.ts';
  import { monogram } from '../../lib/monogram.ts';
  import { projectIcon } from '../../lib/projectIcon.ts';

  // The cards that are unfinished but not in hand: set aside until their provider has room again, waiting for the
  // checkout, or left over while autopilot is off. Each says what it waits for, and can be left a note, skipped,
  // taken as it is or stopped without touching the others.
  let { s }: { s: AppState } = $props();

  const waiting = $derived(s.autopilot.waiting ?? []);
  const busy = $derived(cardPending.skip || cardPending.act || cardPending.steer);

  let menuFor = $state<number | null>(null);
  let open = $state(false);
  let anchor = $state<HTMLElement | null>(null);
  /** The card whose note box is open, and what is typed there. */
  let noting = $state<number | null>(null);
  let note = $state('');
  /** The card Stop was chosen for: it asks first, since the card goes to Blocked. */
  let stopping = $state<number | null>(null);
  let noteEl = $state<HTMLTextAreaElement>();

  const itemsFor = (w: WaitingTask): MenuItem[] => [
    { id: 'note', label: w.note ? 'Add to its note' : 'Leave a note', description: 'It goes with the card when it continues.', icon: 'pencil', disabled: busy },
    ...(w.checkOwed ? [{ id: 'uncheck', label: 'Skip its check', description: 'When it continues, it goes straight to the tests.', icon: 'arrow', disabled: busy }] : []),
    { id: 'skip', label: 'Skip this card', description: 'Its work so far is kept on its branch. The card goes to the Backlog.', icon: 'arrow', disabled: busy },
    { id: 'accept', label: 'Take it as it is', description: 'Commit what it has done so far and move the card to Testing.', icon: 'check', disabled: busy },
    { id: 'stop', label: 'Stop it…', description: 'Give up on the card. It goes to Blocked.', icon: 'stop', danger: true, separator: true, disabled: busy },
  ];
  const current = $derived(waiting.find((w) => w.taskId === menuFor) ?? null);

  function show(w: WaitingTask, el: HTMLElement) {
    anchor = el;
    menuFor = w.taskId;
    open = true;
  }

  async function select(item: MenuItem) {
    const w = current;
    open = false;
    if (!w) return;
    if (item.id === 'note') {
      noting = w.taskId;
      stopping = null;
      note = '';
      await tick();
      noteEl?.focus();
    } else if (item.id === 'stop') {
      stopping = w.taskId;
      noting = null;
    } else if (item.id === 'skip') void skipCard(w.taskId);
    else if (item.id === 'accept') void acceptCard(w.taskId);
    else if (item.id === 'uncheck') void skipCheck(w.taskId);
  }

  async function send(w: WaitingTask) {
    if (!note.trim()) return;
    if (await steer(note, w.taskId)) {
      note = '';
      noting = null;
    }
  }
  async function stop(w: WaitingTask) {
    if (await stopWaitingCard(w.taskId)) stopping = null;
  }
  const projectOf = (id: number) => s.projects.find((p) => p.id === id) ?? null;
</script>

{#if waiting.length}
  <section class="wait" aria-labelledby="ap-wait-h">
    <h3 id="ap-wait-h" class="wh">Waiting to continue<span class="n tabular">{waiting.length}</span></h3>
    <ul>
      {#each waiting as w (w.taskId)}
        {@const p = projectOf(w.projectId)}
        {@const mark = p ? monogram(p.name) : null}
        <li>
          <div class="row">
            {#if p && mark}<span class="mono sm" style="--c: {mark.color}" aria-hidden="true" use:projectIcon={p.id}>{mark.letters}</span>{/if}
            <span class="main">
              <span class="t" title={w.title}>{w.title}</span>
              <span class="why" title={w.why}>{w.why}{#if w.pick} · {w.pick}{/if}</span>
            </span>
            <button
              type="button"
              class="btn btn-ghost btn-icon btn-sm"
              aria-haspopup="menu"
              aria-expanded={open && menuFor === w.taskId}
              aria-label="What to do with {w.title}"
              onclick={(e) => (open && menuFor === w.taskId ? (open = false) : show(w, e.currentTarget))}
            ><Icon name="more" size={15} /></button>
          </div>
          {#if w.note}
            <p class="noted">
              <Icon name="pencil" size={12} /><span class="nt" title={w.note}>Your note: {w.note}</span>
              <button type="button" class="btn btn-ghost btn-xs" onclick={() => cancelNote(w.taskId)} disabled={busy}>Take back</button>
            </p>
          {/if}
          {#if noting === w.taskId}
            <form class="act" onsubmit={(e) => { e.preventDefault(); void send(w); }}>
              <textarea
                bind:this={noteEl}
                bind:value={note}
                class="input"
                rows="2"
                maxlength="4000"
                placeholder="What should it know when it continues?"
                aria-label="Note for {w.title}"
                onkeydown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(w); } else if (e.key === 'Escape') noting = null; }}
              ></textarea>
              <span class="btns">
                <button type="button" class="btn btn-ghost btn-sm" onclick={() => (noting = null)}>Cancel</button>
                <button type="submit" class="btn btn-primary btn-sm" disabled={!note.trim() || cardPending.steer} aria-busy={cardPending.steer || undefined}>
                  {#if cardPending.steer}<Spinner size={14} />{/if}Keep note
                </button>
              </span>
            </form>
          {/if}
          {#if stopping === w.taskId}
            <div class="act" role="group" aria-label="Confirm stopping {w.title}">
              <p>Stop this card? It goes to Blocked with what it has done so far kept on its branch.</p>
              <span class="btns">
                <button type="button" class="btn btn-ghost btn-sm" onclick={() => (stopping = null)}>Keep it</button>
                <button type="button" class="btn btn-danger-solid btn-sm" onclick={() => stop(w)} disabled={cardPending.act} aria-busy={cardPending.act || undefined}>
                  {#if cardPending.act}<Spinner size={14} />{/if}Stop the card
                </button>
              </span>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </section>
  <Popover bind:open {anchor} placement="bottom-end" width={300} sheetOnPhone title={current?.title ?? 'Waiting card'} label="What to do with the waiting card">
    {#if current}<Menu items={itemsFor(current)} onselect={select} label="What to do with {current.title}" />{/if}
  </Popover>
{/if}

<style>
  .wait {
    padding: 0 20px 12px;
  }
  .wh {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-3);
  }
  .n {
    padding: 0 6px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--ink-2);
    font-weight: 500;
  }
  ul {
    display: grid;
    gap: 6px;
  }
  li {
    padding: 8px 10px;
    border-radius: var(--r-md);
    background: var(--surface-3);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .main {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .why {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 9px;
    font-weight: 700;
  }
  .noted {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
    min-width: 0;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-2);
  }
  .noted :global(svg) {
    flex: none;
    color: var(--ink-3);
  }
  .nt {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .act {
    display: grid;
    gap: 8px;
    margin-top: 8px;
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-2);
  }
  .act textarea.input {
    min-height: 56px;
    resize: vertical;
    padding: 8px 10px;
  }
  .btns {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
