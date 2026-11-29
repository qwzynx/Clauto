<script lang="ts">
  import { onMount } from 'svelte';
  import NumberTicker from '../../ui/NumberTicker.svelte';
  import { pct } from '../../lib/format.ts';

  // One instrument of the cluster: a 270° dial, open at the bottom, read from the outside in.
  //   ticks every 5%, longer every 25% · the used arc (amber within 10 points of the limit, red past it)
  //   · a pale arc on to where this pace lands by the reset (amber when that passes the limit)
  //   · a hatched arc for what the prompt being typed would add · a thin inner arc for how much of the time has gone
  //   · an orange notch at the limit autopilot stops at.
  // Drawn on a 140 box; every arc is a circle with pathLength 100, of which the dial's 270° is 75.
  let {
    value,
    limit,
    projected = null,
    time = null,
    estimate = null,
    limited = false,
    size = 132,
    label,
  }: {
    value: number | null;
    limit: number;
    /** Where the pace lands by the reset, 0..100. */
    projected?: number | null;
    /** How much of the window's time has gone, 0..100. */
    time?: number | null;
    /** What the prompt being typed would add, in points. */
    estimate?: { lo: number; hi: number } | null;
    /** Stopped by the provider: the face says so instead of a number. */
    limited?: boolean;
    size?: number;
    /** What is measured, e.g. "5-hour window". */
    label: string;
  } = $props();

  const ARC = 75;
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const v = $derived(value === null || !Number.isFinite(value) ? null : clamp(value));
  const over = $derived(v !== null && v >= limit);
  const near = $derived(v !== null && !over && v >= limit - 10);
  const proj = $derived(v !== null && projected !== null ? Math.max(v, clamp(projected)) : null);
  const est = $derived(v !== null && estimate ? Math.min(100, v + Math.max(0, estimate.hi)) : null);

  // The first paint sweeps up from 0; afterwards the arcs glide between readings.
  let shown = $state(false);
  onMount(() => {
    const id = requestAnimationFrame(() => (shown = true));
    return () => cancelAnimationFrame(id);
  });
  const len = (n: number | null) => (shown && n !== null ? (ARC * n) / 100 : 0);

  const minor = `${Array(20).fill('0.3 3.45').join(' ')} 0.3 1000`;
  const major = `${Array(4).fill('0.5 18.25').join(' ')} 0.5 1000`;

  const text = $derived.by(() => {
    if (limited) return `${label}: limit reached`;
    if (v === null) return `${label}: no reading yet`;
    // At 100% there is no autopilot budget to stop at (simple mode measures the whole account).
    const parts = [`${pct(value)} of the ${label} used${limit < 100 ? `, autopilot stops at ${pct(limit)}` : ''}`];
    if (time !== null) parts.push(`${pct(time, 0)} of the time gone`);
    if (projected !== null) parts.push(`about ${pct(projected, 0)} by the reset at this pace`);
    if (estimate) parts.push(`this prompt adds about ${pct(estimate.lo)}–${pct(estimate.hi)}`);
    return parts.join('; ');
  });
</script>

<div
  class="pg"
  class:big={size >= 120}
  style="--pg: {size}px"
  role="meter"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={v ?? undefined}
  aria-valuetext={text}
>
  <svg viewBox="0 0 140 140" aria-hidden="true">
    <g transform="rotate(135 70 70)" fill="none">
      <circle class="tick" cx="70" cy="70" r="64" pathLength="100" stroke-width="3" stroke-dasharray={minor} />
      <circle class="tick major" cx="70" cy="70" r="64" pathLength="100" stroke-width="7" stroke-dasharray={major} />
      <circle class="track" cx="70" cy="70" r="51" pathLength="100" stroke-width="11" stroke-dasharray="{ARC} 100" />
      {#if proj !== null && proj > (v ?? 0)}
        <circle class="arc ghost" class:warn={proj > limit} cx="70" cy="70" r="51" pathLength="100" stroke-width="11" style="stroke-dasharray: {len(proj)} 100" />
      {/if}
      {#if est !== null && est > (v ?? 0)}
        <circle class="arc hatch" cx="70" cy="70" r="51" pathLength="100" stroke-width="11" style="stroke-dasharray: 0 {len(v)} {Math.max(0, len(est) - len(v))} 200" />
      {/if}
      <circle
        class="arc used"
        class:over
        class:near
        class:empty={v === null || v <= 0}
        cx="70"
        cy="70"
        r="51"
        pathLength="100"
        stroke-width="11"
        style="stroke-dasharray: {len(v)} 100"
      />
      <circle class="time-track" cx="70" cy="70" r="39" pathLength="100" stroke-width="3" stroke-dasharray="{ARC} 100" />
      {#if time !== null}
        <circle class="arc time" cx="70" cy="70" r="39" pathLength="100" stroke-width="3" style="stroke-dasharray: {len(time)} 100" />
      {/if}
    </g>
    <!-- A limit of 100% is the account's own (simple mode has no autopilot budget): nothing to mark before it. -->
    {#if limit < 100}<line class="notch" x1="112" y1="70" x2="130" y2="70" stroke-width="3.5" style="transform: rotate({135 + 2.7 * clamp(limit)}deg)" />{/if}
  </svg>
  <div class="face">
    {#if limited}
      <span class="num lim">LIMIT</span>
      <span class="sub lim">reached</span>
    {:else}
      <span class="num">{#if v === null}–{:else}<NumberTicker {value} />{/if}</span>
      <span class="sub" class:lim={over}>{v === null ? 'no reading' : limit >= 100 ? 'used' : `${over ? 'over' : 'of'} ${pct(limit)}`}</span>
    {/if}
  </div>
</div>

<style>
  .pg {
    position: relative;
    flex: none;
    width: var(--pg);
    height: var(--pg);
  }
  svg {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  .tick {
    stroke: var(--line);
  }
  .tick.major {
    stroke: var(--ink-4);
  }
  .track {
    stroke: var(--usage-track);
  }
  .arc {
    stroke-linecap: round;
    transition: stroke-dasharray var(--dur-data) var(--ease-out);
  }
  .used {
    stroke: var(--usage);
  }
  .used.near {
    stroke: var(--warning);
  }
  .used.over {
    stroke: var(--critical);
  }
  .used.empty {
    opacity: 0;
  }
  .ghost {
    stroke: color-mix(in srgb, var(--usage) 30%, transparent);
  }
  .ghost.warn {
    stroke: color-mix(in srgb, var(--warning) 26%, transparent);
  }
  .hatch {
    stroke: url(#clauto-hatch) var(--usage-hi);
    stroke-linecap: butt;
    animation: fade-in 200ms var(--ease-out);
  }
  .time-track {
    stroke: var(--line-subtle);
    stroke-linecap: round;
  }
  .time {
    stroke: var(--ink-3);
  }
  .notch {
    stroke: var(--limit);
    stroke-linecap: round;
    transform-origin: 70px 70px;
    transition: transform var(--dur-data) var(--ease-in-out);
  }
  .face {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding-top: 4px;
    pointer-events: none;
  }
  .num {
    font-size: calc(var(--pg) * 0.175 * min(var(--fs, 1), 1.15));
    line-height: 1;
    font-weight: 650;
    letter-spacing: -0.03em;
    font-variant-numeric: tabular-nums;
    color: var(--ink-1);
  }
  .num.lim {
    font-size: calc(var(--pg) * 0.13 * min(var(--fs, 1), 1.15));
    letter-spacing: 0.02em;
  }
  .sub {
    margin-top: 3px;
    font-size: calc(10.5px * min(var(--fs, 1), 1.15));
    font-weight: 550;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .lim {
    color: var(--critical-ink);
  }
  @media (forced-colors: active) {
    .used,
    .used.near,
    .used.over {
      stroke: Highlight;
    }
    .notch {
      stroke: CanvasText;
    }
    .track,
    .time-track,
    .tick {
      stroke: GrayText;
    }
  }
</style>
