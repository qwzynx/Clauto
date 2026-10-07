<script lang="ts">
  import { tick } from 'svelte';
  import type { ModelOption } from '../../../../shared/types.ts';

  // A model, chosen from the provider's list. A name that isn't on it stays chosen as itself, and "Other model…"
  // swaps the list for a text field to type one: Enter or leaving the field keeps it, Escape goes back unchanged.
  let {
    value = $bindable(),
    options,
    id = undefined,
    label,
  }: { value: string; options: ModelOption[]; id?: string; label: string } = $props();

  const OTHER = '\u0000other';
  const known = $derived(options.some((o) => o.id === value));
  let typing = $state(false);
  let draft = $state('');
  let field = $state<HTMLInputElement | null>(null);
  let list = $state<HTMLSelectElement | null>(null);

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
  <select bind:this={list} {id} class="input" value={value} aria-label={label} onchange={(e) => void pick(e.currentTarget.value)}>
    {#each options as o (o.id)}<option value={o.id} title={o.description}>{o.label}</option>{/each}
    {#if !known && value}<option value={value}>{value}</option>{/if}
    <option value={OTHER}>Other model…</option>
  </select>
{/if}
