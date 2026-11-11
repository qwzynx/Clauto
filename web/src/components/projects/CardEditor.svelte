<script lang="ts">
  import { untrack } from 'svelte';
  import type { CardView } from '../../../../shared/types.ts';
  import Dialog from '../../ui/Dialog.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import Icon from '../Icon.svelte';
  import Segmented from '../Segmented.svelte';

  // Edit one card: its title (with its tags) and its text. Lines that start with "↳" are Clauto's own history on the
  // card: they are shown apart, read only, and sent back after the edited text, so only the person's own text changes.
  // `save` resolves with an error message to show here (the text stays), or null once it is written.
  let { card, lane, save, onclose }: { card: CardView; lane: string; save: (title: string, body: string) => Promise<string | null>; onclose: () => void } = $props();

  const isHistory = (line: string) => line.trimStart().startsWith('↳');
  const split = (body: string) => {
    const lines = body.split('\n');
    return { own: lines.filter((l) => !isHistory(l)).join('\n').replace(/\s+$/, ''), history: lines.filter(isHistory) };
  };

  // What the card was when the dialog opened: the editor works on a copy.
  const start = untrack(() => split(card.body));
  const history = start.history;
  const first = untrack(() => ({ title: card.title, text: start.own }));

  let open = $state(true);
  let title = $state(first.title);
  let text = $state(first.text);
  let saving = $state(false);
  let failed = $state('');
  let confirmClose = $state(false);

  const dirty = $derived(title !== first.title || text !== first.text);
  const valid = $derived(!!title.trim());

  // The chat tags: written in the title, one at most.
  const CHAT = /\s*#(same-chat|new-chat)\b/g;
  const chat = $derived(/#same-chat\b/.test(title) ? 'same' : /#new-chat\b/.test(title) ? 'new' : 'none');
  function setChat(v: 'none' | 'same' | 'new') {
    const bare = title.replace(CHAT, '').trim();
    title = v === 'none' ? bare : `${bare} #${v}-chat`.trim();
  }
  const chatOptions = [
    ['none', 'Project default'],
    ['same', 'Same chat'],
    ['new', 'New chat'],
  ] as const;

  async function submit() {
    if (saving || !valid || !dirty) return;
    saving = true;
    failed = '';
    const own = text.replace(/\s+$/, '');
    const body = [...(own ? [own] : []), ...history].join('\n');
    const err = await save(title.replace(/\s+/g, ' ').trim(), body);
    saving = false;
    if (err) failed = err;
    else open = false;
  }

  function requestClose() {
    if (saving) return;
    if (dirty) confirmClose = true;
    else open = false;
  }

  function onkeydown(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'Enter') {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (confirmClose) confirmClose = false;
      else requestClose();
    }
  }
</script>

<!-- Esc and Ctrl/Cmd+Enter, wherever the focus is in the dialog. -->
<svelte:window {onkeydown} />

<Dialog bind:open title="Edit card" description={lane} size="md" dismissible={false} {onclose} id="card-editor">
  {#snippet headerActions()}
    <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Close" onclick={requestClose} disabled={saving}><Icon name="close" size={18} /></button>
  {/snippet}
  <div class="ed">
    <div class="f">
      <label class="lbl" for="ce-title">Title</label>
      <input id="ce-title" class="input" bind:value={title} maxlength="500" autocomplete="off" readonly={saving} aria-invalid={!valid || undefined} />
      {#if !valid}<p class="err-inline" role="alert"><Icon name="alert" size={14} />A card needs a title.</p>{/if}
    </div>
    <div class="f">
      <span class="lbl" id="ce-chat-l">Chat</span>
      <Segmented size="sm" label="Chat" options={chatOptions} value={chat} onchange={setChat} disabled={saving} />
      <p class="help">Same chat carries on in the chat and branch of the card autopilot finished just before this one; New chat starts its own. Added to the title as #same-chat or #new-chat. The project default decides otherwise.</p>
    </div>
    <div class="f">
      <label class="lbl" for="ce-body">Text</label>
      <textarea id="ce-body" class="input input-mono body" bind:value={text} spellcheck="false" autocapitalize="off" autocomplete="off" readonly={saving} placeholder="Details, notes, links"></textarea>
    </div>
    {#if history.length}
      <div class="f">
        <span class="lbl" id="ce-hist-l">History</span>
        <ul class="hist" aria-labelledby="ce-hist-l">
          {#each history as h, i (i)}<li>{h.trim()}</li>{/each}
        </ul>
        <p class="help">Clauto writes these. They stay with the card as they are.</p>
      </div>
    {/if}
    {#if failed}<p class="fail" role="alert"><Icon name="alert" size={16} /><span>{failed}</span></p>{/if}
  </div>
  {#snippet footer()}
    {#if confirmClose}
      <span class="status warn">Discard your changes?</span>
      <button type="button" class="btn btn-ghost" onclick={() => (confirmClose = false)}>Keep editing</button>
      <button type="button" class="btn btn-danger-solid" onclick={() => ((confirmClose = false), (open = false))}>Discard</button>
    {:else}
      <span class="status">{dirty ? 'Unsaved changes' : ''}</span>
      <button type="button" class="btn btn-ghost" onclick={requestClose} disabled={saving}>Cancel</button>
      <button type="button" class="btn btn-primary" onclick={submit} disabled={!dirty || !valid || saving} aria-busy={saving || undefined}>{#if saving}<Spinner size={16} />{/if}Save</button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .ed {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  .f {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
  }
  .f > :global(.input) {
    width: 100%;
  }
  .lbl {
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .help {
    max-width: 64ch;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
  }
  .body {
    display: block;
    min-height: 140px;
    padding: 10px 12px;
    resize: vertical;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
  }
  @media (pointer: coarse) {
    .body {
      font-size: max(16px, calc(13px * var(--fs, 1))); /* iOS zooms the page on focus below 16px */
    }
  }
  .hist {
    width: 100%;
    margin: 0;
    padding: 8px 12px;
    list-style: none;
    border-radius: var(--r-md);
    background: var(--surface-2);
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  .err-inline {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--critical-ink);
  }
  .fail {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--warning-wash);
    color: var(--warning-ink);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .fail :global(svg) {
    flex-shrink: 0;
    margin-top: 1.5px;
  }
  .status {
    margin-right: auto;
    align-self: center;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .status.warn {
    color: var(--warning-ink);
    font-weight: 550;
  }
</style>
