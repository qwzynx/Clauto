<script lang="ts">
  import type { Snippet } from 'svelte';

  // The one surface recipe. Zones inside: wrap each in <div class="panel-zone">.
  let {
    tone = 'default',
    padding = 'default',
    as = 'section',
    label = undefined,
    labelledby = undefined,
    class: cls = '',
    style = undefined,
    children,
  }: {
    tone?: 'default' | 'sunken' | 'alert-warning' | 'alert-critical';
    padding?: 'default' | 'compact' | 'none';
    as?: 'section' | 'div' | 'article' | 'aside';
    label?: string;
    labelledby?: string;
    class?: string;
    style?: string;
    children: Snippet;
  } = $props();

  const toneCls = $derived(tone === 'sunken' ? 'panel-sunken' : tone === 'alert-warning' ? 'panel-alert-warning' : tone === 'alert-critical' ? 'panel-alert-critical' : '');
  const padCls = $derived(padding === 'none' ? 'panel-flush' : padding === 'compact' ? 'panel-compact' : '');
</script>

<svelte:element this={as} class="panel {toneCls} {padCls} {cls}" aria-label={label} aria-labelledby={labelledby} {style}>
  {@render children()}
</svelte:element>
