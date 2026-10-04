<script lang="ts" module>
  export interface MenuItem {
    id: string;
    label: string;
    icon?: string;
    meta?: string;
    /** Shows a check (menu: menuitemradio; listbox: aria-selected). */
    checked?: boolean;
    disabled?: boolean;
    danger?: boolean;
    /** Draw a divider above this item. */
    separator?: boolean;
  }
</script>

<script lang="ts">
  import Icon from '../components/Icon.svelte';

  // Keyboard list for a Popover: ↑/↓/Home/End move, Enter/Space select, typing jumps to a label.
  let {
    items,
    onselect,
    label,
    role = 'menu',
  }: { items: MenuItem[]; onselect: (item: MenuItem) => void; label: string; role?: 'menu' | 'listbox' } = $props();

  let list: HTMLDivElement;
  const hasChecks = $derived(items.some((i) => i.checked !== undefined));
  const itemRole = $derived(role === 'listbox' ? 'option' : hasChecks ? 'menuitemradio' : 'menuitem');

  function els() {
    return [...list.querySelectorAll<HTMLElement>('.mi:not([aria-disabled="true"])')];
  }
  function key(e: KeyboardEvent) {
    const all = els();
    const i = all.indexOf(document.activeElement as HTMLElement);
    let n = -1;
    if (e.key === 'ArrowDown') n = (i + 1) % all.length;
    else if (e.key === 'ArrowUp') n = (i - 1 + all.length) % all.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = all.length - 1;
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      const ch = e.key.toLowerCase();
      n = all.findIndex((el, j) => j > i && el.textContent?.trim().toLowerCase().startsWith(ch));
      if (n < 0) n = all.findIndex((el) => el.textContent?.trim().toLowerCase().startsWith(ch));
    } else return;
    e.preventDefault();
    if (n >= 0) all[n]?.focus();
  }
  function act(e: KeyboardEvent, item: MenuItem) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!item.disabled) onselect(item);
    }
  }
  const first = $derived(items.findIndex((i) => !i.disabled && (i.checked ?? true)));
</script>

<div class="menu" {role} aria-label={label} bind:this={list} tabindex="-1" onkeydown={key}>
  {#each items as item, i (item.id)}
    {#if item.separator}<div class="sep" role="separator"></div>{/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (role is menuitem/option, chosen at runtime) -->
    <div
      class="mi"
      class:danger={item.danger}
      role={itemRole}
      tabindex={i === first ? 0 : -1}
      aria-disabled={item.disabled || undefined}
      aria-checked={itemRole === 'menuitemradio' ? !!item.checked : undefined}
      aria-selected={itemRole === 'option' ? !!item.checked : undefined}
      onclick={() => !item.disabled && onselect(item)}
      onkeydown={(e) => act(e, item)}
    >
      {#if item.icon}<span class="mi-icon"><Icon name={item.icon} size={16} /></span>{/if}
      <span class="mi-label">{item.label}</span>
      {#if item.meta}<span class="mi-meta">{item.meta}</span>{/if}
      {#if hasChecks}<span class="mi-check">{#if item.checked}<Icon name="check" size={16} />{/if}</span>{/if}
    </div>
  {/each}
</div>

<style>
  .menu {
    display: flex;
    flex-direction: column;
    outline: none;
  }
  .mi {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 36px;
    padding: 0 10px;
    border-radius: var(--r-sm);
    font-size: calc(14px * var(--fs, 1));
    color: var(--ink-1);
    cursor: pointer;
    outline: none;
    user-select: none;
  }
  .mi:hover,
  .mi:focus-visible,
  .mi:focus {
    background: var(--hover);
  }
  .mi:focus-visible {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
  .mi[aria-disabled='true'] {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .mi.danger {
    color: var(--critical-ink);
  }
  .mi-icon {
    display: inline-flex;
    color: var(--ink-3);
  }
  .danger .mi-icon {
    color: inherit;
  }
  .mi-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mi-meta {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .mi-check {
    display: inline-flex;
    width: 16px;
    color: var(--ink-1);
  }
  .sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--line-subtle);
  }
  @media (pointer: coarse) {
    .mi {
      min-height: 44px;
    }
  }
</style>
