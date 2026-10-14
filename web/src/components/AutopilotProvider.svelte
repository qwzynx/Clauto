<script lang="ts">
  import { untrack } from 'svelte';
  import { PROVIDERS, PROVIDER_SHORT, type AutopilotProvider } from '../../../shared/types.ts';
  import Segmented from './Segmented.svelte';
  import Icon from './Icon.svelte';
  import { app, providers } from '../lib/store.svelte.ts';
  import { setAutopilotProvider } from '../lib/actions.ts';

  // Which account autopilot runs cards on, for every project: each project's own choice, whichever account has
  // more room for each card, or only one. Like the effort, it applies from the next card.
  let { id = 'ap-provider' }: { id?: string } = $props();

  // Auto needs two accounts to choose between (it stays while it is the choice); a single provider is offered once it is added.
  const OPTIONS = $derived<[AutopilotProvider, string][]>([
    ['project', 'Per project'],
    ...(providers().length > 1 || app.state?.autopilot.provider === 'auto' ? [['auto', 'Auto'] as [AutopilotProvider, string]] : []),
    ...providers().map((p) => [p, PROVIDER_SHORT[p]] as [AutopilotProvider, string]),
  ]);
  const DESC: Record<AutopilotProvider, string> = {
    project: 'Each project runs on the provider set in the project.',
    auto: 'Each card runs on whichever account has more room left under its limits.',
    ...(Object.fromEntries(PROVIDERS.map((p) => [p, `Every card runs on ${PROVIDER_SHORT[p]}, paired projects included.`])) as Record<(typeof PROVIDERS)[number], string>),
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
  // Added accounts that can't be read at all: not installed, or not logged in.
  const missing = $derived(providers().filter((p) => !!app.state?.providerErrors[p] && app.state.providerUsage[p].source === 'none'));
  const warnFor = $derived(value === 'auto' ? missing[0] : missing.find((p) => p === value));
</script>

<div class="apv">
  <div class="prow">
    <span class="t-label lbl" id="{id}-l">Runs on</span>
    <Segmented size="sm" fit label="Autopilot provider" options={OPTIONS} {value} onchange={choose} />
  </div>
  {#key value}<p class="desc xfade">{DESC[value]}</p>{/key}
  {#if warnFor}
    <p class="warn" role="status">
      <Icon name="alert" size={13} />
      <span>{PROVIDER_SHORT[warnFor]} isn't set up{value === 'auto' ? ', so Auto passes it over' : ''}. <a href="#/settings/account" class="link">Set it up</a></span>
    </p>
  {/if}
</div>

<style>
  .apv {
    display: grid;
    gap: 4px;
    min-width: 0;
  }
  .prow {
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
