<script lang="ts">
  import { untrack } from 'svelte';
  import { AUTOPILOT_EFFORTS, type AutopilotEffort } from '../../../../shared/types.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { setAutopilotEffort } from '../../lib/actions.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { EFFORT_LABEL } from '../../lib/stages.ts';

  // Autopilot's effort as five rising bars, Min to Max, filled up to the one chosen: one click sets it, the arrow keys
  // step through. Like the dial in the status panel it applies from the next card, and quick steps send only the last.
  const HINT: Record<AutopilotEffort, string> = {
    fastest: 'least usage: small cards drop to a cheaper model',
    fast: "about a third of Auto's usage",
    auto: "each project's own dial decides",
    thorough: 'more thinking than Auto, same model',
    max: 'a stronger model or the deepest thinking',
  };

  const server = $derived(app.state?.autopilot.effort ?? 'auto');
  let picked = $state<AutopilotEffort | null>(null);
  const value = $derived(picked ?? server);
  const at = $derived(AUTOPILOT_EFFORTS.indexOf(value));

  let timer: ReturnType<typeof setTimeout> | undefined;
  async function flush() {
    clearTimeout(timer);
    const id = picked;
    if (!id || id === untrack(() => server)) return;
    // Shown as picked until the server's state says so; a refusal (the toast says why) goes back to the server's.
    if (!(await setAutopilotEffort(id)) && picked === id) picked = null;
  }
  $effect(() => {
    if (picked !== null && picked === server) picked = null;
  });
  $effect(() => () => void flush());
  function choose(id: AutopilotEffort) {
    picked = id;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
  }
  let group = $state<HTMLDivElement>();
  function key(e: KeyboardEvent) {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? AUTOPILOT_EFFORTS.length - 1 : d ? Math.max(0, Math.min(AUTOPILOT_EFFORTS.length - 1, at + d)) : -1;
    if (to < 0) return;
    e.preventDefault();
    choose(AUTOPILOT_EFFORTS[to]);
    group?.querySelectorAll<HTMLButtonElement>('[role=radio]')[to]?.focus();
  }
</script>

<div class="eff">
  <span class="lbl" id="eff-l">Effort</span>
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="bars" role="radiogroup" aria-labelledby="eff-l" bind:this={group} onkeydown={key}>
    {#each AUTOPILOT_EFFORTS as id, i (id)}
      <button
        type="button"
        role="radio"
        aria-checked={i === at}
        aria-label="{EFFORT_LABEL[id]}: {HINT[id]}"
        tabindex={i === at ? 0 : -1}
        use:tooltip={`${EFFORT_LABEL[id]} · ${HINT[id]}`}
        onclick={() => choose(id)}
      >
        <span class="b" class:on={i <= at} style="height: {6 + i * 4}px"></span>
      </button>
    {/each}
  </div>
  <strong class="val">{EFFORT_LABEL[value]}</strong>
</div>

<style>
  .eff {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .lbl {
    font-size: calc(10.5px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .bars {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 30px;
  }
  button {
    display: flex;
    align-items: flex-end;
    justify-content: center;
    width: 14px;
    height: 30px;
    padding: 0 0 5px;
    border-radius: 4px;
  }
  button:hover .b:not(.on) {
    background: var(--ink-4);
  }
  .b {
    display: block;
    width: 8px;
    border-radius: 2px;
    background: var(--line-strong);
    transition: background-color var(--dur-2);
  }
  .b.on {
    background: var(--usage);
  }
  .val {
    min-width: 34px;
    font-size: calc(12.5px * var(--fs, 1));
    font-weight: 650;
  }
  @media (pointer: coarse) {
    button {
      width: 20px;
      height: 44px;
    }
    .bars {
      height: 44px;
    }
  }
  @media (forced-colors: active) {
    .b {
      background: GrayText;
    }
    .b.on {
      background: Highlight;
    }
  }
</style>
