<script lang="ts">
  import type { Snippet } from 'svelte';
  import Panel from '../../ui/Panel.svelte';
  import PanelHeader from '../../ui/PanelHeader.svelte';
  import CopyButton from '../../ui/CopyButton.svelte';

  // A titled panel on the run page; `copy` adds the copy button to the header.
  let {
    title,
    copy = undefined,
    copyLabel = undefined,
    tone = 'default',
    meta = undefined,
    children,
  }: {
    title: string;
    copy?: string | (() => string);
    copyLabel?: string;
    tone?: 'default' | 'alert-critical';
    meta?: Snippet;
    children: Snippet;
  } = $props();
  const id = `sec-${Math.random().toString(36).slice(2, 8)}`;
</script>

<Panel {tone} labelledby={id}>
  <PanelHeader {title} {id} {meta}>
    {#snippet actions()}
      {#if copy !== undefined}<CopyButton text={copy} label={copyLabel ?? `Copy ${title.toLowerCase()}`} />{/if}
    {/snippet}
  </PanelHeader>
  <div class="body">{@render children()}</div>
</Panel>

<style>
  .body {
    min-width: 0;
  }
</style>
