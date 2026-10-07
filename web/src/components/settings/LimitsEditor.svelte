<script lang="ts" generics="L extends Limits">
  import { untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import type { Limits } from '../../../../shared/types.ts';
  import { planDays, planWeekday, weekCapToday } from '../../../../shared/limits.ts';
  import { app } from '../../lib/store.svelte.ts';
  import { dur } from '../../lib/motion.svelte.ts';
  import Toggle from '../Toggle.svelte';
  import LimitRow from './LimitRow.svelte';
  import WeekPlanner from './WeekPlanner.svelte';

  // One set of autopilot limits: the window budget, the weekly cap, and the cap planned by day. Shared by
  // both accounts, or one account's own. `current` is where usage is now (the fullest account's, when shared);
  // `weekReset` is when that account's week resets, which the planned days count from.
  let {
    limits = $bindable(),
    id,
    windowName,
    current,
    weekReset,
  }: {
    limits: L;
    id: string;
    /** "5-hour window" for Claude, "usage window" for Codex or both. */
    windowName: string;
    current: { window: { pct: number | null; label: string }; week: { pct: number | null; label: string } };
    weekReset: number | null;
  } = $props();

  const today = $derived(planWeekday(new Date(app.now), weekReset));
  const todayCap = $derived(weekCapToday(limits, new Date(app.now), weekReset));

  // The days add up to the weekly cap, so moving the cap scales them. They scale from the plan as it was last set
  // (by day, or as loaded), not from the last scaling, so a cap moved down and back gives the same plan back.
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  let shape: number[] = [];
  let scaled: number[] | null = null;
  $effect(() => {
    const cap = Math.round(limits.weeklyCapPct);
    const days = [...limits.weeklyDays];
    untrack(() => {
      if (days.reduce((a, b) => a + b, 0) === cap) {
        if (!scaled || !same(days, scaled)) shape = days;
        return;
      }
      scaled = planDays(shape.length ? shape : days, cap);
      if (!same(scaled, days)) limits.weeklyDays = scaled;
    });
  });
</script>

<LimitRow
  bind:value={limits.windowBudgetPct}
  id="{id}-window"
  label="Budget per {windowName}"
  hint="Autopilot waits for the next window once this much is used."
  current={current.window.pct}
  currentLabel={current.window.label}
  valueText={(v) => `${v}% of each ${windowName}`}
/>
<LimitRow
  bind:value={limits.weeklyCapPct}
  id="{id}-week"
  label="Weekly cap"
  hint="Reaching it stops autopilot until you change these limits."
  current={current.week.pct}
  currentLabel={current.week.label}
  valueText={(v) => `${v}% of the week`}
/>
<div class="zone tight">
  <Toggle
    bind:checked={limits.weeklyRamp}
    label="Plan the cap by day"
    hint="Split the weekly cap over the days: each day may use its part of the week, and the days add up to the cap. What a day leaves unused carries over; once today's share is used, autopilot waits for the next day. Days start at the time of day the weekly limit resets once Clauto knows it, otherwise at midnight."
  />
  {#if limits.weeklyRamp}
    <div transition:slide={{ duration: dur(220) }}>
      <WeekPlanner bind:days={limits.weeklyDays} cap={limits.weeklyCapPct} {today} {todayCap} />
    </div>
  {/if}
</div>

<style>
  .zone {
    margin-top: 8px;
    padding-top: 4px;
    border-top: 1px solid var(--line-subtle);
    min-width: 0;
  }
</style>
