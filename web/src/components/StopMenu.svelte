<script lang="ts">
  import Icon from './Icon.svelte';
  import Popover from '../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../ui/Menu.svelte';
  import { autopilot, cardPending, pending, skipCard } from '../lib/actions.ts';
  import { tooltip } from '../lib/tooltip.ts';

  // The ways to interrupt a running card, each said in one line. While a card runs the button opens this menu (Stop now
  // asks the caller to confirm, since the card goes to Blocked); with nothing running it is a plain Stop now.
  let {
    working,
    disabled = false,
    small = false,
    tip = '',
    onstopnow,
  }: { working: boolean; disabled?: boolean; small?: boolean; tip?: string; onstopnow: () => void } = $props();

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();

  const busy = $derived(!!pending.autopilot || cardPending.skip);
  const items = $derived<MenuItem[]>([
    { id: 'pause', label: 'Pause now', description: 'The card stops and carries on when you resume.', icon: 'pause', disabled: busy },
    { id: 'skip', label: 'Skip this card', description: 'Its work so far is kept. The card goes to the Backlog and autopilot takes the next one.', icon: 'arrow', disabled: busy },
    { id: 'after', label: 'Pause after this card', description: 'Let the current card finish, then pause.', icon: 'pause', disabled: busy },
    { id: 'now', label: 'Stop now…', description: 'Kill the running card. It goes to Blocked.', icon: 'stop', danger: true, separator: true },
  ]);

  function select(item: MenuItem) {
    open = false;
    if (item.id === 'now') return onstopnow();
    const done = item.id === 'pause' ? autopilot('pause') : item.id === 'skip' ? skipCard() : autopilot('pause-after');
    void done.then(() => trigger?.focus({ preventScroll: true }));
  }
  // The task ended while the menu was open: nothing left to choose between.
  $effect(() => {
    if (!working) open = false;
  });
</script>

{#if working}
  <button
    bind:this={trigger}
    type="button"
    class="btn btn-danger"
    class:btn-sm={small}
    aria-haspopup="menu"
    aria-expanded={open}
    aria-busy={busy || undefined}
    {disabled}
    use:tooltip={tip}
    onclick={() => (open = !open)}
    onkeydown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open = true; } }}
  >
    <Icon name="stop" size={small ? 13 : 14} /> Stop <Icon name="chevron-down" size={small ? 12 : 13} />
  </button>
  <Popover bind:open anchor={trigger} placement="bottom-end" width={280} sheetOnPhone title="Interrupt this card" label="Interrupt this card">
    <Menu {items} onselect={select} label="Interrupt this card" />
  </Popover>
{:else}
  <button type="button" class="btn btn-danger" class:btn-sm={small} {disabled} use:tooltip={tip} onclick={onstopnow}>
    <Icon name="stop" size={small ? 13 : 14} /> Stop now
  </button>
{/if}
