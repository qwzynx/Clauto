<script lang="ts">
  import Icon from './Icon.svelte';
  import Popover from '../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../ui/Menu.svelte';
  import { autopilot, pending } from '../lib/actions.ts';
  import { tooltip } from '../lib/tooltip.ts';

  // Autopilot's Stop control. While a card is being worked on it opens a menu: stop now (the caller asks to
  // confirm, since the card goes to Blocked) or stop after the card finishes. Otherwise it is a plain Stop now.
  let {
    working,
    disabled = false,
    small = false,
    tip = '',
    onstopnow,
  }: { working: boolean; disabled?: boolean; small?: boolean; tip?: string; onstopnow: () => void } = $props();

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();

  const items: MenuItem[] = [
    { id: 'now', label: 'Stop now', description: 'Kill the running task. The card goes to Blocked.', icon: 'stop', danger: true },
    { id: 'after', label: 'Stop after this task', description: 'Let the current card finish, then stop.', icon: 'pause' },
  ];

  function select(item: MenuItem) {
    open = false;
    if (item.id === 'now') onstopnow();
    else void autopilot('pause-after').then(() => trigger?.focus({ preventScroll: true }));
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
    aria-busy={pending.autopilot === 'pause-after' || undefined}
    {disabled}
    use:tooltip={tip}
    onclick={() => (open = !open)}
    onkeydown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open = true; } }}
  >
    <Icon name="stop" size={small ? 13 : 14} /> Stop <Icon name="chevron-down" size={small ? 12 : 13} />
  </button>
  <Popover bind:open anchor={trigger} placement="bottom-end" width={280} sheetOnPhone title="Stop autopilot" label="Stop autopilot">
    <Menu {items} onselect={select} label="Stop autopilot" />
  </Popover>
{:else}
  <button type="button" class="btn btn-danger" class:btn-sm={small} {disabled} use:tooltip={tip} onclick={onstopnow}>
    <Icon name="stop" size={small ? 13 : 14} /> Stop now
  </button>
{/if}
