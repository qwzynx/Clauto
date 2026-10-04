<script lang="ts">
  import { untrack } from 'svelte';
  import type { LogLine } from '../lib/store.svelte.ts';
  import { persisted, PREF } from '../lib/prefs.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import Icon from '../components/Icon.svelte';
  import CopyButton from './CopyButton.svelte';

  // The run log: streamed lines in a sunken well. Follows the tail; scrolling up pauses that and
  // shows "↓ New output". Text lines read as prose, tool/info lines as quiet mono.
  let {
    lines,
    running = false,
    resultText = null,
    maxHeight = '420px',
    wrap = undefined,
    label = 'Run output',
    empty = 'No output yet.',
    toolbar = true,
  }: {
    lines: LogLine[];
    running?: boolean;
    /** Final answer, shown under the log. */
    resultText?: string | null;
    maxHeight?: string;
    /** Force wrapping on/off; by default the viewer's saved choice (clauto.ui.logWrap, on). */
    wrap?: boolean;
    label?: string;
    empty?: string;
    /** Show the wrap / copy buttons. */
    toolbar?: boolean;
  } = $props();

  const wrapPref = persisted(PREF.logWrap, true);
  const wrapping = $derived(wrap ?? wrapPref.value);

  let scroller: HTMLDivElement;
  let atBottom = $state(true);
  let unseen = $state(false);
  // Lines at or past this index animate in. A burst (>10 lines at once) doesn't animate.
  let animFrom = $state(Number.POSITIVE_INFINITY);
  let lastLen = 0;
  let lastAt = 0;

  $effect.pre(() => {
    const n = lines.length;
    if (n === lastLen) return;
    const now = performance.now();
    const burst = n - lastLen > 10 || now - lastAt < 100;
    animFrom = n < lastLen || burst || lastLen === 0 ? n : lastLen;
    lastLen = n;
    lastAt = now;
  });

  // Follow the tail, or flag "New output" when more arrived while scrolled up. Only the line count and the
  // result text are tracked: scrolling (atBottom) must not re-run this, or it would flag output that isn't there.
  let seenLen = 0;
  let seenResult: string | null = null;
  $effect(() => {
    const n = lines.length;
    const result = resultText;
    if (!scroller) return;
    untrack(() => {
      // A shorter log while running is the buffer trimming its oldest lines: new output still arrived.
      const grew = n > seenLen || (running && n < seenLen) || result !== seenResult;
      if (atBottom) scroller.scrollTop = scroller.scrollHeight;
      else if (grew && seenLen > 0) unseen = true;
      seenLen = n;
      seenResult = result;
    });
  });

  function onScroll() {
    atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
    if (atBottom) unseen = false;
  }
  function jump() {
    scroller.scrollTo({ top: scroller.scrollHeight });
    unseen = false;
  }
  const all = () => [...lines.map((l) => l.line), ...(resultText ? ['', resultText] : [])].join('\n');
</script>

<div class="log">
  {#if toolbar}
    <div class="log-tools">
      <button
        type="button"
        class="btn btn-ghost btn-icon btn-xs"
        aria-pressed={wrapping}
        aria-label="Wrap long lines"
        use:tooltip={wrapping ? 'Wrap: on' : 'Wrap: off'}
        onclick={() => (wrapPref.value = !wrapping)}><Icon name="wrap" size={16} /></button
      >
      <CopyButton text={all} label="Copy output" size="xs" />
    </div>
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrollable log must be keyboard-scrollable) -->
  <div
    class="log-scroll"
    class:nowrap={!wrapping}
    style="max-height: {maxHeight}"
    bind:this={scroller}
    onscroll={onScroll}
    role="log"
    aria-label={label}
    aria-live="off"
    tabindex="0"
  >
    {#if lines.length === 0 && !resultText && !running}
      <p class="log-empty">{empty}</p>
    {/if}
    {#each lines as l, i (i)}
      <div class="ln ln-{l.kind}" class:in={i >= animFrom}>{#if l.kind === 'tool'}<span class="arrow">→&nbsp;</span>{/if}{l.line}</div>
    {/each}
    {#if running}<span class="caret" aria-hidden="true">▍</span>{/if}
    {#if resultText}<div class="result">{resultText}</div>{/if}
  </div>
  {#if unseen && !atBottom}
    <button type="button" class="newpill" onclick={jump}><Icon name="arrow-down" size={14} />New output</button>
  {/if}
</div>

<style>
  .log {
    position: relative;
    min-width: 0;
    border: 1px solid var(--line-subtle);
    border-radius: var(--r-lg);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .log-tools {
    position: absolute;
    top: 4px;
    right: 4px;
    z-index: 1;
    display: flex;
    gap: 2px;
    border-radius: var(--r-sm);
    background: color-mix(in srgb, var(--surface-2) 85%, transparent);
  }
  .log-scroll {
    overflow: auto;
    padding: 12px 14px;
    font-family: var(--font-mono);
    font-size: calc(12.5px * var(--fs, 1));
    line-height: 1.6;
    color: var(--ink-2);
    overscroll-behavior: contain;
    border-radius: inherit;
  }
  .log-scroll:focus-visible {
    outline-offset: -2px;
  }
  .ln {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  /* room for the wrap/copy buttons on the first line only */
  .ln:first-child,
  .log-empty {
    padding-right: 60px;
  }
  .nowrap .ln {
    white-space: pre;
    overflow-wrap: normal;
  }
  .ln.in {
    animation: rise 140ms var(--ease-out) backwards;
    --rise: 4px;
  }
  .ln-text {
    margin: 4px 0;
    font-family: var(--font-sans);
    font-size: calc(14px * var(--fs, 1));
    line-height: 1.55;
    color: var(--ink-1);
  }
  .ln-tool,
  .ln-info {
    color: var(--ink-3);
  }
  .arrow {
    color: var(--ink-4);
  }
  .ln-error {
    color: var(--critical-ink);
  }
  .caret {
    display: inline-block;
    color: var(--usage);
    animation: caret var(--period-caret) steps(1) infinite;
  }
  .result {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--line-subtle);
    font-family: var(--font-sans);
    font-size: calc(14px * var(--fs, 1));
    line-height: 1.55;
    color: var(--ink-1);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .log-empty {
    font-family: var(--font-sans);
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .newpill {
    position: absolute;
    left: 50%;
    bottom: 10px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 28px;
    padding: 0 12px;
    border-radius: 999px;
    background: var(--ink-1);
    color: var(--ink-inverse);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
    box-shadow: var(--e2);
    transform: translateX(-50%);
    animation: fade-in var(--dur-3) var(--ease-out);
  }
  @media (pointer: coarse) {
    .newpill {
      min-height: 36px;
    }
  }
</style>
