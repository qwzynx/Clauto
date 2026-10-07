<script lang="ts" module>
  export interface SelectOption<T extends string | number = string | number> {
    value: T;
    label: string;
    description?: string;
    group?: string;
    disabled?: boolean;
  }
</script>

<script lang="ts" generics="T extends string | number">
  import Icon from '../components/Icon.svelte';
  import Menu from './Menu.svelte';
  import Popover from './Popover.svelte';

  let {
    options, value = $bindable(), label, id, disabled = false,
    size = 'md', inline = false, class: className = '', onchange,
    trigger = $bindable<HTMLButtonElement>(),
  }: {
    options: readonly SelectOption<T>[];
    value: T;
    label: string;
    id?: string;
    disabled?: boolean;
    size?: 'sm' | 'md';
    inline?: boolean;
    class?: string;
    onchange?: (value: T) => void;
    trigger?: HTMLButtonElement;
  } = $props();

  const uid = $props.id();
  const listId = `${uid}-options`;
  const current = $derived(options.find((o) => o.value === value));
  const selectedLabel = $derived(current?.label ?? String(value === '' ? 'Choose…' : value));
  const items = $derived(options.map((o, i) => ({
    id: String(i), label: o.label, description: o.description,
    group: o.group, disabled: o.disabled, checked: o.value === value,
  })));
  let open = $state(false);
  let width = $state(220);

  function show() {
    if (disabled || !options.length) return;
    width = Math.max(220, trigger?.getBoundingClientRect().width ?? 0);
    open = true;
  }
  function pick(index: string) {
    const option = options[Number(index)];
    if (!option || option.disabled) return;
    open = false;
    trigger?.focus({ preventScroll: true });
    if (option.value !== value) {
      value = option.value;
      onchange?.(value);
    }
  }
  $effect(() => { if (disabled || !options.length) open = false; });
</script>

<button
  bind:this={trigger} {id} type="button" disabled={disabled || !options.length}
  class="select-trigger select-{size} {className}" class:select-inline={inline}
  aria-label={`${label}: ${selectedLabel}`} aria-haspopup="listbox" aria-expanded={open}
  aria-controls={open ? listId : undefined}
  onclick={() => open ? (open = false) : show()}
  onkeydown={(e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      show();
    }
  }}
>
  <span class="select-value">{selectedLabel}</span>
  <span class="select-chevron" aria-hidden="true"><Icon name="chevron-down" size={14} /></span>
</button>
<Popover bind:open anchor={trigger} {width} title={label}>
  <Menu id={listId} {items} {label} role="listbox" onselect={(item) => pick(item.id)} />
</Popover>
