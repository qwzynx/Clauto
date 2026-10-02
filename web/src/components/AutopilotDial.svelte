<script lang="ts">
  import type { AutopilotEffort } from '../../../shared/types.ts';
  import UsageDial from './UsageDial.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { setAutopilotEffort } from '../lib/actions.ts';

  // Autopilot's effort for every project: Auto runs each card on what its project's dial picks for it;
  // the other stops spend less or more than that on the same card, keeping its model where they can.
  // The knob rests on a detent.
  let { size = 196 }: { size?: number } = $props();

  const STOPS: { id: AutopilotEffort; label: string; at: number; until: number }[] = [
    { id: 'fastest', label: 'Fastest', at: 0.1, until: 0.2 },
    { id: 'fast', label: 'Fast', at: 0.3, until: 0.4 },
    { id: 'auto', label: 'Auto', at: 0.5, until: 0.6 },
    { id: 'thorough', label: 'Thorough', at: 0.7, until: 0.8 },
    { id: 'max', label: 'Max', at: 0.9, until: Infinity },
  ];
  const LOOK: Record<AutopilotEffort, { sub: string; desc: string }> = {
    fastest: { sub: 'least usage', desc: 'Least usage. Small cards drop to a cheaper model; big ones keep theirs at low effort.' },
    fast: { sub: 'less effort', desc: "About a third of Auto's usage. A card that needs Opus keeps Opus at lower effort." },
    auto: { sub: 'project dials', desc: "Each project's own dial and pinned model decide, card by card." },
    thorough: { sub: 'more effort', desc: 'Each card gets more thinking than Auto would give it, on the same model.' },
    max: { sub: 'strongest', desc: 'Each card moves up to a stronger model or the deepest thinking. Uses the most.' },
  };
  const stopAt = (v: number) => STOPS.find((s) => v < s.until) ?? STOPS[STOPS.length - 1];

  const effort = $derived(app.state?.autopilot.effort ?? 'auto');
  let value = $state(0.5);
  $effect(() => {
    value = STOPS.find((s) => s.id === effort)?.at ?? 0.5;
  });
  const stop = $derived(stopAt(value));
  const look = $derived(LOOK[stop.id]);

  function settle(v: number) {
    const next = stopAt(v);
    value = next.at;
    if (next.id !== effort) void setAutopilotEffort(next.id);
  }
</script>

<div class="ad">
  <!-- Five names would crowd the arc: it keeps its ticks, and the strip under it names the stops. -->
  <UsageDial bind:value {size} label="Autopilot effort" stops={STOPS} arcLabels={false} stepPresets caption={stop.label} sub={look.sub} onchange={settle} />
  {#key look.desc}<p class="desc xfade">{look.desc}</p>{/key}
</div>

<style>
  .ad {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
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
