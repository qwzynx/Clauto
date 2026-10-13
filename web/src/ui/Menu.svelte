<script lang="ts" module>
  export interface MenuItem {
    id: string;
    label: string;
    icon?: string;
    meta?: string;
    description?: string;
    group?: string;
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
    id = undefined,
  }: { items: MenuItem[]; onselect: (item: MenuItem) => void; label: string; role?: 'menu' | 'listbox'; id?: string } = $props();

  let list: HTMLDivElement;
  const hasChecks = $derived(items.some((i) => i.checked !== undefined));
  const itemRole = $derived(role === 'listbox' ? 'option' : hasChecks ? 'menuitemradio' : 'menuitem');

  function els() {
    return [...list.querySelectorAll<HTMLElement>('.mi:not([aria-disabled="true"])')];
  }
  let typed = '';
  let typedAt = 0;
  function key(e: KeyboardEvent) {
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const all = els();
    if (!all.length) return;
    const i = all.indexOf(document.activeElement as HTMLElement);
    let n = -1;
    if (e.key === 'ArrowDown') n = (i + 1) % all.length;
    else if (e.key === 'ArrowUp') n = (i - 1 + all.length) % all.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = all.length - 1;
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      typed = e.timeStamp - typedAt < 650 ? typed + e.key.toLowerCase() : e.key.toLowerCase();
      typedAt = e.timeStamp;
      const query = [...typed].every((ch) => ch === typed[0]) ? typed[0] : typed;
      const start = query.length === 1 ? i + 1 : Math.max(0, i);
      for (let j = 0; j < all.length; j++) {
        const candidate = (start + j) % all.length;
        if (all[candidate].dataset.label?.toLowerCase().startsWith(query)) { n = candidate; break; }
      }
    } else return;
    e.preventDefault();
    if (n >= 0) {
      all[n]?.focus({ preventScroll: true });
      all[n]?.scrollIntoView({ block: 'nearest' });
    }
  }
  function act(e: KeyboardEvent, item: MenuItem) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!item.disabled) onselect(item);
    }
  }
  const first = $derived.by(() => {
    const checked = items.findIndex((i) => !i.disabled && i.checked);
    return checked >= 0 ? checked : items.findIndex((i) => !i.disabled);
  });
</script>

<div class="menu" {id} {role} aria-label={label} bind:this={list} tabindex="-1" onkeydown={key}>
  {#each items as item, i (item.id)}
    {#if item.group && item.group !== items[i - 1]?.group}<div class="mi-group" role="presentation">{item.group}</div>{/if}
    {#if item.separator}<div class="sep" role="separator"></div>{/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (role is menuitem/option, chosen at runtime) -->
    <div
      class="mi"
      class:danger={item.danger}
      class:chosen={item.checked}
      data-label={item.label}
      role={itemRole}
      tabindex={i === first ? 0 : -1}
      aria-disabled={item.disabled || undefined}
      aria-checked={itemRole === 'menuitemradio' ? !!item.checked : undefined}
      aria-selected={itemRole === 'option' ? !!item.checked : undefined}
      onclick={() => !item.disabled && onselect(item)}
      onkeydown={(e) => act(e, item)}
    >
      {#if item.icon}<span class="mi-icon"><Icon name={item.icon} size={16} /></span>{/if}
      <span class="mi-copy"><span class="mi-label">{item.label}</span>{#if item.description}<span class="mi-description">{item.description}</span>{/if}</span>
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
    gap: 3px;
  }
  .mi {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 38px;
    padding: 8px 10px;
    border-radius: var(--r-md);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-2);
    cursor: pointer;
    outline: none;
    user-select: none;
    transition: background-color var(--dur-2), color var(--dur-2), box-shadow var(--dur-2);
  }
  .mi:hover:not([aria-disabled='true']),
  .mi:focus {
    background: var(--hover);
    color: var(--ink-1);
  }
  .mi.chosen {
    background: var(--usage-wash);
    color: var(--usage-ink);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--usage) 18%, transparent);
  }
  .mi.chosen:hover, .mi.chosen:focus {
    background: color-mix(in srgb, var(--usage) 20%, var(--surface-1));
  }
  .mi:focus-visible {
    outline: var(--focus-w) solid var(--focus);
    outline-offset: -2px;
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
  .mi-copy {
    flex: 1;
    min-width: 0;
  }
  .mi-label { display: block; overflow-wrap: anywhere; }
  .chosen .mi-label { font-weight: 600; }
  .mi-description { display: block; margin-top: 2px; font-size: calc(11px * var(--fs)); line-height: calc(16px * var(--fs)); color: var(--ink-3); }
  .mi-group { padding: 8px 10px 3px; font-size: calc(10px * var(--fs)); font-weight: 600; color: var(--ink-3); letter-spacing: .06em; text-transform: uppercase; }
  .mi-meta {
    max-width: 45%;
    text-align: right;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .mi-check {
    display: inline-flex;
    width: 16px;
    flex-shrink: 0;
    color: var(--usage-ink);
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
