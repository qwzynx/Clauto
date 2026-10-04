<script lang="ts">
  // Tablist. Tabs get id `${id}-tab-<item>` and control `${id}-panel-<item>`: render the panel with
  // <div role="tabpanel" id="{id}-panel-{value}" aria-labelledby="{id}-tab-{value}">.
  let {
    items,
    value = $bindable(),
    label,
    id = 'tabs',
    onchange,
  }: { items: { id: string; label: string; meta?: string }[]; value: string; label: string; id?: string; onchange?: (v: string) => void } = $props();

  let list: HTMLDivElement;
  let bar = $state({ x: 0, w: 0 });

  $effect(() => {
    void value;
    void items.length;
    const el = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el) bar = { x: el.offsetLeft, w: el.offsetWidth };
  });

  function select(v: string, focus = false) {
    value = v;
    onchange?.(v);
    if (focus) list.querySelector<HTMLElement>(`#${CSS.escape(`${id}-tab-${v}`)}`)?.focus();
  }
  function key(e: KeyboardEvent) {
    const i = items.findIndex((t) => t.id === value);
    let n = -1;
    if (e.key === 'ArrowRight') n = (i + 1) % items.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = items.length - 1;
    if (n < 0) return;
    e.preventDefault();
    select(items[n].id, true);
  }
</script>

<div class="tabs" role="tablist" aria-label={label} bind:this={list} tabindex="-1" onkeydown={key}>
  {#each items as t (t.id)}
    <button
      type="button"
      role="tab"
      id="{id}-tab-{t.id}"
      aria-controls="{id}-panel-{t.id}"
      aria-selected={value === t.id}
      tabindex={value === t.id ? 0 : -1}
      class="tab"
      onclick={() => select(t.id)}
    >
      {t.label}{#if t.meta}<span class="meta tabular">{t.meta}</span>{/if}
    </button>
  {/each}
  <span class="bar" style="transform: translateX({bar.x}px) scaleX({bar.w})" aria-hidden="true"></span>
</div>

<style>
  .tabs {
    position: relative;
    display: flex;
    gap: 4px;
    border-bottom: 1px solid var(--line-subtle);
    overflow-x: auto;
    scrollbar-width: none;
    outline: none;
  }
  .tab {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    min-height: 36px;
    padding: 0 10px;
    border-radius: var(--r-sm) var(--r-sm) 0 0;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-3);
    white-space: nowrap;
    line-height: 36px; /* centres the label in the tab; the tab grows (min-height) with bigger text */
    transition: color var(--dur-2);
  }
  .tab:hover {
    color: var(--ink-1);
  }
  .tab[aria-selected='true'] {
    color: var(--ink-1);
  }
  .tab:focus-visible {
    outline-offset: -2px;
  }
  .meta {
    font-weight: 500;
    color: var(--ink-3);
  }
  .bar {
    position: absolute;
    left: 0;
    bottom: -1px;
    width: 1px;
    height: 2px;
    background: var(--focus);
    transform-origin: left center;
    transition: transform 260ms var(--ease-in-out);
  }
  @media (pointer: coarse) {
    .tab {
      min-height: 44px;
      line-height: 44px;
    }
  }
</style>
