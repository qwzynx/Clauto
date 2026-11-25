<script lang="ts">
  // Plan my day: say when you're at the computer, and the windows that get you the most out of those hours are worked
  // out (planMyDay in shared/windowPlan.ts). A window's quota doesn't depend on how long you spend in it, so one that
  // started before you arrive and resets during your day is a whole extra window. The result is ordinary goals.
  import type { WindowGoal } from '../../../../shared/types.ts';
  import { WINDOW_MIN, addDays, dayStart, goalText, hhmm, leftText, planMyDay, toMin, type HoursBlock } from '../../../../shared/windowPlan.ts';
  import Segmented from '../Segmented.svelte';
  import Icon from '../Icon.svelte';
  import Select from '../../ui/Select.svelte';
  import DayTimeline from './DayTimeline.svelte';

  let {
    goals,
    now,
    onapply,
    oncancel,
  }: {
    /** The weekly goals now. */
    goals: WindowGoal[];
    now: number;
    /** The whole new list of weekly goals. */
    onapply: (goals: WindowGoal[]) => void;
    oncancel: () => void;
  } = $props();

  const GROUPS = [['weekdays', 'Weekdays'], ['weekend', 'Weekend'], ['every', 'Every day']] as const;
  const GROUP_DAYS: Record<(typeof GROUPS)[number][0], number[]> = { weekdays: [0, 1, 2, 3, 4], weekend: [5, 6], every: [0, 1, 2, 3, 4, 5, 6] };
  const OVERLAP = [30, 60, 90, 120].map((m) => ({ value: m, label: leftText(m) }));
  const newId = () => Math.random().toString(36).slice(2, 10);

  let group = $state<(typeof GROUPS)[number][0]>('weekdays');
  let blocks = $state<HoursBlock[]>([
    { from: '08:00', to: '17:00' },
    { from: '18:00', to: '23:00' },
  ]);
  let minOverlap = $state(60);
  // Goals already on those days that you want kept where they are.
  let keep = $state<string[]>([]);

  const days = $derived(GROUP_DAYS[group]);
  const onDays = $derived(goals.filter((g) => g.days.some((d) => days.includes(d))));
  const startMin = (g: WindowGoal) => (((toMin(g.at) - (WINDOW_MIN - g.leftMin)) % 1440) + 1440) % 1440;
  const locked = $derived(onDays.filter((g) => keep.includes(g.id)));
  const plan = $derived(planMyDay($state.snapshot(blocks) as HoursBlock[], minOverlap, locked.map(startMin)));
  // The new goals: those the plan needs that a kept goal doesn't already stand for.
  const fresh = $derived(
    plan.goals
      .filter((g) => !locked.some((k) => startMin(k) === (((toMin(g.at) - (WINDOW_MIN - g.leftMin)) % 1440) + 1440) % 1440))
      .map((g): WindowGoal => ({ id: newId(), at: g.at, leftMin: g.leftMin, days: [...days], label: '' })),
  );
  const preview = $derived({ goals: [...locked.map((g) => ({ ...g, days: [0, 1, 2, 3, 4, 5, 6] })), ...fresh.map((g) => ({ ...g, days: [0, 1, 2, 3, 4, 5, 6] }))], days: [] });
  const day0 = $derived(addDays(dayStart(now), 1));
  // When you arrive at each block: what is left of the window running then.
  const arrivals = $derived(
    blocks.map((b) => {
      const at = toMin(b.from);
      const w = plan.windows.find((x) => {
        const into = (at - x.start + 1440) % 1440;
        return into < WINDOW_MIN;
      });
      return { at: b.from, left: w ? WINDOW_MIN - ((at - w.start + 1440) % 1440) : null };
    }),
  );

  function setTime(b: HoursBlock, k: 'from' | 'to', v: string) {
    if (/^\d{2}:\d{2}$/.test(v)) b[k] = v;
  }
  function apply() {
    // The chosen days leave every other goal; one left with no days goes.
    const rest = goals
      .filter((g) => !keep.includes(g.id) || !onDays.includes(g))
      .map((g) => (onDays.includes(g) ? { ...g, days: g.days.filter((d) => !days.includes(d)) } : g))
      .filter((g) => g.days.length);
    onapply([...rest, ...locked.map((g) => ({ ...g })), ...fresh]);
  }
</script>

<div class="pmd">
  <div class="head">
    <p class="title"><Icon name="sparkle" size={14} /> Plan my day</p>
    <Segmented options={GROUPS} bind:value={group} label="Days" size="sm" />
  </div>
  <p class="note">When are you at the computer? The windows are placed so as many separate windows as fit touch those hours, each with enough of your time in it to use, and the time split as evenly as it goes.</p>

  <div class="blocks">
    {#each blocks as b, i (i)}
      <div class="block">
        <input class="input in tabular" type="time" step="900" value={b.from} aria-label="From" oninput={(e) => setTime(b, 'from', e.currentTarget.value)} />
        <span class="joint">to</span>
        <input class="input in tabular" type="time" step="900" value={b.to} aria-label="To" oninput={(e) => setTime(b, 'to', e.currentTarget.value)} />
        {#if blocks.length > 1}
          <button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Remove {b.from} to {b.to}" onclick={() => blocks.splice(i, 1)}><Icon name="minus" size={14} /></button>
        {/if}
      </div>
    {/each}
    {#if blocks.length < 4}
      <button type="button" class="btn btn-ghost btn-sm" onclick={() => blocks.push({ from: '19:00', to: '22:00' })}><Icon name="plus" size={14} />More hours</button>
    {/if}
  </div>
  <div class="cnt">
    <span class="joint">A window counts when at least</span>
    <Select options={OVERLAP} bind:value={minOverlap} label="Least time in your hours" size="sm" inline />
    <span class="joint">of it is in your hours.</span>
  </div>

  {#if onDays.length}
    <div class="keep">
      <span class="joint">Keep where they are:</span>
      {#each onDays as g (g.id)}
        <button type="button" class="chip" aria-pressed={keep.includes(g.id)} onclick={() => (keep = keep.includes(g.id) ? keep.filter((x) => x !== g.id) : [...keep, g.id])}>{goalText(g)}{g.label ? ` · ${g.label}` : ''}</button>
      {/each}
    </div>
  {/if}

  {#if plan.count}
    <div class="result">
      <p class="verdict">
        <strong>{plan.count} window{plan.count === 1 ? '' : 's'} a day</strong>{plan.baseline && plan.count > plan.baseline ? ` instead of ${plan.baseline} when each starts at your first message.` : ', as many as starting at your first message gives.'}
      </p>
      <DayTimeline schedule={preview} {day0} now={addDays(day0, -2)} label="The plan, one day" />
      <ul class="wins tabular">
        {#each plan.windows as w (w.start)}
          <li>{hhmm(w.start)}–{hhmm(w.start + WINDOW_MIN)} <span class="muted">· {leftText(w.overlap)} of your time</span></li>
        {/each}
      </ul>
      <p class="note">
        {#each arrivals.filter((a) => a.left !== null) as a, i (a.at)}{i ? ' · ' : ''}At {a.at}: {a.left === WINDOW_MIN ? 'a new window' : `${leftText(a.left!)} left`}{/each}.
        It takes {fresh.length === 1 ? 'one goal' : `${fresh.length} goals`}{locked.length ? ` besides the ${locked.length === 1 ? 'one' : locked.length} you keep` : ''}: {fresh.map((g) => goalText(g)).join(', ') || 'none new'}.
      </p>
    </div>
  {:else}
    <p class="note">No window fits those hours with that much of your time in it.</p>
  {/if}

  <div class="actions">
    <button type="button" class="btn btn-primary btn-sm" disabled={!plan.count} onclick={apply}>Use this plan</button>
    <button type="button" class="btn btn-ghost btn-sm" onclick={oncancel}>Cancel</button>
    <span class="note small">Replaces the goals for {group === 'every' ? 'every day' : group === 'weekend' ? 'the weekend' : 'weekdays'}{locked.length ? ', except the ones you keep' : ''}.</span>
  </div>
</div>

<style>
  .pmd {
    display: grid;
    gap: 10px;
    padding: 14px 16px;
    border-radius: var(--radius-well);
    background: var(--surface-2);
    border: 1px solid var(--line-subtle);
    min-width: 0;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    font-size: calc(14px * var(--fs, 1));
  }
  .note {
    max-width: 64ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .note.small {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .blocks,
  .cnt,
  .keep,
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
  }
  .block {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .in {
    width: 9em;
    min-height: var(--ctl-sm, 30px);
    padding: 0 8px;
    font-size: calc(13px * var(--fs, 1));
  }
  .joint {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .result {
    display: grid;
    gap: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--line-subtle);
  }
  .verdict {
    font-size: calc(13.5px * var(--fs, 1));
    color: var(--ink-1);
  }
  .wins {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 14px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: calc(12.5px * var(--fs, 1));
  }
  .muted {
    color: var(--ink-3);
  }
</style>
