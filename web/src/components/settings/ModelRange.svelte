<script lang="ts">
  import { modelScale, rangeBounds } from '../../../../shared/scale.ts';
  import type { Effort, Rung, RungRange } from '../../../../shared/types.ts';
  import { tooltip } from '../../lib/tooltip.ts';

  // Autopilot's range on one provider's ladder: every model at every effort in a line, weakest on the left and
  // strongest on the right, as bars that grow to the right. The two handles set the weakest and strongest
  // autopilot may pick on its own. An end at the edge of the line is saved as open (null), so it follows the ladder.
  let {
    range = $bindable(),
    ladder,
    efforts,
    name,
  }: { range: RungRange; ladder: Rung[]; efforts: readonly Effort[]; name: string } = $props();

  const scale = $derived(modelScale(ladder, efforts));
  const n = $derived(scale.length);
  const b = $derived(rangeBounds(scale, range));
  const open = $derived(b.lo === 0 && b.hi === n - 1);
  // The models along the line, each spanning the steps it has.
  const groups = $derived(
    scale.reduce<{ model: string; from: number; count: number }[]>((out, r, i) => {
      const last = out.at(-1);
      if (last?.model === r.model) last.count++;
      else out.push({ model: r.model, from: i, count: 1 });
      return out;
    }, []),
  );

  const show = (r: Rung | undefined) => (r ? `${r.model} ${r.effort}` : '');
  const at = (i: number) => ((i + 0.5) / Math.max(1, n)) * 100;

  function set(lo: number, hi: number) {
    lo = Math.max(0, Math.min(n - 1, lo));
    hi = Math.max(lo, Math.min(n - 1, hi));
    range = { min: lo === 0 ? null : scale[lo], max: hi === n - 1 ? null : scale[hi] };
  }

  let line: HTMLDivElement;
  let rect: DOMRect | null = null;
  let held = $state<'lo' | 'hi' | null>(null);
  let loEl = $state<HTMLElement>();
  let hiEl = $state<HTMLElement>();

  const stepAt = (x: number) => (rect ? Math.max(0, Math.min(n - 1, Math.floor(((x - rect.left) / rect.width) * n))) : 0);
  function moveTo(end: 'lo' | 'hi', i: number) {
    if (end === 'lo') set(Math.min(i, b.hi), b.hi);
    else set(b.lo, Math.max(i, b.lo));
  }
  function down(e: PointerEvent) {
    if (e.button !== 0 || n < 2) return;
    rect = line.getBoundingClientRect();
    const i = stepAt(e.clientX);
    // The nearer handle takes it; on a tie (both on one step) the side the pointer is on.
    const dLo = Math.abs(i - b.lo);
    const dHi = Math.abs(i - b.hi);
    held = dLo < dHi ? 'lo' : dHi < dLo ? 'hi' : i < b.lo ? 'lo' : 'hi';
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    (held === 'lo' ? loEl : hiEl)?.focus({ preventScroll: true });
    moveTo(held, i);
    e.preventDefault();
  }
  function move(e: PointerEvent) {
    if (held) moveTo(held, stepAt(e.clientX));
  }
  function up() {
    held = null;
    rect = null;
  }
  function key(end: 'lo' | 'hi', e: KeyboardEvent) {
    const cur = end === 'lo' ? b.lo : b.hi;
    const k = e.key;
    const next =
      k === 'ArrowRight' || k === 'ArrowUp' ? cur + 1
      : k === 'ArrowLeft' || k === 'ArrowDown' ? cur - 1
      : k === 'PageUp' ? cur + efforts.length
      : k === 'PageDown' ? cur - efforts.length
      : k === 'Home' ? 0
      : k === 'End' ? n - 1
      : null;
    if (next === null) return;
    moveTo(end, next);
    e.preventDefault();
  }
</script>

<div class="mr">
  <div class="head">
    <span class="ends"><span class="end">{show(scale[b.lo])}</span><span class="to" aria-hidden="true">→</span><span class="end">{show(scale[b.hi])}</span></span>
    {#if !open}
      <button type="button" class="btn btn-ghost btn-sm" onclick={() => (range = { min: null, max: null })}>Allow all</button>
    {:else}
      <span class="all">Every step allowed</span>
    {/if}
  </div>

  <div class="hit" bind:this={line} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} role="presentation">
    <div class="bars" style="--n: {n}">
      {#each scale as r, i (`${r.model}/${r.effort}`)}
        <span class="bar" class:on={i >= b.lo && i <= b.hi} style="height: {18 + (82 * (i + 1)) / n}%" use:tooltip={show(r)}></span>
      {/each}
    </div>
    <div class="track">
      <div class="fill" style="left: {at(b.lo)}%; right: {100 - at(b.hi)}%"></div>
      <span
        bind:this={loEl}
        class="handle"
        class:held={held === 'lo'}
        style="left: {at(b.lo)}%"
        role="slider"
        tabindex="0"
        aria-label="Weakest {name} model and effort autopilot may use"
        aria-valuemin={0}
        aria-valuemax={n - 1}
        aria-valuenow={b.lo}
        aria-valuetext={show(scale[b.lo])}
        onkeydown={(e) => key('lo', e)}
      ></span>
      <span
        bind:this={hiEl}
        class="handle"
        class:held={held === 'hi'}
        style="left: {at(b.hi)}%"
        role="slider"
        tabindex="0"
        aria-label="Strongest {name} model and effort autopilot may use"
        aria-valuemin={0}
        aria-valuemax={n - 1}
        aria-valuenow={b.hi}
        aria-valuetext={show(scale[b.hi])}
        onkeydown={(e) => key('hi', e)}
      ></span>
    </div>
    <div class="models" aria-hidden="true">
      {#each groups as g (g.model)}
        <span class="model" style="left: {(g.from / n) * 100}%; width: {(g.count / n) * 100}%">{g.model}</span>
      {/each}
    </div>
  </div>
  <div class="scale-ends" aria-hidden="true"><span>Weakest, lowest effort</span><span>Strongest, highest effort</span></div>
</div>

<style>
  .mr {
    display: grid;
    gap: 6px;
    min-width: 0;
    max-width: 560px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 32px;
  }
  .ends {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px;
    font-weight: 650;
    font-size: calc(15px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    color: var(--ink-1);
  }
  .to {
    color: var(--ink-3);
    font-weight: 400;
  }
  .all {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .hit {
    padding: 4px 12px 0;
    touch-action: none;
    cursor: pointer;
    user-select: none;
  }
  .bars {
    display: grid;
    grid-template-columns: repeat(var(--n), minmax(0, 1fr));
    align-items: end;
    gap: 3px;
    height: 64px;
  }
  .bar {
    border-radius: 3px 3px 1px 1px;
    background: var(--surface-3);
    transition: background-color var(--dur-2) var(--ease-out);
  }
  .bar.on {
    background: var(--usage);
  }
  .track {
    position: relative;
    height: 6px;
    margin-top: 10px;
    border-radius: 999px;
    background: var(--surface-3);
  }
  .fill {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 999px;
    background: var(--usage);
  }
  .handle {
    position: absolute;
    top: 50%;
    width: 20px;
    height: 20px;
    margin: -10px 0 0 -10px;
    border-radius: 999px;
    background: var(--surface-raised);
    box-shadow:
      inset 0 0 0 2px var(--ink-1),
      0 1px 3px rgb(0 0 0 / 0.18);
    cursor: grab;
    transition: left var(--dur-2) var(--ease-out);
  }
  .handle.held {
    cursor: grabbing;
    transition: none;
  }
  .handle:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .models {
    position: relative;
    height: 18px;
    margin-top: 10px;
  }
  .model {
    position: absolute;
    top: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: center;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-2);
    border-top: 1px solid var(--line);
    padding-top: 2px;
  }
  .scale-ends {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 0 12px;
    font-size: calc(11px * var(--fs, 1));
    color: var(--ink-3);
  }
  @media (pointer: coarse) {
    .handle {
      width: 28px;
      height: 28px;
      margin: -14px 0 0 -14px;
    }
  }
  @media (forced-colors: active) {
    .bar.on,
    .fill {
      background: Highlight;
    }
    .bar,
    .track {
      border: 1px solid GrayText;
    }
  }
</style>
