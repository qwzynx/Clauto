<script lang="ts">
  import type { MergeConflict } from '../../../shared/types.ts';
  import { conflictCommands } from '../../../shared/merge.ts';
  import { copyText } from '../lib/clipboard.ts';
  import { simple, toast } from '../lib/store.svelte.ts';
  import Icon from './Icon.svelte';
  import Segmented from './Segmented.svelte';

  let { conflict, refreshing = false, onrefresh }: { conflict: MergeConflict; refreshing?: boolean; onrefresh: () => void } = $props();
  let shell = $state<'powershell' | 'sh'>(/Win/.test(navigator.platform) ? 'powershell' : 'sh');
  const commands = $derived(conflictCommands(conflict, shell));

  async function copy(command: string) {
    if (await copyText(command)) toast('info', 'Commands copied', 'Run them in a terminal in the project repository.');
    else toast('error', 'Could not copy', 'Select and copy the commands below.');
  }
</script>

<details class="conflict-help">
  <summary><Icon name="alert" size={14} />Resolve conflicts</summary>
  <div class="instructions">
    <p><strong>{conflict.reason}.</strong> This branch and its cards are kept in review. Clauto first tried to resolve the conflicts with AI; when that didn't hold, it aborted the rebase so the repo is ready for you to repair it.</p>
    <p>Files that conflicted:</p>
    <ul>{#each conflict.files as file (file)}<li><code>{file}</code></li>{/each}</ul>
    <p>{simple() ? 'Run no card in this project' : 'Pause autopilot'} while repairing this branch. Open a terminal in the project repository and use these steps.</p>
    <Segmented size="sm" label="Terminal shell" options={[[ 'powershell', 'PowerShell' ], [ 'sh', 'Bash / Git Bash' ]]} bind:value={shell} />
    <ol>
      <li>
        <p>Start the rebase on the card branch.</p>
        <pre><code>{commands.start}</code></pre>
        <button type="button" class="btn btn-ghost btn-xs" onclick={() => copy(commands.start)}><Icon name="copy" size={12} />Copy start commands</button>
      </li>
      <li>
        <p>Open the conflicting files in your editor, combine the changes you want to keep, and remove the conflict markers. Then stage the resolved files and continue.</p>
        <pre><code>{commands.continue}</code></pre>
        <button type="button" class="btn btn-ghost btn-xs" onclick={() => copy(commands.continue)}><Icon name="copy" size={12} />Copy continue commands</button>
        <p>If another commit conflicts, use <code>git status</code> to find its files, resolve and stage those files, then run <code>git rebase --continue</code> again. To cancel the repair, run <code>git rebase --abort</code>.</p>
      </li>
      <li>
        <p>When the rebase finishes, return to <code>{conflict.base}</code>, refresh this review, then select the card and merge again.</p>
        <pre><code>{commands.finish}</code></pre>
        <button type="button" class="btn btn-ghost btn-xs" onclick={() => copy(commands.finish)}><Icon name="copy" size={12} />Copy return command</button>
      </li>
    </ol>
    <button type="button" class="btn btn-secondary btn-sm" onclick={onrefresh} disabled={refreshing}>Refresh after resolving</button>
  </div>
</details>

<style>
  .conflict-help { margin: 0 14px 12px; padding: 10px 12px; border-radius: var(--r-md); background: var(--warning-wash); color: var(--warning-ink); font-size: calc(13px * var(--fs, 1)); line-height: calc(19px * var(--fs, 1)); }
  summary { display: flex; align-items: center; gap: 6px; font-weight: 550; cursor: pointer; }
  .instructions { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; color: var(--ink-1); overflow-wrap: anywhere; }
  ul, ol { padding-left: 22px; }
  ol > li + li { margin-top: 14px; }
  ol p { margin: 6px 0; }
  pre { padding: 8px 10px; margin: 8px 0; border-radius: var(--r-sm); background: var(--surface-1); white-space: pre-wrap; overflow-wrap: anywhere; }
  code { font-family: var(--font-mono); font-size: 0.92em; }
  .instructions > button { align-self: flex-start; }
</style>
