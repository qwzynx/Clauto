<script lang="ts">
  import Icon from './Icon.svelte';
  let {
    value = $bindable([]),
    locked = [],
    suggestions = [],
    placeholder = 'Add…',
  }: { value: string[]; locked?: string[]; suggestions?: string[]; placeholder?: string } = $props();

  let draft = $state('');
  const open = $derived(suggestions.filter((s) => !value.includes(s) && !locked.includes(s) && s.toLowerCase().includes(draft.toLowerCase())).slice(0, 6));

  function add(v = draft) {
    const t = v.trim();
    if (t && !value.includes(t) && !locked.includes(t)) value = [...value, t];
    draft = '';
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    } else if (e.key === 'Backspace' && !draft && value.length) value = value.slice(0, -1);
  }
</script>

<div class="rounded-xl border border-line bg-surface p-2 focus-within:border-line-strong">
  <div class="flex flex-wrap gap-1.5">
    {#each locked as l}
      <span class="inline-flex h-7 items-center gap-1 rounded-md bg-surface-2 px-2 font-mono text-[12px] text-ink-3" title="Always allowed"><Icon name="lock" size={11} />{l}</span>
    {/each}
    {#each value as v}
      <span class="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2 font-mono text-[12px]">
        {v}
        <button type="button" class="text-ink-3 hover:text-critical" onclick={() => (value = value.filter((x) => x !== v))} aria-label="Remove {v}"><Icon name="close" size={12} /></button>
      </span>
    {/each}
    <input class="h-7 min-w-40 flex-1 bg-transparent px-1 font-mono text-[12.5px] outline-none placeholder:font-sans placeholder:text-ink-3" bind:value={draft} onkeydown={key} onblur={() => add()} {placeholder} />
  </div>
  {#if draft && open.length}
    <div class="mt-2 flex flex-wrap gap-1.5 border-t border-line pt-2">
      {#each open as s}<button type="button" class="chip h-7 font-mono text-[12px]" onmousedown={(e) => (e.preventDefault(), add(s))}>+ {s}</button>{/each}
    </div>
  {/if}
</div>
