<script lang="ts">
  import type { Project } from '../../../shared/types.ts';
  import { previewFor, openPreview, stopPreview, tryCard } from '../lib/preview.ts';
  import { go } from '../lib/router.svelte.ts';
  import { toast } from '../lib/store.svelte.ts';
  import Spinner from '../ui/Spinner.svelte';
  import Popover from '../ui/Popover.svelte';
  import Icon from './Icon.svelte';

  // Start a finished card's version of the app (its branch, with the project's run commands), open it, stop it.
  let { project, branch, cardId, title }: { project: Project; branch?: string; cardId?: string | null; title: string } = $props();

  let busy = $state(false);
  let whyOpen = $state(false);
  let whyBtn = $state<HTMLButtonElement>();
  const preview = $derived(previewFor(project.id));
  const mine = $derived(!!preview && (branch ? preview.branch === branch : !!cardId && preview.cards.includes(cardId)));
  const live = $derived(mine && (preview!.state === 'preparing' || preview!.state === 'running'));

  async function start() {
    if (!project.runCommands.length) {
      toast('info', 'Add a run command first', `Tell Clauto how to start ${project.name} under “Run” in its settings.`);
      go(`/projects/${project.id}`);
      return;
    }
    busy = true;
    await tryCard(project, branch ? { branch } : { cardId: cardId ?? undefined }, title);
    busy = false;
  }
  async function stop() {
    busy = true;
    await stopPreview(project.id);
    busy = false;
  }
</script>

<span class="try">
  {#if live && preview}
    {#if preview.url}
      <button type="button" class="btn btn-secondary btn-sm" onclick={() => openPreview(preview)} title="Open {preview.url}" aria-label="Open {title}">
        <Icon name="external" size={15} /><span class="lbl">Open</span>
      </button>
    {:else if preview.mode === 'desktop' && preview.state === 'running'}
      <span class="status" title="The app runs on the computer running Clauto"><Icon name="play" size={14} />Running on desktop</span>
    {:else}
      <span class="status" title={preview.state === 'preparing' ? `Checking out ${preview.branch}` : `Running in ${preview.dir}`}>
        <Spinner size={13} label={preview.state === 'preparing' ? 'Checking out' : 'Starting'} /><span class="lbl" aria-hidden="true">{preview.state === 'preparing' ? 'Checking out…' : 'Starting…'}</span>
      </span>
    {/if}
    <button type="button" class="btn btn-ghost btn-icon btn-sm" onclick={stop} disabled={busy} aria-label="Stop {title}" title="Stop the app">
      <Icon name="stop" size={14} />
    </button>
  {:else}
    <button
      type="button"
      class="btn btn-secondary btn-sm"
      onclick={start}
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label="{mine ? 'Try again' : 'Try it'}: {title}"
      title="Start this version of the app to try it"
    >
      {#if busy}<Spinner size={14} />{:else}<Icon name="play" size={14} />{/if}<span class="lbl">{mine ? 'Try again' : 'Try it'}</span>
    </button>
    {#if mine && preview?.error}
      <!-- The reason it failed is text a keyboard or a finger can reach, not a hover title. -->
      <button bind:this={whyBtn} type="button" class="btn btn-ghost btn-sm why" aria-haspopup="dialog" aria-expanded={whyOpen} aria-label="Why it didn't start: {title}" onclick={() => (whyOpen = !whyOpen)}>
        <Icon name="alert" size={15} /><span class="lbl">Why?</span>
      </button>
      <Popover bind:open={whyOpen} anchor={whyBtn} placement="bottom-end" width={340} sheetOnPhone title="Why it didn't start" label="Why it didn't start">
        <pre class="why-text">{preview.error}</pre>
      </Popover>
    {/if}
  {/if}
</span>

<style>
  .try {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }
  .why {
    color: var(--warning-ink);
  }
  .why-text {
    margin: 0;
    padding: 12px;
    max-height: 40dvh;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 0 6px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
    white-space: nowrap;
  }
  /* On a phone the card title needs the room. */
  @media (max-width: 767.98px) {
    .lbl {
      display: none;
    }
    .try > .btn-secondary {
      width: var(--ctl-md);
      padding: 0;
    }
  }
</style>
