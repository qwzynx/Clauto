<script lang="ts">
  import type { AutopilotEffort } from '../../../shared/types.ts';
  import UsageDial from './UsageDial.svelte';
  import { app } from '../lib/store.svelte.ts';
  import { setAutopilotEffort } from '../lib/actions.ts';
  import { untrack } from 'svelte';
  import { tooltip } from '../lib/tooltip.ts';

  // Autopilot's effort for every project: Auto runs each card on what its project's dial picks for it;
  // the other stops spend less or more than that on the same card, keeping its model where they can.
  // The knob rests on a detent.
  let { size = 196 }: { size?: number } = $props();

  const STOPS: { id: AutopilotEffort; label: string; at: number; until: number }[] = [
    { id: 'fastest', label: 'Min', at: 0.1, until: 0.2 },
    { id: 'fast', label: 'Fast', at: 0.3, until: 0.4 },
    { id: 'auto', label: 'Auto', at: 0.5, until: 0.6 },
    { id: 'thorough', label: 'High', at: 0.7, until: 0.8 },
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
  const atOf = (id: AutopilotEffort) => STOPS.find((s) => s.id === id)?.at ?? 0.5;
  let value = $state(0.5);
  $effect(() => {
    const server = atOf(effort);
    if (!wanted) value = server; // a choice still waiting to be sent wins over a push
  });
  const stop = $derived(stopAt(value));
  const look = $derived(LOOK[stop.id]);

  // Arrow keys step through the stops quickly: send the one the person lands on, after a short pause.
  // If the server refuses, the dial goes back to what the server has (the toast says why).
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wanted: AutopilotEffort | null = null;
  async function flush() {
    clearTimeout(timer);
    const id = wanted;
    wanted = null;
    if (!id || id === untrack(() => effort)) return;
    const ok = await setAutopilotEffort(id);
    if (!ok && !wanted) value = atOf(untrack(() => effort));
  }
  $effect(() => () => void flush()); // leaving in the middle of a pause still sends the choice
  function settle(v: number) {
    const next = stopAt(v);
    value = next.at;
    wanted = next.id;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
  }
</script>

<div class="ad">
  <!-- Five names would crowd the arc: it keeps its ticks, and the strip under it names the stops. -->
  <UsageDial bind:value {size} label="Autopilot effort" stops={STOPS} arcLabels={false} stepPresets caption={stop.label} sub={look.sub} onchange={settle} />
  <button type="button" class="desc" aria-label={look.desc} use:tooltip={look.desc}>How effort works <span aria-hidden="true">↗</span></button>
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
    margin-top: 6px;
    font-size: calc(10.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-2);
    text-align: center;
  }
</style>
