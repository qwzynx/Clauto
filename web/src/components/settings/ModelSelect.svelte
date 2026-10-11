<script lang="ts">
  import { tick } from 'svelte';
  import Select from '../../ui/Select.svelte';
  import type { ModelOption } from '../../../../shared/types.ts';

  // A model, chosen from the provider's list. A name that isn't on it stays chosen as itself, and "Other model…"
  // swaps the list for a text field to type one: Enter or leaving the field keeps it, Escape goes back unchanged.
  let {
    value = $bindable(),
    options,
    id = undefined,
    label,
    disabled = false,
  }: { value: string; options: ModelOption[]; id?: string; label: string; disabled?: boolean } = $props();

  const OTHER = '\u0000other';
  const known = $derived(options.some((o) => o.id === value));
  let typing = $state(false);
  let draft = $state('');
  let field = $state<HTMLInputElement | null>(null);
  let list = $state<HTMLButtonElement>();
  const choices = $derived([
    ...options.map((o) => ({ value: o.id, label: o.label, description: o.description })),
    ...(!known && value ? [{ value, label: value }] : []),
    { value: OTHER, label: 'Other model…', description: 'Enter a model name' },
  ]);

  async function pick(v: string) {
    if (v !== OTHER) return void (value = v);
    draft = known ? '' : value;
    typing = true;
    await tick();
    field?.focus();
  }
  async function close(keep: boolean, refocus: boolean) {
    if (!typing) return;
    if (keep && draft.trim()) value = draft.trim();
    typing = false;
    if (!refocus) return;
    await tick();
    list?.focus();
  }
</script>

{#if typing}
  <input
    bind:this={field}
    {id}
    {disabled}
    class="input input-mono"
    bind:value={draft}
    aria-label={label}
    placeholder="Model name"
    spellcheck="false"
    autocomplete="off"
    onkeydown={(e) => {
      if (e.key === 'Enter') void close(true, true);
      else if (e.key === 'Escape') void close(false, true);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }}
    onblur={() => void close(true, false)}
  />
{:else}
  <Select bind:trigger={list} {id} {value} {label} {disabled} options={choices} onchange={(v) => void pick(v)} />
{/if}
