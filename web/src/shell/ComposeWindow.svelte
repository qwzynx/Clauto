<script lang="ts">
  import Composer from '../components/composer/Composer.svelte';
  import Icon from '../components/Icon.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { app, ui } from '../lib/store.svelte.ts';
  import { composerState } from '../components/composer/state.svelte.ts';

  // The prompt as a floating window, like a mail compose window: open it from anywhere (New prompt, "/", the palette),
  // keep reading the page under it, fold it down to its title bar while a run goes on. Folded, the composer stays
  // mounted, so the draft and the live output are still there when it opens again.
  const running = $derived(composerState.run !== null && !(composerState.run.id in app.finished));
  const close = () => (ui.composerOpen = false);
  const fold = () => (ui.composerMin = true);
  function key(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.stopPropagation();
    fold();
  }
</script>

{#if ui.composerOpen && app.state}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (Esc folds the window) -->
  <section class="cw" class:min={ui.composerMin} aria-label="New prompt" onkeydown={key}>
    {#if ui.composerMin}
      <div class="bar">
        <button type="button" class="open" onclick={() => (ui.composerMin = false)}>
          {#if running}<Spinner size={14} />{:else}<Icon name="pencil" size={15} />{/if}
          <span>{running ? 'Prompt running' : 'New prompt'}</span>
          <Icon name="chevron-up" size={15} />
        </button>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Close the prompt window" onclick={close}><Icon name="close" size={16} /></button>
      </div>
    {/if}
    <div class="body" hidden={ui.composerMin}>
      <Composer s={app.state} class="cw-composer" onminimize={fold} onclose={close} />
    </div>
  </section>
{/if}

<style>
  .cw {
    position: fixed;
    right: 20px;
    bottom: calc(var(--tabbar-h, 0px) + 14px);
    z-index: 26;
    width: min(600px, calc(100vw - 40px));
    max-height: calc(100dvh - var(--tabbar-h, 0px) - 40px);
    overflow: auto;
    overscroll-behavior: contain;
    border-radius: 16px;
    box-shadow: var(--e3);
    animation: rise var(--dur-3) var(--ease-out) backwards;
    --rise: 10px;
  }
  .cw :global(.cw-composer > .panel) {
    border-color: var(--line-strong);
    background: var(--surface-raised);
  }
  .cw.min {
    width: min(320px, calc(100vw - 40px));
    overflow: visible;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px 4px 4px;
    border: 1px solid var(--line-strong);
    border-radius: 14px;
    background: var(--surface-raised);
  }
  .open {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    padding: 0 10px;
    border-radius: 10px;
    color: var(--ink-1);
    font-weight: 600;
    text-align: left;
  }
  .open > span {
    flex: 1;
  }
  .open:hover {
    background: var(--hover);
  }
  @media (max-width: 767.98px) {
    .cw,
    .cw.min {
      left: 8px;
      right: 8px;
      width: auto;
      bottom: calc(var(--tabbar-h, 0px) + 8px);
    }
  }
</style>
