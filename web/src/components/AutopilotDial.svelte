<script lang="ts">
  import type { AutopilotEffort } from '../../../shared/types.ts';
  import UsageDial from './UsageDial.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { setAutopilotEffort } from '../lib/actions.ts';

  // Autopilot's effort for every project: Auto follows each project's own dial; Fast and Thorough
  // lean it cheaper or stronger while each card's size still picks the model. The knob rests on a detent.
  let { size = 196 }: { size?: number } = $props();

  const AT: Record<AutopilotEffort, number> = { fast: 0.15, auto: 0.5, thorough: 0.9 };
  const LOOK: Record<AutopilotEffort, { caption: string; sub: string; desc: string }> = {
    fast: { caption: 'Fast', sub: 'cheaper models', desc: 'Every project leans toward cheaper, quicker runs. Big cards still get a stronger model.' },
    auto: { caption: 'Auto', sub: 'project dials', desc: "Each project's own dial and pinned model decide, card by card." },
    thorough: { caption: 'Thorough', sub: 'stronger models', desc: 'Every project leans toward stronger models and deeper thinking. Simple cards stay lighter.' },
  };
  const effortAt = (v: number): AutopilotEffort => (v < 0.34 ? 'fast' : v < 0.67 ? 'auto' : 'thorough');

  const effort = $derived(app.state?.autopilot.effort ?? 'auto');
  let value = $state(0.5);
  $effect(() => {
    value = AT[effort];
  });
  const look = $derived(LOOK[effortAt(value)]);

  function settle(v: number) {
    const next = effortAt(v);
    value = AT[next];
    if (next !== effort) void setAutopilotEffort(next);
  }
</script>

<div class="ad">
  <UsageDial
    bind:value
    {size}
    label="Autopilot effort"
    labels={{ low: 'Fast', balanced: 'Auto', max: 'Thorough' }}
    stepPresets
    caption={look.caption}
    sub={look.sub}
    onchange={settle}
  />
  {#key look.desc}<p class="desc xfade">{look.desc}</p>{/key}
</div>

<style>
  .ad {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
  }
  /* The end labels sit outside the arc: keep room for them so they never run past the panel. */
  .ad :global(svg[role='slider']) {
    margin-inline: 48px;
  }
  .desc {
    max-width: 260px;
    min-height: 36px;
    margin-top: 10px;
    font-size: 12.5px;
    line-height: 18px;
    color: var(--ink-2);
    text-align: center;
  }
  .xfade {
    animation: rise 180ms var(--ease-out) backwards;
    --rise: 3px;
  }
</style>
