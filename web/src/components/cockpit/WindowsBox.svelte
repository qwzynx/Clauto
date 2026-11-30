<script lang="ts">
  import { PROVIDER_INFO, type AppState, type Provider } from '../../../../shared/types.ts';
  import { dayStart, goalText, nextStart, scheduleFor, windowEndsAt } from '../../../../shared/windowPlan.ts';
  import DayTimeline from '../settings/DayTimeline.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { clockTime } from '../../lib/format.ts';

  // Today's 5-hour windows for one account: the plan Clauto keeps to (from Settings › Windows), as a bar of the day,
  // and a line on the window running now or the next one Clauto starts.
  let { s, provider }: { s: AppState; provider: Provider } = $props();

  const name = $derived(PROVIDER_INFO[provider].short);
  const schedule = $derived(scheduleFor(s.settings, provider));
  const usage = $derived(s.providerUsage[provider]);
  const endsAt = $derived(windowEndsAt(usage, app.minute));
  const next = $derived(schedule.mode === 'schedule' && endsAt === null ? nextStart(schedule, app.minute, null) : null);
  const line = $derived.by(() => {
    const parts: string[] = [];
    if (endsAt) parts.push(`A window is running; it resets at ${clockTime(endsAt)}.`);
    else parts.push('No window is running.');
    if (schedule.mode === 'off') parts.push('Clauto starts no windows by itself.');
    else if (schedule.mode === 'reset') parts.push('Clauto starts a new one after each reset.');
    else if (next) parts.push(`Clauto starts the next at ${clockTime(next.start)}${next.anchor ? `, for ${next.anchor.goal.label || goalText(next.anchor.goal)}` : ''}.`);
    return parts.join(' ');
  });
</script>

<section class="win panel" aria-labelledby="win-h-{provider}">
  <header class="head">
    <h2 id="win-h-{provider}" class="eyebrow">Windows today</h2>
    {#if s.settings.providers.length > 1}<span class="sub">{name}</span>{/if}
    <span class="sp"></span>
    <a href="#/settings/windows" class="link small">Schedule</a>
  </header>
  {#if schedule.mode === 'schedule'}
    <DayTimeline {schedule} day0={dayStart(app.minute)} now={app.minute} {endsAt} label="Today: {name}'s windows" />
  {/if}
  <p class="line">{line}</p>
</section>

<style>
  .win {
    height: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: auto;
    padding: 12px 18px 14px 20px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;
  }
  .eyebrow {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .sub {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .sp {
    flex: 1;
  }
  .small {
    font-size: calc(12.5px * var(--fs, 1));
  }
  .line {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
</style>
