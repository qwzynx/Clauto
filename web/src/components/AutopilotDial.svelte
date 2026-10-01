<script lang="ts">
  import type { AutopilotEffort } from '../../../shared/types.ts';
  import UsageDial from './UsageDial.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { setAutopilotEffort } from '../lib/actions.ts';

  // Autopilot's effort for every project: Auto follows each project's own dial; Fast and Thorough
  // lean it cheaper or stronger while each card's size still picks the model. The knob rests on a detent.
  let { size = 160 }: { size?: number } = $props();

  const AT: Record<AutopilotEffort, number> = { fast: 0.15, auto: 0.5, thorough: 0.9 };
  const LOOK: Record<AutopilotEffort, { caption: string; sub: string }> = {
    fast: { caption: 'Fast', sub: 'leans cheaper' },
    auto: { caption: 'Auto', sub: 'per project' },
    thorough: { caption: 'Thorough', sub: 'leans stronger' },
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

<UsageDial
  bind:value
  {size}
  label="Autopilot effort"
  stepPresets
  labels={{ low: 'Fast', balanced: 'Auto', max: 'Thorough' }}
  caption={look.caption}
  sub={look.sub}
  onchange={settle}
/>
