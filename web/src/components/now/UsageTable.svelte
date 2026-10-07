<script lang="ts">
  import { PROVIDERS, PROVIDER_NAMES, PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
  import Gauge from '../../ui/Gauge.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import Icon from '../Icon.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { ago, clockTime, countdownShort, pct } from '../../lib/format.ts';
  import { averageGauges, gauges, isOver, type GaugeView } from '../../shell/status.svelte.ts';
  import { composerState } from '../composer/state.svelte.ts';

  // Every account at once, in little room: a row per account and their average on top, the usage window and the
  // week side by side, each a small gauge with what it is measured against and when it resets.
  let { s }: { s: AppState } = $props();

  const avg = $derived(averageGauges());
  const rows = $derived(PROVIDERS.map((p) => ({ p, g: gauges(p)!, usage: s.providerUsage[p], fc: s.forecast?.[p], error: s.providerErrors[p] })));
  const weekday = (t: number) => `${new Date(t).toLocaleDateString([], { weekday: 'short' })} ${clockTime(t)}`;

  /** What the source of a reading is, in a word or two, and how much to trust it. */
  function source(p: Provider): { text: string; tone: 'good' | 'idle' | 'warning' | 'off'; tip: string } {
    const u = s.providerUsage[p];
    if (s.providerErrors[p] && (u.source === 'none' || u.source === 'api')) return { text: 'not set up', tone: 'off', tip: s.providerErrors[p]! };
    if (u.source === 'api') return { text: 'API', tone: 'idle', tip: `Billed to ${p === 'claude' ? 'an Anthropic' : 'an OpenAI'} API key; % of the spending budgets set in Settings` };
    if (u.source === 'server') return { text: ago(u.updatedAt, app.now), tone: 'good', tip: `Reported by ${PROVIDER_NAMES[p]}, including use outside Clauto` };
    if (u.source === 'local') return { text: 'estimated', tone: 'warning', tip: `${PROVIDER_NAMES[p]} hasn't reported its limits yet, so Clauto counts usage itself` };
    return { text: 'no data', tone: 'off', tip: 'Usage not reported yet. Refresh to check this account.' };
  }

  /** Where the account is heading, for the tooltips (see usage/forecast.ts). */
  function outlook(p: Provider, kind: 'window' | 'week'): string {
    const fc = s.forecast?.[p];
    const u = s.providerUsage[p];
    if (kind === 'window') return fc?.window.budgetAt ? `At this pace the budget runs out at ${clockTime(fc.window.budgetAt)}` : '';
    if (!fc || fc.week.projectedPct === null || !u.week.resetsAt) return '';
    return fc.week.capAt ? `At this pace the weekly cap is reached ${weekday(fc.week.capAt)}` : `On pace for ~${Math.round(fc.week.projectedPct)}% by ${weekday(u.week.resetsAt)}`;
  }
</script>

{#snippet cell(g: GaugeView, kind: 'window' | 'week', p: Provider | null)}
  {@const over = isOver(g)}
  {@const line = p ? outlook(p, kind) : ''}
  <div class="cell" use:tooltip={[g.summary, line].filter(Boolean).join('. ')}>
    <Gauge
      size="sm"
      label={p ? `${PROVIDER_SHORT[p]} ${g.label.toLowerCase()}` : g.label}
      value={g.value}
      limit={g.limit}
      limitLabel={kind === 'window' ? 'autopilot budget' : 'weekly cap today'}
      estimate={p && kind === 'window' && composerState.estimate?.provider === p ? composerState.estimate : null}
    />
    <div class="ct">
      <span class="cs tabular" class:over>{over ? 'over' : 'of'} {pct(g.limit, 0)}</span>
      {#if p}
        <span class="cs tabular" class:warn={kind === 'week' && s.forecast?.[p]?.week.state === 'ahead'}>
          {g.resetsAt ? countdownShort(g.resetsAt, app.now) : '–'}
        </span>
      {:else}
        <span class="cs">{kind === 'window' ? 'budget' : 'cap'}</span>
      {/if}
    </div>
  </div>
{/snippet}

<div class="utw">
  <div class="ut" role="group" aria-label="Usage of every account">
    <div class="hd" aria-hidden="true">
      <span></span>
      <span class="t-label" use:tooltip={"Claude's 5-hour window, Codex's usage window"}>Window</span>
      <span class="t-label">Week</span>
    </div>

    {#if avg}
      <div class="row avg" role="group" aria-label="Average of {avg.of.map((p) => PROVIDER_SHORT[p]).join(' and ') || 'every account'}">
        <div class="who">
          <span class="name">Average</span>
          <span class="src" use:tooltip={'The accounts’ percentages averaged. Each keeps its own quota and limits.'}>
            {avg.of.length ? `of ${avg.of.length === PROVIDERS.length ? 'all' : avg.of.map((p) => PROVIDER_SHORT[p]).join(', ')}` : 'no data'}
          </span>
        </div>
        {@render cell(avg.window, 'window', null)}
        {@render cell(avg.week, 'week', null)}
      </div>
    {/if}

    {#each rows as r (r.p)}
      {@const src = source(r.p)}
      {@const step = r.fc?.pace.step ?? 0}
      <div class="row" role="group" aria-label="{PROVIDER_NAMES[r.p]} usage">
        <div class="who">
          <span class="name">
            {PROVIDER_SHORT[r.p]}
            {#if step}
              <span class="pace" class:down={step < 0} use:tooltip={r.fc?.pace.why ?? ''} aria-label="Pacing leans each card {step > 0 ? 'up' : 'down'} one step">
                <Icon name={step > 0 ? 'chevron-up' : 'chevron-down'} size={12} />
              </span>
            {/if}
          </span>
          <span class="src" use:tooltip={src.tip}>
            <StatusDot tone={src.tone} size="sm" ping={src.tone === 'good' ? r.usage.updatedAt : undefined} />
            <span class="tabular">{src.text}</span>
          </span>
        </div>
        {@render cell(r.g.window, 'window', r.p)}
        {@render cell(r.g.week, 'week', r.p)}
      </div>
    {/each}
  </div>
</div>

{#each rows.filter((r) => r.error) as r (r.p)}
  <p class="err" role="status">{PROVIDER_SHORT[r.p]}: {r.error}</p>
{/each}

<style>
  .utw {
    min-width: 0;
    container-type: inline-size;
  }
  .ut {
    display: grid;
    grid-template-columns: minmax(60px, max-content) minmax(0, 1fr) minmax(0, 1fr);
    column-gap: 10px;
    row-gap: 4px;
    min-width: 0;
  }
  .hd,
  .row {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
    min-width: 0;
  }
  .hd .t-label {
    color: var(--ink-3);
  }
  .row {
    padding: 6px 0;
  }
  .row + .row {
    border-top: 1px solid var(--line-subtle);
  }
  /* The average leads: set apart like a well, so it reads as the summary of the rows under it. */
  .row.avg {
    margin: 2px -8px 2px;
    padding: 8px;
    border-radius: var(--r-md);
    background: var(--surface-2);
    box-shadow: var(--e-well);
  }
  .row.avg + .row {
    border-top: 0;
  }
  .who {
    display: grid;
    gap: 1px;
    min-width: 0;
  }
  .name {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
  }
  .src {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    color: var(--ink-3);
    white-space: nowrap;
  }
  .cell {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .ct {
    display: grid;
    min-width: 0;
  }
  .cs {
    font-size: calc(11.5px * var(--fs, 1));
    line-height: calc(15px * var(--fs, 1));
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cs.over {
    color: var(--critical-ink);
  }
  .cs.warn {
    color: var(--warning-ink);
  }
  .pace {
    display: inline-flex;
    padding: 1px 3px;
    border-radius: var(--r-full);
    border: 1px solid var(--line);
    color: var(--ink-2);
  }
  .pace.down {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  /* Too narrow for a caption beside each gauge: it goes under it. */
  @container (max-width: 330px) {
    .cell {
      flex-direction: column;
      gap: 2px;
    }
    .ct {
      justify-items: center;
    }
    .hd .t-label {
      text-align: center;
    }
  }
  .err {
    margin: 2px 0 0;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
</style>
