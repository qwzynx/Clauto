<script lang="ts">
  // One day of a window schedule as a 24-hour bar: the windows the goals call for (a goal's own window solid, the
  // ones lined up between goals lighter), the time that can't hold a whole window before a goal (hatched: a window
  // started there runs past the goal), each reset's time under the bar, and a pin for each goal at its time, which can
  // be dragged (or moved with the arrow keys) in 15-minute steps. The plan is the one the server keeps to
  // (shared/windowPlan.ts), from where the clock stands now.
  import type { WindowGoal, WindowSchedule } from '../../../../shared/types.ts';
  import { addDays, goalAt, goalText, goalsOn, hhmm, planChain, toMin, STEP_MIN, type PlannedWindow } from '../../../../shared/windowPlan.ts';
  import { tooltip } from '../../lib/tooltip.ts';

  let {
    schedule,
    day0,
    now,
    endsAt = null,
    onmove = undefined,
    label = 'Window schedule',
  }: {
    schedule: Pick<WindowSchedule, 'goals' | 'days'>;
    /** Local midnight of the day shown. */
    day0: number;
    /** Where planning starts: now for the real plan, earlier for a preview. */
    now: number;
    /** When the window running now ends (null with none). */
    endsAt?: number | null;
    /** Given, the goals' pins can be moved: the goal's id and its new time. */
    onmove?: (id: string, at: string) => void;
    label?: string;
  } = $props();

  const DAY_MIN = 1440;
  const dayEnd = $derived(addDays(day0, 1));
  const span = $derived(dayEnd - day0); // 23 or 25 hours on a day the clocks change
  const pos = (t: number) => Math.max(0, Math.min(100, ((t - day0) / span) * 100));
  const chain = $derived(planChain(schedule, now, endsAt, Math.max(dayEnd - now, 0) + 86_400_000));
  const inDay = (a: number, b: number) => b > day0 && a < dayEnd;
  const windows = $derived(chain.windows.filter((w) => inDay(w.start, w.end)));
  const risky = $derived(chain.gaps.filter((g) => g.risky && inDay(g.from, g.to)));
  const missed = $derived(new Set(chain.missed.map((m) => m.anchor.start)));
  const resets = $derived(windows.map((w) => w.end).filter((t) => t > day0 && t <= dayEnd));
  const pins = $derived(goalsOn(schedule, day0).map((g) => ({ goal: g, at: goalAt(g, day0) })));
  const showNow = $derived(now > day0 && now < dayEnd);

  const clock = (t: number) => {
    const d = new Date(t);
    return hhmm(d.getHours() * 60 + d.getMinutes());
  };
  const nameOf = (g: WindowGoal) => `${goalText(g)}${g.label ? ` · ${g.label}` : ''}`;
  function tip(w: PlannedWindow) {
    const when = `${clock(w.start)}–${clock(w.end)}`;
    if (w.kind === 'current') return `${when} · running now${w.anchor ? ` · ${nameOf(w.anchor.goal)}` : ''}`;
    if (w.kind === 'goal' && w.anchor) return `${when} · ${nameOf(w.anchor.goal)}${w.late ? ' · starts a little late' : ''}`;
    return `${when} · lined up so the next goal's window starts on time`;
  }

  // Dragging a pin: its time follows the pointer along the bar, in 15-minute steps.
  let track = $state<HTMLDivElement>();
  let dragging = $state<string | null>(null);
  function minuteAt(ev: PointerEvent) {
    const box = track!.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (ev.clientX - box.left) / box.width));
    return Math.round((x * DAY_MIN) / STEP_MIN) * STEP_MIN;
  }
  function down(ev: PointerEvent, g: WindowGoal) {
    if (!onmove) return;
    dragging = g.id;
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    ev.preventDefault();
  }
  function move(ev: PointerEvent, g: WindowGoal) {
    if (dragging !== g.id || !onmove) return;
    const m = Math.min(DAY_MIN - STEP_MIN, minuteAt(ev));
    if (m !== toMin(g.at)) onmove(g.id, hhmm(m));
  }
  function key(ev: KeyboardEvent, g: WindowGoal) {
    if (!onmove) return;
    const cur = toMin(g.at);
    const step = ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? STEP_MIN : ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' ? -STEP_MIN : ev.key === 'PageUp' ? 60 : ev.key === 'PageDown' ? -60 : 0;
    if (!step) return;
    ev.preventDefault();
    onmove(g.id, hhmm(cur + step));
  }
</script>

<div class="tl" role="group" aria-label={label}>
  <div class="pins" aria-hidden={onmove ? undefined : 'true'}>
    {#each pins as p (p.goal.id)}
      {@const off = missed.has(p.at - (300 - p.goal.leftMin) * 60_000)}
      <button
        type="button"
        class="pin"
        class:off
        class:drag={dragging === p.goal.id}
        class:still={!onmove}
        style="left: {pos(p.at)}%"
        role="slider"
        tabindex={onmove ? 0 : -1}
        aria-label="{nameOf(p.goal)}{off ? ' (can’t happen)' : ''}"
        aria-valuemin={0}
        aria-valuemax={DAY_MIN - STEP_MIN}
        aria-valuenow={toMin(p.goal.at)}
        aria-valuetext={p.goal.at}
        use:tooltip={`${nameOf(p.goal)}${off ? ' · can’t happen: the window before it is still running' : onmove ? ' · drag to move' : ''}`}
        onpointerdown={(e) => down(e, p.goal)}
        onpointermove={(e) => move(e, p.goal)}
        onpointerup={() => (dragging = null)}
        onpointercancel={() => (dragging = null)}
        onkeydown={(e) => key(e, p.goal)}
      >
        <span class="flag">{p.goal.label || p.goal.at}</span>
      </button>
    {/each}
  </div>

  <div class="track" bind:this={track}>
    {#each [3, 6, 9, 12, 15, 18, 21] as h (h)}
      <span class="grid" style="left: {(h / 24) * 100}%"></span>
    {/each}
    {#each risky as g (g.from)}
      <span
        class="risky"
        style="left: {pos(g.from)}%; width: {pos(g.to) - pos(g.from)}%"
        use:tooltip={`${clock(g.from)}–${clock(g.to)}: a window started here would run past ${g.protects ? clock(g.protects.start) : 'the next goal'} and push it back`}
      ></span>
    {/each}
    {#each windows as w (w.start)}
      <span
        class="win {w.kind}"
        class:cut-l={w.start < day0}
        class:cut-r={w.end > dayEnd}
        style="left: {pos(w.start)}%; width: {pos(w.end) - pos(w.start)}%"
        use:tooltip={tip(w)}
      >
        {#if w.kind === 'goal' && w.anchor?.goal.label}<span class="wl">{w.anchor.goal.label}</span>{/if}
      </span>
    {/each}
    {#if showNow}<span class="now" style="left: {pos(now)}%" aria-hidden="true"></span>{/if}
  </div>

  <div class="under" aria-hidden="true">
    {#each resets as t (t)}
      <span class="reset tabular" style="left: {pos(t)}%">↻ {clock(t)}</span>
    {/each}
  </div>
  <div class="axis tabular" aria-hidden="true">
    {#each [0, 6, 12, 18, 24] as h (h)}
      <span style="left: {(h / 24) * 100}%">{String(h % 24).padStart(2, '0')}:00</span>
    {/each}
  </div>
  <p class="sr-only">
    {windows.length ? `Windows: ${windows.map((w) => `${clock(w.start)} to ${clock(w.end)}`).join(', ')}.` : 'No windows planned this day.'}
    {risky.length ? ` Risky: ${risky.map((g) => `${clock(g.from)} to ${clock(g.to)}`).join(', ')}.` : ''}
  </p>
</div>

<style>
  .tl {
    position: relative;
    padding: 26px 0 0;
    min-width: 0;
    user-select: none;
  }
  .track {
    position: relative;
    height: 34px;
    border-radius: var(--r-sm);
    background: var(--surface-3);
    overflow: hidden;
  }
  .grid {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: var(--line-subtle);
  }
  .win {
    position: absolute;
    top: 4px;
    bottom: 4px;
    display: flex;
    align-items: center;
    padding: 0 6px;
    border-radius: 6px;
    overflow: hidden;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--usage), transparent 40%);
    background: color-mix(in srgb, var(--usage), transparent 72%);
  }
  .win.goal {
    background: var(--usage);
    box-shadow: none;
  }
  .win.current {
    background: color-mix(in srgb, var(--usage), transparent 45%);
    box-shadow: inset 0 0 0 1.5px var(--usage);
  }
  .win.cut-l {
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
  }
  .win.cut-r {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  /* Two pixels apart: the reset between two windows end to end shows as a gap. */
  .win + .win {
    margin-left: 1px;
  }
  .wl {
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-inverse);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .risky {
    position: absolute;
    top: 0;
    bottom: 0;
    background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--warning), transparent 35%) 0 2px, transparent 2px 6px);
    box-shadow:
      inset 1px 0 0 var(--warning),
      inset -1px 0 0 var(--warning);
  }
  .now {
    position: absolute;
    top: -2px;
    bottom: -2px;
    width: 2px;
    margin-left: -1px;
    background: var(--ink-1);
    border-radius: 1px;
  }
  .pins {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 26px;
  }
  .pin {
    position: absolute;
    bottom: 0;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 0;
    border: 0;
    background: none;
    cursor: grab;
    touch-action: none;
    z-index: 1;
  }
  .pin.still {
    cursor: default;
  }
  .pin.drag {
    cursor: grabbing;
  }
  .pin::after {
    content: '';
    width: 2px;
    height: 6px;
    background: var(--ink-1);
  }
  .flag {
    padding: 1px 6px;
    border-radius: var(--r-full);
    background: var(--ink-1);
    color: var(--ink-inverse);
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    font-weight: 600;
    white-space: nowrap;
    max-width: 96px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pin.off .flag {
    background: var(--critical);
  }
  .pin.off::after {
    background: var(--critical);
  }
  .pin:focus-visible {
    outline: none;
  }
  .pin:focus-visible .flag {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .under,
  .axis {
    position: relative;
    height: 16px;
  }
  .reset,
  .axis span {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(14px * var(--fs, 1));
    white-space: nowrap;
  }
  .reset {
    color: var(--usage-ink);
    font-weight: 600;
  }
  .axis span {
    color: var(--ink-3);
  }
  .axis span:first-child {
    transform: none;
  }
  .axis span:last-child {
    transform: translateX(-100%);
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
