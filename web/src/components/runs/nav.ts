import { go } from '../../lib/router.svelte.ts';
import { ui } from '../../lib/store.svelte.ts';

// Go to the dashboard and put the cursor in the composer. The bump waits a beat so the composer
// exists when it happens (from another page it is not mounted yet).
export function writePrompt() {
  go('/');
  setTimeout(() => ui.focusComposer++, 60);
}

/** "Follow up": the next prompt continues run `id`. */
export function followUp(id: number) {
  ui.followUp = id;
  writePrompt();
}
