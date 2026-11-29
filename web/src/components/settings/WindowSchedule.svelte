<script lang="ts">
  // Settings → 5-hour windows: when a provider's windows start. Off, at your first message; right after each reset;
  // or on your schedule: goals like "3 h left at 08:00" or "a new window at 18:00", per day of the week, that Clauto
  // starts windows to meet (shared/windowPlan.ts, kept to by server/src/usage/kickoff.ts).
  import { slide } from 'svelte/transition';
  import { PROVIDER_INFO, type Provider, type UsageState, type WindowGoal, type WindowSchedule } from '../../../../shared/types.ts';
  import {
    MAX_GOALS,
    WINDOW_MIN,
    addDays,
    dateKey,
    dayStart,
    daysText,
    goalStart,
    goalText,
    goalsOn,
    hhmm,
    leftText,
    nextStart,
    planChain,
    problems as findProblems,
    suggestFixes,
    toMin,
    windowEndsAt,
    type Fix,
    type Problem,
  } from '../../../../shared/windowPlan.ts';
  import { weekdayIndex } from '../../../../shared/limits.ts';
  import { dur } from '../../lib/motion.svelte.ts';
  import Segmented from '../Segmented.svelte';
  import Toggle from '../Toggle.svelte';
  import Icon from '../Icon.svelte';
  import Select from '../../ui/Select.svelte';
  import DayTimeline from './DayTimeline.svelte';
  import PlanMyDay from './PlanMyDay.svelte';
  import { simple } from '../../lib/store.svelte.ts';

  let {
    schedule = $bindable(),
    hold = $bindable(),
    provider,
    usage,
    now,
    id = 'ws',
  }: {
    schedule: WindowSchedule;
    hold: boolean;
    provider: Provider;
    usage: UsageState;
    now: number;
    id?: string;
  } = $props();

  const MODES = [['off', 'Off'], ['reset', 'After each reset'], ['schedule', 'On my schedule']] as const;
  const DAY_ABBR = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const WEEKDAYS = [0, 1, 2, 3, 4];
  const KIND_OPTIONS = [
    { value: 'new', label: 'New window' },
    { value: 'left', label: 'Time left' },
  ] as const;
  const LEFT_OPTIONS = Array.from({ length: 19 }, (_, i) => (i + 1) * 15).map((m) => ({ value: m, label: leftText(m) }));
  const newId = () => Math.random().toString(36).slice(2, 10);

  const name = $derived(PROVIDER_INFO[provider].short);
  const today = $derived(dayStart(now));
  // The next seven days, today first: the day shown is one of them.
  let offset = $state(0);
  const day0 = $derived(addDays(today, offset));
  const dayKey = $derived(dateKey(day0));
  const own = $derived(schedule.days.find((d) => d.date === dayKey));
  const endsAt = $derived(windowEndsAt(usage, now));
  const next = $derived(schedule.mode === 'schedule' && endsAt === null ? nextStart(schedule, now, null) : null);

  const clock = (t: number) => {
    const d = new Date(t);
    return hhmm(d.getHours() * 60 + d.getMinutes());
  };
  const dayName = (t: number) => (t === today ? 'Today' : t === addDays(today, 1) ? 'Tomorrow' : new Date(t).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' }));

  // ── goals ──
  const kindOf = (g: WindowGoal) => (g.leftMin >= WINDOW_MIN ? 'new' : 'left');
  function setKind(g: WindowGoal, k: 'new' | 'left') {
    g.leftMin = k === 'new' ? WINDOW_MIN : 180;
  }
  function setAt(g: WindowGoal, v: string) {
    if (/^\d{2}:\d{2}$/.test(v)) g.at = v;
  }
  function toggleDay(g: WindowGoal, d: number) {
    const has = g.days.includes(d);
    if (has && g.days.length === 1) return; // a goal keeps at least one day
    g.days = has ? g.days.filter((x) => x !== d) : [...g.days, d].sort((a, b) => a - b);
  }
  function addGoal(kind: 'new' | 'left', into: WindowGoal[], ofDate = false) {
    if (into.length >= MAX_GOALS) return;
    into.push(kind === 'new' ? { id: newId(), at: '18:00', leftMin: WINDOW_MIN, days: ofDate ? [] : WEEKDAYS, label: '' } : { id: newId(), at: '08:00', leftMin: 180, days: ofDate ? [] : WEEKDAYS, label: '' });
  }
  function removeGoal(list: WindowGoal[], g: WindowGoal) {
    const i = list.findIndex((x) => x.id === g.id);
    if (i >= 0) list.splice(i, 1);
  }
  /** "Starts 06:00 · resets 11:00", with the day before when it starts then. */
  function startLine(g: WindowGoal) {
    const ref = addDays(today, 7);
    const start = goalStart(g, ref);
    const before = start < ref ? ' the day before' : '';
    return g.leftMin >= WINDOW_MIN ? `Resets ${clock(start + WINDOW_MIN * 60_000)}` : `Starts ${clock(start)}${before} · resets ${clock(start + WINDOW_MIN * 60_000)}`;
  }
  // A pin dragged on the timeline: the goal of that id, weekly or this day's own.
  function movePin(goalId: string, at: string) {
    const g = (own?.goals ?? []).find((x) => x.id === goalId) ?? schedule.goals.find((x) => x.id === goalId);
    if (g) g.at = at;
  }

  // ── this day only ──
  function skipDay() {
    schedule.days = [...schedule.days.filter((d) => d.date !== dayKey), { date: dayKey, goals: null }].sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  function ownGoals() {
    const copy = goalsOn(schedule, day0).map((g) => ({ ...g, id: newId(), days: [] }));
    schedule.days = [...schedule.days.filter((d) => d.date !== dayKey), { date: dayKey, goals: copy }].sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  function backToWeek() {
    schedule.days = schedule.days.filter((d) => d.date !== dayKey);
  }
  const weekdayName = $derived(new Date(day0).toLocaleDateString(undefined, { weekday: 'long' }));
  const upcoming = $derived(schedule.days.filter((d) => d.date !== dayKey));

  // ── problems and fixes ──
  interface Trouble {
    key: string;
    first: Problem;
    days: number[];
    fixes: Fix[];
  }
  const troubles = $derived.by((): Trouble[] => {
    if (schedule.mode !== 'schedule') return [];
    const snap = $state.snapshot(schedule) as WindowSchedule;
    const list = findProblems(snap, today, addDays(today, 7));
    const groups = new Map<string, Trouble>();
    for (const p of list) {
      const key = `${p.kind} ${p.anchor.goal.id} ${p.before?.goal.id ?? ''} ${clock(p.from)} ${clock(p.to)}`;
      const g = groups.get(key);
      const day = weekdayIndex(new Date(p.anchor.at));
      if (g) g.days.push(day);
      else groups.set(key, { key, first: p, days: [day], fixes: [] });
    }
    const weekly = new Set(snap.goals.map((g) => g.id));
    for (const g of groups.values()) {
      if (g.first.before && weekly.has(g.first.anchor.goal.id) && weekly.has(g.first.before.goal.id)) g.fixes = suggestFixes(snap, g.first, today);
    }
    return [...groups.values()];
  });
  function troubleText(t: Trouble) {
    const p = t.first;
    const goal = `“${goalText(p.anchor.goal)}”`;
    if (p.kind === 'risky') return `${clock(p.from)}–${clock(p.to)} can't hold a whole window: one started then would run past ${clock(p.anchor.start)} and push ${goal} back.`;
    return `${goal} can't happen: the window ${p.before ? `for “${goalText(p.before.goal)}” ` : ''}runs until ${clock(p.to)}.`;
  }
  /** What a fix makes of that day: its resets. */
  function fixResets(f: Fix, p: Problem) {
    const s = { ...($state.snapshot(schedule) as WindowSchedule), goals: schedule.goals.map((g) => (g.id === f.goal.id ? f.goal : g)) };
    const d0 = dayStart(p.anchor.at);
    const c = planChain(s, addDays(d0, -2), null, 3 * 86_400_000);
    return c.windows.map((w) => w.end).filter((t) => t > d0 && t <= addDays(d0, 1)).map(clock);
  }
  function applyFix(f: Fix) {
    const g = schedule.goals.find((x) => x.id === f.goal.id);
    if (!g) return;
    g.at = f.goal.at;
    g.leftMin = f.goal.leftMin;
    g.days = [...f.goal.days];
  }
  const fixLabel = (f: Fix) => (f.goal.leftMin !== f.was.leftMin ? `${leftText(f.goal.leftMin)} left at ${f.goal.at} instead of ${leftText(f.was.leftMin)}` : `${goalText(f.goal)} instead of ${f.was.at}`);

  let planning = $state(false);
</script>

{#snippet goalRow(g: WindowGoal, list: WindowGoal[], ofDate: boolean)}
  <li class="goal">
    <div class="g-main">
      <Select options={KIND_OPTIONS} value={kindOf(g)} label="Kind of goal" size="sm" inline onchange={(k) => setKind(g, k as 'new' | 'left')} />
      {#if kindOf(g) === 'left'}
        <Select options={LEFT_OPTIONS} bind:value={g.leftMin} label="Time left" size="sm" inline />
        <span class="joint">left at</span>
      {:else}
        <span class="joint">at</span>
      {/if}
      <input class="input input-sm tabular time" type="time" step="900" value={g.at} aria-label="Time" oninput={(e) => setAt(g, e.currentTarget.value)} />
      <input class="input input-sm gname" type="text" maxlength="40" placeholder="Name (optional)" aria-label="Name" bind:value={g.label} />
      <button type="button" class="btn btn-ghost btn-icon btn-sm rm" aria-label="Remove {goalText(g)}" onclick={() => removeGoal(list, g)}><Icon name="trash" size={14} /></button>
    </div>
    <div class="g-sub">
      {#if !ofDate}
        <div class="days" role="group" aria-label="Days">
          {#each DAY_ABBR as d, i (d)}
            <button type="button" class="day" aria-pressed={g.days.includes(i)} onclick={() => toggleDay(g, i)}>{d}</button>
          {/each}
        </div>
      {/if}
      <span class="derived tabular">{startLine(g)}</span>
    </div>
  </li>
{/snippet}

<div class="ws">
  <div>
    <Segmented options={MODES} bind:value={schedule.mode} label="{name}'s windows start" />
  </div>
  <p class="note">
    {#if schedule.mode === 'off'}
      A window starts with your first message after the last one ended. Clauto doesn't start any.
    {:else if schedule.mode === 'reset'}
      As soon as a window resets, Clauto sends a one-line message on the weakest model at the lowest effort, so the next window's clock starts then instead of at your first prompt.
    {:else}
      Say what you want of the clock, like 3 h left when you get to work or a new window when you get home. Clauto starts each window with a one-line message on the weakest model, lined up so every goal lands on time.
    {/if}
  </p>

  {#if schedule.mode === 'schedule'}
    <div class="body" transition:slide={{ duration: dur(200) }}>
      {#if next}
        <p class="next"><Icon name="clock" size={14} /> Next window <strong class="tabular">{new Date(next.start).toDateString() === new Date(now).toDateString() ? clock(Math.max(next.start, now)) : `${new Date(next.start).toLocaleDateString(undefined, { weekday: 'short' })} ${clock(next.start)}`}</strong>{next.anchor ? ` · ${goalText(next.anchor.goal)}${next.anchor.goal.label ? ` (${next.anchor.goal.label})` : ''}` : ' · lined up with your next goal'}</p>
      {/if}

      <div class="dtabs" role="tablist" aria-label="Day shown">
        {#each Array.from({ length: 7 }, (_, i) => i) as i (i)}
          {@const d = addDays(today, i)}
          {@const k = dateKey(d)}
          {@const mark = schedule.days.find((x) => x.date === k)}
          <button type="button" role="tab" class="dtab" aria-selected={offset === i} onclick={() => (offset = i)}>
            <span class="dn">{i === 0 ? 'Today' : new Date(d).toLocaleDateString(undefined, { weekday: 'short' })}</span>
            <span class="dd tabular">{new Date(d).getDate()}</span>
            {#if mark}<span class="dot" class:skip={mark.goals === null} aria-label={mark.goals === null ? 'skipped' : 'own goals'}></span>{/if}
          </button>
        {/each}
      </div>

      <DayTimeline schedule={schedule} {day0} {now} {endsAt} onmove={movePin} label="{dayName(day0)}: {name}'s windows" />

      <div class="dayline">
        {#if own && own.goals === null}
          <span class="badge">Skipped: no goals {dayName(day0).toLowerCase() === 'today' ? 'today' : `on ${dayName(day0)}`}</span>
          <button type="button" class="btn btn-ghost btn-sm" onclick={backToWeek}>Don't skip</button>
        {:else if own}
          <span class="badge">{dayName(day0)} has goals of its own</span>
          <button type="button" class="btn btn-ghost btn-sm" onclick={backToWeek}>Use {weekdayName}'s goals again</button>
        {:else}
          <button type="button" class="btn btn-ghost btn-sm" onclick={skipDay}>Skip {dayName(day0) === 'Today' ? 'today' : dayName(day0) === 'Tomorrow' ? 'tomorrow' : 'this day'}</button>
          <button type="button" class="btn btn-ghost btn-sm" onclick={ownGoals}>Change {dayName(day0) === 'Today' ? 'today' : 'this day'} only</button>
        {/if}
      </div>

      {#if own && own.goals}
        <h4 class="gh">Only {dayName(day0) === 'Today' || dayName(day0) === 'Tomorrow' ? dayName(day0).toLowerCase() : `on ${dayName(day0)}`}</h4>
        <ul class="goals">
          {#each own.goals as g (g.id)}{@render goalRow(g, own.goals, true)}{/each}
        </ul>
        <div class="adds">
          <button type="button" class="btn btn-secondary btn-sm" onclick={() => addGoal('new', own.goals!, true)}><Icon name="plus" size={14} />New window at…</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick={() => addGoal('left', own.goals!, true)}><Icon name="plus" size={14} />Time left at…</button>
        </div>
      {/if}

      <h4 class="gh">Every week</h4>
      {#if schedule.goals.length}
        <ul class="goals">
          {#each schedule.goals as g (g.id)}{@render goalRow(g, schedule.goals, false)}{/each}
        </ul>
      {:else}
        <p class="note">No goals yet. Add one, or let <em>Plan my day</em> work them out from your hours.</p>
      {/if}
      <div class="adds">
        <button type="button" class="btn btn-secondary btn-sm" disabled={schedule.goals.length >= MAX_GOALS} onclick={() => addGoal('new', schedule.goals)}><Icon name="plus" size={14} />New window at…</button>
        <button type="button" class="btn btn-secondary btn-sm" disabled={schedule.goals.length >= MAX_GOALS} onclick={() => addGoal('left', schedule.goals)}><Icon name="plus" size={14} />Time left at…</button>
        <button type="button" class="btn btn-ghost btn-sm" aria-expanded={planning} onclick={() => (planning = !planning)}><Icon name="sparkle" size={14} />Plan my day</button>
      </div>

      {#if planning}
        <div transition:slide={{ duration: dur(180) }}>
          <PlanMyDay goals={schedule.goals} {now} onapply={(goals) => { schedule.goals = goals; planning = false; }} oncancel={() => (planning = false)} />
        </div>
      {/if}

      {#if troubles.length}
        <div class="troubles" role="status">
          {#each troubles as t (t.key)}
            <div class="trouble">
              <p class="t-text"><Icon name="alert" size={14} /> <span><strong>{daysText(t.days)}:</strong> {troubleText(t)}{t.first.kind === 'risky' && hold && !simple() ? ' Autopilot waits through it.' : ''}</span></p>
              {#if t.fixes.length}
                <div class="fixes">
                  {#each t.fixes as f (f.goal.id + f.goal.at + f.goal.leftMin)}
                    <button type="button" class="btn btn-secondary btn-sm fix" onclick={() => applyFix(f)}>
                      <span>{fixLabel(f)}</span>
                      <span class="fx-sub tabular">resets {fixResets(f, t.first).join(' · ')}</span>
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        </div>
      {/if}

      {#if upcoming.length}
        <p class="note small">
          Days of their own: {upcoming.map((d) => `${new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}${d.goals === null ? ' (skipped)' : ''}`).join(', ')}.
        </p>
      {/if}

      {#if !simple()}
      <div class="zone tight">
        <Toggle bind:checked={hold} label="Autopilot keeps to the schedule" hint="In a stretch that can't hold a whole window before a goal, autopilot waits for the goal's window instead of starting one that would push it back. Work in a window that is already running never waits." />
      </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .ws {
    display: grid;
    gap: 10px;
    min-width: 0;
  }
  .body {
    display: grid;
    gap: 12px;
    min-width: 0;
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
  .next {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .next strong {
    color: var(--ink-1);
  }
  .dtabs {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
  }
  .dtab {
    position: relative;
    display: grid;
    justify-items: center;
    gap: 0;
    padding: 5px 0;
    border-radius: var(--radius-control-sm);
    border: 1px solid transparent;
    background: none;
    color: var(--ink-2);
    cursor: pointer;
  }
  .dtab:hover {
    background: var(--hover);
  }
  .dtab[aria-selected='true'] {
    background: var(--surface-2);
    border-color: var(--line);
    color: var(--ink-1);
  }
  .dn {
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 600;
  }
  .dd {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .dot {
    position: absolute;
    top: 4px;
    right: 6px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--usage);
  }
  .dot.skip {
    background: var(--ink-3);
  }
  .dayline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
  }
  .badge {
    font-size: calc(12.5px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-2);
  }
  .gh {
    margin-top: 4px;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
  }
  .goals {
    display: grid;
    gap: 8px;
    padding: 0;
    margin: 0;
    list-style: none;
  }
  .goal {
    display: grid;
    gap: 6px;
    padding: 10px 12px;
    border-radius: var(--radius-well);
    background: var(--surface-2);
    border: 1px solid var(--line-subtle);
    min-width: 0;
  }
  .g-main,
  .g-sub {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    min-width: 0;
  }
  .joint {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .input-sm {
    min-height: var(--ctl-sm, 30px);
    padding: 0 8px;
    font-size: calc(13px * var(--fs, 1));
  }
  .time {
    width: 9em;
  }
  .gname {
    flex: 1 1 120px;
    min-width: 100px;
    max-width: 220px;
  }
  .rm {
    margin-left: auto;
  }
  .days {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    border-radius: var(--r-full);
    background: var(--surface-3);
  }
  .day {
    padding: 2px 7px;
    border: 0;
    border-radius: var(--r-full);
    background: none;
    color: var(--ink-3);
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 600;
    cursor: pointer;
  }
  .day[aria-pressed='true'] {
    background: var(--ink-1);
    color: var(--ink-inverse);
  }
  .derived {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .adds {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .troubles {
    display: grid;
    gap: 8px;
  }
  .trouble {
    display: grid;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--radius-well);
    background: var(--warning-wash);
    border: 1px solid color-mix(in srgb, var(--warning), transparent 55%);
  }
  .t-text {
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--warning-ink);
  }
  .t-text :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .fixes {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .fix {
    display: grid;
    justify-items: start;
    height: auto;
    padding-block: 5px;
    text-align: left;
    line-height: 1.25;
  }
  .zone.tight {
    margin-top: 2px;
    padding-top: 6px;
    border-top: 1px solid var(--line-subtle);
  }
  .fx-sub {
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 450;
    color: var(--ink-3);
  }
</style>
