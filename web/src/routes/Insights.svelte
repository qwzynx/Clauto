<script lang="ts">
  import { PROVIDER_SHORT, type Provider } from '../../../shared/types.ts';
  import Segmented from '../components/Segmented.svelte';
  import Select from '../ui/Select.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import KeyNumbers from '../components/insights/KeyNumbers.svelte';
  import UsageChart from '../components/insights/UsageChart.svelte';
  import EstimateChart from '../components/insights/EstimateChart.svelte';
  import CardsPerDay from '../components/insights/CardsPerDay.svelte';
  import WhereUsage from '../components/insights/WhereUsage.svelte';
  import ModelsUsed from '../components/insights/ModelsUsed.svelte';
  import Heading from '../components/insights/Heading.svelte';
  import { insightRuns, loadInsightRuns } from '../components/insights/runs.svelte.ts';
  import { providers } from '../lib/store.svelte.ts';
  import { PREF, persistedFrom } from '../lib/prefs.svelte.ts';

  // Insights: the numbers that matter at a glance, usage over time, how good the estimates are, what got done, where
  // the usage went, and where the window and the week are heading. Each panel can also be a box on the Cockpit.
  const period = persistedFrom<'day' | 'week'>(PREF.insightsPeriod, 'clauto.insights.period', 'week');
  const measure = persistedFrom<'window' | 'week'>(PREF.insightsMeasure, 'clauto.insights.measure', 'window');
  const picked = persistedFrom<Provider>(PREF.insightsProvider, 'clauto.insights.provider', 'claude');
  const provider = $derived<Provider>(providers().includes(picked.value) ? picked.value : (providers()[0] ?? 'claude'));
  // Opening the page reads the runs again, whatever was read for the Cockpit's boxes.
  void loadInsightRuns(true);
</script>

<header class="ihead">
  <div>
    <h1 id="page-title" tabindex="-1">Insights</h1>
    <p>How your usage, estimates and cards add up.</p>
  </div>
  <div class="ictl">
    <Segmented label="Period" options={[['day', '24 hours'], ['week', '7 days']] as const} value={period.value} onchange={(v) => (period.value = v)} />
    {#if providers().length > 1}
      <Select label="Account" size="md" inline value={provider} options={providers().map((p) => ({ value: p, label: PROVIDER_SHORT[p] }))} onchange={(v) => (picked.value = v as Provider)} />
    {/if}
  </div>
</header>

{#if insightRuns.error}
  <ErrorState compact title="Couldn't load the run breakdowns" description={insightRuns.error} onretry={() => loadInsightRuns(true)} retrying={insightRuns.busy} />
{/if}

<KeyNumbers />

<div class="big">
  <UsageChart {provider} period={period.value} measure={measure.value} onmeasure={(v) => (measure.value = v)} />
</div>

<div class="two">
  <EstimateChart />
  <CardsPerDay />
</div>

<div class="three">
  <WhereUsage {provider} period={period.value} />
  <ModelsUsed {provider} period={period.value} />
  <Heading {provider} />
</div>

<style>
  .ihead {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 14px 24px;
    margin-bottom: 20px;
  }
  h1 {
    font-size: calc(26px * var(--fs));
    line-height: calc(32px * var(--fs));
    font-weight: 650;
    letter-spacing: -0.025em;
    outline: none;
  }
  .ihead p {
    margin-top: 4px;
    font-size: calc(14px * var(--fs));
    color: var(--ink-2);
  }
  .ictl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .big {
    margin-bottom: 20px;
  }
  .two,
  .three {
    display: grid;
    gap: 20px;
    margin-bottom: 20px;
  }
  .two {
    grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr));
  }
  .three {
    grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
  }
  @media (max-width: 767.98px) {
    h1 {
      font-size: calc(22px * var(--fs));
    }
  }
</style>
