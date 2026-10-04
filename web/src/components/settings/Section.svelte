<script lang="ts">
  import type { Snippet } from 'svelte';
  import Panel from '../../ui/Panel.svelte';
  import PanelHeader from '../../ui/PanelHeader.svelte';

  // One Settings section: an anchor target (#settings-<id>) wrapping a Panel with its title and intro.
  let {
    id,
    title,
    icon,
    intro = undefined,
    actions = undefined,
    children,
  }: { id: string; title: string; icon: string; intro?: string; actions?: Snippet; children: Snippet } = $props();
</script>

<div id="settings-{id}" class="sec">
  <Panel labelledby="settings-{id}-h">
    <PanelHeader {title} {icon} id="settings-{id}-h" {actions} />
    {#if intro}<p class="intro">{intro}</p>{/if}
    {@render children()}
  </Panel>
</div>

<style>
  .sec {
    min-width: 0;
    /* The page already keeps --sp-top clear under the top bar (html scroll-padding); add what the sticky nav needs on top. */
    scroll-margin-top: max(0px, calc(var(--sticky-offset, 80px) - var(--sp-top, 0px)));
  }
  .intro {
    max-width: 64ch;
    margin: -4px 0 4px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
</style>
