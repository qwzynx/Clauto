<script lang="ts">
  import { app } from '../lib/store.svelte.ts';
  import PageHeader from '../ui/PageHeader.svelte';
  import Panel from '../ui/Panel.svelte';
  import InsightsPanel from '../components/InsightsPanel.svelte';

  // Graphs and statistics, on a page of their own so Home stays about what is running now.
  const s = $derived(app.state!);
</script>

<PageHeader title="Insights" subtitle="How your usage, estimates and cards add up." />
<Panel label="Insights" class="insights-page">
  <InsightsPanel {s} />
</Panel>

<style>
  :global(.insights-page) {
    min-height: calc(420px * min(var(--fs, 1), 1.25));
    display: flex;
    flex-direction: column;
  }
</style>
