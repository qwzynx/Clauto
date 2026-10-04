<script lang="ts">
  import Dialog from '../ui/Dialog.svelte';
  import { held, leaveAnyway, stay } from '../lib/router.svelte.ts';

  // A page with unsaved changes (Settings, a project) asked the router to hold a navigation (lib/router.svelte.ts).
  // The dialog is open exactly while one is held: Esc, ✕ and "Keep editing" stay; "Leave" carries on.
</script>

<Dialog
  bind:open={() => held.hash !== null, (v) => !v && stay()}
  title="Leave without saving?"
  description="You have changes on this page that haven't been saved. Leaving discards them."
  size="sm"
  sheet="never"
>
  <p class="note">Choose “Keep editing” to go back and save them first.</p>
  {#snippet footer()}
    <button type="button" class="btn btn-secondary" onclick={stay}>Keep editing</button>
    <button type="button" class="btn btn-danger-solid" onclick={leaveAnyway}>Leave without saving</button>
  {/snippet}
</Dialog>

<style>
  .note {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
</style>
