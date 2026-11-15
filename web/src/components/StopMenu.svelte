<script lang="ts">
  import Icon from './Icon.svelte';
  import Popover from '../ui/Popover.svelte';
  import Menu, { type MenuItem } from '../ui/Menu.svelte';
  import { acceptCard, autopilot, cardPending, pending, skipCard, skipCheck } from '../lib/actions.ts';
  import { app } from '../lib/store.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';

  // Everything that can be done to the card in hand, each said in one line. What is offered follows where the card
  // is: while the Icebox ideas run it is them that are skipped, a check can be left out only while it runs, and a
  // card that is being committed can no longer be skipped or taken early. Stop now asks the caller to confirm, since
  // the card goes to Blocked. A paused card has no run to pause, so its menu is what to do with the card itself.
  let { disabled = false, small = false, tip = '', onstopnow }: { disabled?: boolean; small?: boolean; tip?: string; onstopnow: () => void } = $props();

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();

  const a = $derived(app.state?.autopilot);
  const cur = $derived(a?.current ?? null);
  /** A run is in progress (a card, or the Icebox ideas before one). */
  const live = $derived(!!a && (a.mode === 'working' || a.mode === 'pausing') && !!cur);
  const phase = $derived(cur?.phase);
  const busy = $derived(!!pending.autopilot || cardPending.skip || cardPending.act);
  const items = $derived.by<MenuItem[]>(() => {
    const list: MenuItem[] = [];
    const committing = phase === 'committing';
    if (live) list.push({ id: 'pause', label: 'Pause now', description: phase === 'ideas' ? 'The ideas run stops. Autopilot carries on when you resume.' : 'The card stops and carries on when you resume.', icon: 'pause', disabled: busy });
    if (live && phase === 'ideas') list.push({ id: 'skip', label: 'Skip the ideas', description: 'The card starts now, without new Icebox ideas.', icon: 'arrow', disabled: busy });
    else if (cur?.taskId) {
      list.push({
        id: 'skip', label: 'Skip this card', icon: 'arrow', disabled: busy || committing,
        description: committing ? 'It is being committed and will be in Testing in a moment.' : 'Its work so far is kept. The card goes to the Backlog and autopilot takes the next one.',
      });
      if (phase !== 'starting' && !committing) {
        list.push({ id: 'accept', label: 'Take it as it is', description: 'Commit what it has done so far and move the card to Testing, without the checks and tests still to come.', icon: 'check', disabled: busy });
      }
      if (live && (phase === 'checking' || phase === 'reviewing')) {
        list.push({ id: 'uncheck', label: phase === 'reviewing' ? 'Skip the review' : 'Skip the self-check', description: 'Leave the check out and go straight to the tests.', icon: 'arrow', disabled: busy });
      }
    }
    if (live && a?.enabled) list.push({ id: 'after', label: 'Pause after this card', description: 'Let the current card finish, then pause.', icon: 'pause', disabled: busy });
    list.push({ id: 'now', label: 'Stop now…', description: live ? 'Kill the running card. It goes to Blocked.' : 'Give up on the card. It goes to Blocked.', icon: 'stop', danger: true, separator: true });
    return list;
  });

  function select(item: MenuItem) {
    open = false;
    if (item.id === 'now') return onstopnow();
    const done =
      item.id === 'pause' ? autopilot('pause')
      : item.id === 'skip' ? skipCard()
      : item.id === 'accept' ? acceptCard()
      : item.id === 'uncheck' ? skipCheck()
      : autopilot('pause-after');
    void done.then(() => trigger?.focus({ preventScroll: true }));
  }
  // The card ended while the menu was open: nothing left to choose between.
  $effect(() => {
    if (!cur) open = false;
  });
  const title = $derived(live ? 'Interrupt this card' : 'The paused card');
</script>

{#if cur}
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
  <Popover bind:open anchor={trigger} placement="bottom-end" width={300} sheetOnPhone {title} label={title}>
    <Menu {items} onselect={select} label={title} />
  </Popover>
{:else}
  <button type="button" class="btn btn-danger" class:btn-sm={small} {disabled} use:tooltip={tip} onclick={onstopnow}>
    <Icon name="stop" size={small ? 13 : 14} /> Stop now
  </button>
{/if}
