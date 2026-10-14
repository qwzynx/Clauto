<script lang="ts">
  import { onMount } from 'svelte';
  import { PROVIDER_SHORT, type AppState } from '../../../../shared/types.ts';
  import Panel from '../../ui/Panel.svelte';
  import UsagePanel from './UsagePanel.svelte';
  import AutopilotZone from './AutopilotZone.svelte';
  import LimitBanner from './LimitBanner.svelte';
  import { providers, ui } from '../../lib/store.svelte.ts';

  let { s, class: cls = '', style = undefined }: { s: AppState; class?: string; style?: string } = $props();

  // The shell shows status in the top bar only while this panel is out of view.
  let root = $state<HTMLElement>();
  onMount(() => {
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => (ui.nowVisible = e.isIntersecting), { rootMargin: '-56px 0px 0px 0px' });
    io.observe(root);
    return () => {
      io.disconnect();
      ui.nowVisible = true;
    };
  });
</script>

<div bind:this={root} class="now {cls}" {style}>
  <Panel label="Now: usage and autopilot" class="overview-panel">
    {#each providers() as p (p)}<LimitBanner usage={s.providerUsage[p]} settings={s.settings} provider={PROVIDER_SHORT[p]} />{/each}
    <div class="zones">
      <div class="zone"><UsagePanel {s} /></div>
      <div class="zone zone-2"><AutopilotZone {s} /></div>
    </div>
  </Panel>
</div>

<style>
  .now {
    min-width: 0;
  }
  .zones {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
  }
  .zone {
    min-width: 0;
  }
  /* Narrower than a laptop, usage and autopilot each get the panel's full width, one above the other, so each can lay
     itself out across it (autopilot puts its effort dial beside the controls) instead of both being squeezed. */
  .zone-2 {
    margin: 18px calc(-1 * var(--panel-x, 18px)) 0;
    padding: 18px var(--panel-x, 18px) 0;
    border-top: 1px solid var(--line-subtle);
  }
  @media (min-width: 1024px) {
    .zones {
      grid-template-columns: minmax(320px, 5fr) 7fr;
    }
    .zone {
      padding-right: 20px;
    }
    .zone-2 {
      margin: 0;
      padding: 0 0 0 20px;
      border-top: 0;
      border-left: 1px solid var(--line-subtle);
    }
  }
</style>
