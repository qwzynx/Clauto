<script lang="ts">
  import { tick } from 'svelte';
  import { fly } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import { cubicOut } from 'svelte/easing';
  import { EFFORTS, type Effort, type ModelOption, type Rung } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import ModelSelect from './ModelSelect.svelte';
  import { tooltip } from '../../lib/tooltip.ts';
  import { dur, fadeDur } from '../../lib/motion.svelte.ts';

  // The models the dial chooses from, cheapest first. Rows: model (from the provider's list), effort, move, remove.
  // `efforts` are the ones Clauto runs the provider at (Codex up to xhigh).
  let {
    ladder = $bindable(),
    options = [],
    efforts = EFFORTS,
    name = '',
  }: { ladder: Rung[]; options?: ModelOption[]; efforts?: readonly Effort[]; name?: string } = $props();

  // The provider's models, then any other name a step already uses, so it can be picked on the other steps too.
  const choices = $derived([...options, ...[...new Set(ladder.map((r) => r.model))].filter((m) => m && !options.some((o) => o.id === m)).map((m) => ({ id: m, label: m }))]);

  // Rungs slide into their new places when moved and grow in or out when added or removed. When the whole list is
  // swapped at once (Discard puts back the saved one), nothing should animate: `still` holds the transitions at 0.
  let still = $state(true);
  async function act(fn: () => void) {
    still = false;
    fn();
    await tick();
    still = true;
  }
  const fx = () => ({ duration: still ? 0 : fadeDur(180) });

  function move(i: number, d: number) {
    const j = i + d;
    if (j < 0 || j >= ladder.length) return;
    void act(() => ([ladder[i], ladder[j]] = [ladder[j], ladder[i]]));
  }
</script>

<div class="ladder">
  <ol>
    {#each ladder as r, i (r)}
      <li class="rung" animate:flip={{ duration: dur(220) }} in:fly={{ y: -8, duration: still ? 0 : dur(200), easing: cubicOut, opacity: 0 }} out:fly={{ y: -8, ...fx(), opacity: 0 }}>
        <span class="n tabular" aria-hidden="true">{i + 1}</span>
        <span class="model"><ModelSelect bind:value={r.model} options={choices} label={`${name ? `${name} model` : 'Model'} for step ${i + 1}`} /></span>
        <select class="input effort" bind:value={r.effort} aria-label={`${name ? `${name} effort` : 'Effort'} for step ${i + 1}`}>
          {#each efforts as e}<option value={e}>{e}</option>{/each}
        </select>
        <span class="acts">
          <button type="button" class="btn btn-ghost btn-icon btn-sm" onclick={() => move(i, -1)} disabled={i === 0} aria-label="Move step {i + 1} up" use:tooltip={'Move up'}><Icon name="arrow-up" size={16} /></button>
          <button type="button" class="btn btn-ghost btn-icon btn-sm" onclick={() => move(i, 1)} disabled={i === ladder.length - 1} aria-label="Move step {i + 1} down" use:tooltip={'Move down'}><Icon name="arrow-down" size={16} /></button>
          <button type="button" class="btn btn-ghost btn-icon btn-sm" onclick={() => void act(() => ladder.splice(i, 1))} disabled={ladder.length <= 1} aria-label="Remove step {i + 1}" use:tooltip={'Remove'}><Icon name="close" size={16} /></button>
        </span>
      </li>
    {/each}
  </ol>
  <button type="button" class="btn btn-ghost btn-sm add" onclick={() => void act(() => ladder.push({ ...(ladder.at(-1) as Rung) }))}><Icon name="plus" size={16} />Add step</button>
</div>

<style>
  .ladder {
    min-width: 0;
  }
  ol {
    display: grid;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .rung {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto;
    grid-template-areas:
      'n model model'
      '. effort acts';
    align-items: center;
    gap: 8px;
    padding: 10px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .n {
    grid-area: n;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
    text-align: center;
  }
  .model {
    grid-area: model;
    display: grid;
    min-width: 0;
  }
  .model :global(.input),
  .effort {
    background: var(--surface-1);
  }
  .effort {
    grid-area: effort;
    width: 100%;
    max-width: 140px;
  }
  .acts {
    grid-area: acts;
    display: inline-flex;
    gap: 2px;
  }
  .add {
    margin-top: 8px;
  }
  @media (min-width: 560px) {
    .rung {
      grid-template-columns: 20px minmax(0, 1fr) 120px auto;
      grid-template-areas: 'n model effort acts';
      padding: 8px 8px 8px 10px;
    }
    .effort {
      max-width: none;
    }
  }
</style>
