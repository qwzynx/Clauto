<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { Project } from '../../../../shared/types.ts';
  import { api, ApiError } from '../../lib/api.ts';
  import { toast } from '../../lib/store.svelte.ts';
  import Dialog from '../../ui/Dialog.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import Icon from '../Icon.svelte';

  // The project's board file as plain text. Saving writes the whole file, like an edit in Obsidian: the cards it
  // moves show up in the board history. A file dropped on the editor replaces the text, to look over before saving.
  let { project, onsaved, onclose }: { project: Project; onsaved?: () => void; onclose: () => void } = $props();

  type BoardFile = { path: string; text: string; version: string };

  let open = $state(true);
  let file = $state<BoardFile | null>(null);
  let text = $state('');
  let failed = $state<string | null>(null);
  let saving = $state(false);
  let conflict = $state<string | null>(null);
  let confirmClose = $state(false);
  let dropHover = $state(false);
  let area = $state<HTMLTextAreaElement | null>(null);
  // Tab types a tab character in the text. Esc lets go of it first, so the keyboard can leave the box; a second Esc closes.
  let captureTab = $state(true);

  const dirty = $derived(!!file && text !== file.text);
  const lines = $derived(text ? text.split('\n').length : 0);

  onMount(() => {
    load();
  });

  async function load() {
    failed = null;
    conflict = null;
    try {
      file = await api.get<BoardFile>(`/projects/${project.id}/board/file`);
      text = file.text;
      await tick();
      area?.focus({ preventScroll: true });
      area?.setSelectionRange(0, 0);
    } catch (e) {
      failed = (e as Error).message;
    }
  }

  async function save(force = false) {
    if (!file || saving) return;
    saving = true;
    try {
      // "Save anyway" after a conflict: write over the newer file, so name its version.
      const version = force ? (await api.get<BoardFile>(`/projects/${project.id}/board/file`)).version : file.version;
      file = await api.put<BoardFile>(`/projects/${project.id}/board/file`, { text, version });
      conflict = null;
      toast('info', 'Board saved', project.name);
      onsaved?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) conflict = e.message;
      else toast('error', 'Could not save the board', (e as Error).message);
    } finally {
      saving = false;
    }
  }

  function requestClose() {
    if (saving) return;
    if (dirty) confirmClose = true;
    else open = false;
  }

  function onkeydown(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (dirty) save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (confirmClose) confirmClose = false;
      else if (captureTab && e.target === area) captureTab = false;
      else requestClose();
    } else if (e.key === 'Tab' && captureTab && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.target === area && area) {
      // A tab character, as Obsidian's cards indent with one. Shift+Tab, or Esc then Tab, moves the focus on.
      e.preventDefault();
      area.setRangeText('\t', area.selectionStart, area.selectionEnd, 'end');
      text = area.value;
    }
  }

  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  function ondragover(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    dropHover = true;
  }
  async function ondrop(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dropHover = false;
    const f = e.dataTransfer?.files[0];
    if (!f || !file) return;
    if (!/\.(md|markdown)$/i.test(f.name)) return toast('error', 'Not a Markdown file', `${f.name}: drop a .md file to put its text in the editor.`);
    text = await f.text();
    toast('info', `${f.name} is in the editor`, 'Save to write it to the board file.');
  }
</script>

<!-- Esc, Ctrl+S, and Tab in the text, wherever the focus is in the dialog. -->
<svelte:window {onkeydown} />

<Dialog bind:open title="Edit board · {project.name}" description={file?.path} size="lg" full dismissible={false} {onclose} id="board-editor">
  {#snippet headerActions()}
    <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Close" onclick={requestClose} disabled={saving}><Icon name="close" size={18} /></button>
  {/snippet}
  <!-- A file dropped anywhere on the editor; the controls inside have their own keyboard access. -->
  <div class="editor" role="presentation" {ondragover} ondragleave={() => (dropHover = false)} {ondrop}>
    {#if failed}
      <p class="err" role="alert"><Icon name="circle-x" size={16} /><span>{failed}</span></p>
      <button type="button" class="btn btn-secondary btn-sm" onclick={load}><Icon name="refresh" size={15} />Try again</button>
    {:else if !file}
      <div class="loading" aria-busy="true"><Spinner size={20} /></div>
    {:else}
      <div class="wrap" class:hover={dropHover}>
        <textarea
          bind:this={area}
          bind:value={text}
          class="input input-mono text"
          aria-label="Board file text"
          spellcheck="false"
          autocapitalize="off"
          autocomplete="off"
          readonly={saving}
          onfocus={() => (captureTab = true)}
        ></textarea>
        {#if dropHover}<div class="drop" aria-hidden="true"><Icon name="file-text" size={18} />Drop to replace the text</div>{/if}
      </div>
      <p class="keys" aria-live="polite">{captureTab ? 'Tab types a tab character. Press Esc once to let Tab move on, again to close.' : 'Tab now moves on. Press Esc again to close.'}</p>
      {#if conflict}
        <div class="err" role="alert">
          <Icon name="alert" size={16} />
          <div class="conflict">
            <span>{conflict}</span>
            <div class="acts">
              <button type="button" class="btn btn-secondary btn-sm" onclick={load} disabled={saving}><Icon name="refresh" size={15} />Reload, lose my edits</button>
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => save(true)} disabled={saving}>Save mine anyway</button>
            </div>
          </div>
        </div>
      {/if}
    {/if}
  </div>
  {#snippet footer()}
    {#if confirmClose}
      <span class="status warn">Discard your changes?</span>
      <button type="button" class="btn btn-ghost" onclick={() => (confirmClose = false)}>Keep editing</button>
      <button type="button" class="btn btn-danger-solid" onclick={() => ((confirmClose = false), (open = false))}>Discard</button>
    {:else}
      <span class="status tabular">{#if file}{dirty ? 'Unsaved changes' : 'Saved'} · {lines} {lines === 1 ? 'line' : 'lines'}{/if}</span>
      <button type="button" class="btn btn-ghost" onclick={requestClose} disabled={saving}>Close</button>
      <button type="button" class="btn btn-primary" onclick={() => save()} disabled={!dirty || saving} aria-busy={saving || undefined}>{#if saving}<Spinner size={16} />{/if}Save</button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .editor {
    display: flex;
    flex-direction: column;
    gap: 10px;
    height: 100%;
    min-height: 0;
  }
  .loading {
    display: grid;
    place-items: center;
    height: min(60dvh, 520px);
  }
  .wrap {
    position: relative;
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .text {
    display: block;
    width: 100%;
    height: min(60dvh, 520px);
    padding: 12px 14px;
    resize: vertical;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    tab-size: 4;
    white-space: pre;
    overflow: auto;
  }
  @media (pointer: coarse) {
    .text {
      font-size: max(16px, calc(13px * var(--fs, 1))); /* iOS zooms the page on focus below 16px */
    }
  }
  .drop {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 2px dashed var(--usage);
    border-radius: var(--radius-control, var(--r-md));
    background: var(--usage-wash);
    color: var(--usage-ink);
    font-weight: 550;
    pointer-events: none;
  }
  .keys {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .err {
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
  .err :global(svg) {
    flex-shrink: 0;
    margin-top: 1.5px;
  }
  .conflict {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .acts .btn {
    color: var(--ink-1);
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
  /* The dialog's description is the file path: keep it on one line. */
  :global(#board-editor-desc) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
  }
</style>
