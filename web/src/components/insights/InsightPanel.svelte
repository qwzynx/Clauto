<script lang="ts">
  import type { Snippet } from 'svelte';
  import { nextId } from './runs.svelte.ts';

  // One of Insights' panels: a heading, a line on what it shows (beside the heading or under it), controls on the
  // right, and the chart. As a Cockpit box (`box`) it fills the box, with a heading like the Cockpit's other panels,
  // and the chart takes the height that is left.
  let {
    title,
    sub = '',
    subInline = false,
    box = false,
    actions = undefined,
    children,
  }: {
    title: string;
    sub?: string;
    /** The line goes beside the heading (to the right) rather than under it. */
    subInline?: boolean;
    box?: boolean;
    actions?: Snippet;
    children: Snippet;
  } = $props();

  const hid = nextId('ins-h');
</script>

<section class="panel ins" class:box aria-labelledby={hid}>
  <div class="ph">
    <h2 id={hid}>{title}</h2>
    {#if sub && subInline}<span class="sub">{sub}</span>{/if}
    <span class="sp"></span>
    {@render actions?.()}
  </div>
  {#if sub && !subInline}<p class="sub below">{sub}</p>{/if}
  <div class="body">{@render children()}</div>
</section>

<style>
  .ins {
    min-width: 0;
  }
  h2 {
    font-size: calc(15px * var(--fs));
    line-height: calc(22px * var(--fs));
    font-weight: 600;
  }
  .ph {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
  }
  .sp {
    flex: 1;
  }
  .sub {
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  .below {
    margin-top: 2px;
  }
  /* A Cockpit box: the panel fills it, the heading reads like the Cockpit's own, and the chart gets the rest. */
  .box {
    height: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: auto;
    padding: 12px 18px 14px 20px;
  }
  .box .ph {
    min-height: 30px;
    flex-wrap: nowrap;
  }
  .box h2 {
    flex: none;
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .box .sub {
    font-size: calc(12px * var(--fs, 1));
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .box .body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
</style>
