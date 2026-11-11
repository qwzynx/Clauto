import { tick } from 'svelte';
import { ui } from '../../lib/store.svelte.ts';

// Open the floating prompt window (it only exists while it is open) and put the cursor in it. It floats over
// whatever page is showing, so there is nowhere to navigate. Same three steps as newPrompt() in lib/commands.svelte.ts.
export async function writePrompt() {
  ui.composerOpen = true;
  ui.composerMin = false;
  await tick();
  ui.focusComposer++;
}

/** "Follow up": the next prompt continues run `id`. */
export function followUp(id: number) {
  ui.followUp = id;
  return writePrompt();
}
