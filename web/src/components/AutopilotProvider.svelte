<script lang="ts">
  import { untrack } from 'svelte';
  import type { AutopilotProvider } from '../../../shared/types.ts';
  import Segmented from './Segmented.svelte';
  import Icon from './Icon.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { setAutopilotProvider } from '../lib/actions.ts';

  // Which account autopilot runs cards on, for every project: each project's own choice, whichever account has
  // more room for each card, or only one. Like the effort, it applies from the next card.
  let { id = 'ap-provider' }: { id?: string } = $props();

  const OPTIONS = [
    ['project', 'Per project'],
    ['auto', 'Auto'],
    ['claude', 'Claude'],
    ['codex', 'Codex'],
  ] as const satisfies readonly (readonly [AutopilotProvider, string])[];
  const DESC: Record<AutopilotProvider, string> = {
    project: 'Each project runs on the provider set in the project.',
    auto: 'Each card runs on whichever account has more room left under its limits.',
    claude: 'Every card runs on Claude, paired projects included.',
    codex: 'Every card runs on Codex, paired projects included.',
  };

  const server = $derived(app.state?.autopilot.provider ?? 'project');
  // What was picked shows at once; if the server refuses, it goes back (the toast says why).
  let picked = $state<AutopilotProvider | null>(null);
  const value = $derived(picked ?? server);
  async function choose(next: AutopilotProvider) {
    picked = next;
    if (next !== untrack(() => server)) await setAutopilotProvider(next);
    picked = null;
  }
  // Codex can't be read at all: it isn't installed, or isn't logged in.
  const codexMissing = $derived(!!app.state?.providerErrors.codex && app.state.providerUsage.codex.source === 'none');
</script>

<div class="apv">
  <div class="row">
    <span class="t-label lbl" id="{id}-l">Runs on</span>
    <Segmented size="sm" fit label="Autopilot provider" options={OPTIONS} {value} onchange={choose} />
  </div>
  {#key value}<p class="desc xfade">{DESC[value]}</p>{/key}
  {#if codexMissing && (value === 'codex' || value === 'auto')}
    <p class="warn" role="status">
      <Icon name="alert" size={13} />
      <span>Codex isn't set up{value === 'auto' ? ', so Auto uses Claude' : ''}. <a href="#/settings/account" class="link">Set it up</a></span>
    </p>
  {/if}
</div>

<style>
  .apv {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    min-width: 0;
  }
  .lbl {
    color: var(--ink-3);
  }
  .desc,
  .warn {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
  }
  .warn {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    color: var(--warning-ink);
  }
  .warn :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .xfade {
    animation: rise 180ms var(--ease-out) backwards;
    --rise: 3px;
  }
</style>
