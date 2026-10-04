<script lang="ts" module>
  // The entrance stagger runs on the first paint of the session only.
  let introduced = false;
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '../lib/store.svelte.ts';
  import OnboardingCallout from '../components/OnboardingCallout.svelte';
  import NowPanel from '../components/now/NowPanel.svelte';
  import Composer from '../components/composer/Composer.svelte';
  import ActivityPanel from '../components/ActivityPanel.svelte';
  import InsightsPanel from '../components/InsightsPanel.svelte';

  const s = $derived(app.state!);
  const intro = !introduced;
  onMount(() => {
    introduced = true;
  });
  const i = (n: number) => (intro ? `--i: ${n}` : undefined);
  const rise = intro ? 'rise' : '';
</script>

<div class="dash">
  <!-- The first-run checklist: it decides for itself whether to show (until dismissed or every step is done). -->
  <OnboardingCallout {s} class="full {rise}" style={i(0)} />
  <NowPanel {s} class="full {rise}" style={i(1)} />
  <Composer {s} class="prompt {rise}" style={i(2)} />
  <ActivityPanel {s} class="activity {rise}" style={i(3)} />
  <InsightsPanel {s} class="insights {rise}" style={i(4)} />
</div>

<style>
  .dash {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    min-width: 0;
  }
  .dash > :global(*) {
    min-width: 0;
  }
  @media (min-width: 768px) {
    .dash {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
    }
    .dash > :global(.full),
    .dash > :global(.prompt) {
      grid-column: 1 / -1;
    }
  }
  @media (min-width: 1024px) {
    .dash {
      grid-template-columns: repeat(12, minmax(0, 1fr));
    }
    .dash > :global(.full),
    .dash > :global(.insights) {
      grid-column: 1 / -1;
    }
    .dash > :global(.prompt) {
      grid-column: span 8;
    }
    .dash > :global(.activity) {
      grid-column: span 4;
    }
  }
  @media (min-width: 1280px) {
    .dash {
      gap: 20px;
    }
  }
</style>
