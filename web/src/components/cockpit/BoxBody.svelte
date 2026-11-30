<script lang="ts">
  import type { AppState, Provider } from '../../../../shared/types.ts';
  import type { BoxOpts, CockpitBox } from '../../../../shared/cockpit.ts';
  import Instruments from './Instruments.svelte';
  import AutopilotConsole from './AutopilotConsole.svelte';
  import ProjectsPanel from './ProjectsPanel.svelte';
  import TodayPanel from './TodayPanel.svelte';
  import AccountBox from './AccountBox.svelte';
  import BoardBox from './BoardBox.svelte';
  import WindowsBox from './WindowsBox.svelte';
  import KeyNumbers from '../insights/KeyNumbers.svelte';
  import UsageChart from '../insights/UsageChart.svelte';
  import EstimateChart from '../insights/EstimateChart.svelte';
  import CardsPerDay from '../insights/CardsPerDay.svelte';
  import WhereUsage from '../insights/WhereUsage.svelte';
  import ModelsUsed from '../insights/ModelsUsed.svelte';
  import Heading from '../insights/Heading.svelte';
  import { providers } from '../../lib/store.svelte.ts';

  // What a Cockpit box shows, by its kind and options. `onopts` saves an option changed from inside the box (the chart's
  // measure); the rest are chosen while arranging the Cockpit.
  let { box, s, onopts }: { box: CockpitBox; s: AppState; onopts: (o: BoxOpts) => void } = $props();
  const provider = $derived<Provider>(box.opts?.provider ?? providers()[0] ?? 'claude');
  const period = $derived(box.opts?.period ?? 'week');
</script>

{#if box.kind === 'usage'}
  <Instruments {s} />
{:else if box.kind === 'account'}
  <AccountBox {s} {provider} />
{:else if box.kind === 'autopilot'}
  <AutopilotConsole {s} />
{:else if box.kind === 'projects'}
  <ProjectsPanel {s} />
{:else if box.kind === 'today'}
  <TodayPanel {s} />
{:else if box.kind === 'board'}
  <BoardBox {s} projectId={box.opts?.projectId} />
{:else if box.kind === 'windows'}
  <WindowsBox {s} {provider} />
{:else if box.kind === 'numbers'}
  <KeyNumbers box />
{:else if box.kind === 'usage-chart'}
  <UsageChart box {provider} {period} measure={box.opts?.measure ?? 'window'} onmeasure={(measure) => onopts({ ...box.opts, measure })} />
{:else if box.kind === 'estimates'}
  <EstimateChart box />
{:else if box.kind === 'cards'}
  <CardsPerDay box />
{:else if box.kind === 'where'}
  <WhereUsage box {provider} {period} />
{:else if box.kind === 'models'}
  <ModelsUsed box {provider} {period} />
{:else if box.kind === 'heading'}
  <Heading box {provider} />
{/if}
