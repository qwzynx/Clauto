<script lang="ts">
  import { untrack } from 'svelte';
  import { PROVIDERS, PROVIDER_SHORT, type AutopilotProvider } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import Popover from '../../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../../ui/Menu.svelte';
  import { app, providers } from '../../lib/store.svelte.ts';
  import { setAutopilotProvider } from '../../lib/actions.ts';
  import { tooltip } from '../../lib/tooltip.ts';

  // Which account autopilot runs cards on, as a menu on the Autopilot panel's foot. The same choice as the status
  // panel's segmented control: each project's own, whichever has more room (with two accounts or more), or one account.
  const DESC: Record<AutopilotProvider, string> = {
    project: "Each project's own choice",
    auto: 'Whichever account has more room, card by card',
    ...(Object.fromEntries(PROVIDERS.map((p) => [p, `Every card on ${PROVIDER_SHORT[p]}, paired projects included`])) as Record<(typeof PROVIDERS)[number], string>),
  };
  const LABEL = (p: AutopilotProvider) => (p === 'project' ? 'Per project' : p === 'auto' ? 'Auto' : PROVIDER_SHORT[p]);

  const server = $derived(app.state?.autopilot.provider ?? 'project');
  let picked = $state<AutopilotProvider | null>(null);
  const value = $derived(picked ?? server);
  const options = $derived<AutopilotProvider[]>(['project', ...(providers().length > 1 || server === 'auto' ? ['auto' as const] : []), ...providers()]);
  // An account that can't be read at all (not installed, not signed in) can't take cards.
  const missing = $derived(providers().filter((p) => !!app.state?.providerErrors[p] && app.state.providerUsage[p].source === 'none'));
  const warnFor = $derived(value === 'auto' ? missing[0] : missing.find((p) => p === value));
  const items = $derived<MenuItem[]>(
    options.map((o) => ({
      id: o,
      label: LABEL(o),
      description: missing.includes(o as never) ? `${DESC[o]} · not set up` : DESC[o],
      checked: o === value,
    })),
  );

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();
  async function select(item: MenuItem) {
    open = false;
    const next = item.id as AutopilotProvider;
    trigger?.focus({ preventScroll: true });
    if (next === untrack(() => server)) return;
    picked = next;
    await setAutopilotProvider(next);
    picked = null;
  }
</script>

<button
  bind:this={trigger}
  type="button"
  class="runs"
  aria-haspopup="menu"
  aria-expanded={open}
  use:tooltip={warnFor ? `${PROVIDER_SHORT[warnFor]} isn't set up${value === 'auto' ? ', so Auto passes it over' : ''}` : 'Which account autopilot runs cards on, from the next card'}
  onclick={() => (open = !open)}
  onkeydown={(e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      open = true;
    }
  }}
>
  <span class="lbl">Runs on</span>
  {#if warnFor}<Icon name="alert" size={13} class="warn" />{/if}
  <strong>{LABEL(value)}</strong>
  <Icon name="chevron-down" size={13} />
</button>
<Popover bind:open anchor={trigger} placement="top-start" width={280} sheetOnPhone title="Autopilot runs on" label="Autopilot runs on">
  <div class="pick">
    <Menu {items} onselect={select} label="Autopilot runs on" />
    {#if warnFor}<p class="foot"><a href="#/settings/account" class="link">Set up {PROVIDER_SHORT[warnFor]}</a></p>{/if}
  </div>
</Popover>

<style>
  .runs {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    padding: 0 8px 0 10px;
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: var(--surface-1);
    color: var(--ink-1);
    font-size: calc(12.5px * var(--fs, 1));
    white-space: nowrap;
    transition: border-color var(--dur-2), background-color var(--dur-2);
  }
  .runs:hover,
  .runs[aria-expanded='true'] {
    border-color: var(--line-strong);
    background: var(--surface-3);
  }
  .lbl {
    font-size: calc(10.5px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  strong {
    font-weight: 600;
  }
  .runs :global(.warn) {
    color: var(--warning-ink);
  }
  .pick {
    padding: 6px;
  }
  .foot {
    margin: 0;
    padding: 8px 10px 4px;
    border-top: 1px solid var(--line-subtle);
    font-size: calc(12.5px * var(--fs, 1));
  }
  @media (pointer: coarse) {
    .runs {
      min-height: 44px;
    }
  }
</style>
