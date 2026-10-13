<script lang="ts">
  import { PROVIDER_NAMES, PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
  import Gauge from '../../ui/Gauge.svelte';
  import Meter from '../../ui/Meter.svelte';
  import StatusDot from '../../ui/StatusDot.svelte';
  import Icon from '../Icon.svelte';
  import { app, providers } from '../../lib/store.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { ago, clockTime, pct, resetTight } from '../../lib/format.ts';
  import { averageGauges, gauges, isOver, type GaugeView } from '../../shell/status.svelte.ts';
  import { firstPaint } from '../../lib/motion.svelte.ts';
  import { composerState } from '../composer/state.svelte.ts';

  const sheen = firstPaint('usage-average');

  // The average is the primary signal. Individual account bars keep the breakdown,
  // budget markers, reset times and prompt estimate available underneath.
  let { s }: { s: AppState } = $props();

  const avg = $derived(averageGauges());
  const rows = $derived(providers().map((p) => ({ p, g: gauges(p)!, usage: s.providerUsage[p], fc: s.forecast?.[p], error: s.providerErrors[p] })));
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


{#snippet providerBar(g: GaugeView, kind: 'window' | 'week', p: Provider)}
  {@const [at, left] = g.resetsAt ? resetTight(g.resetsAt, app.now).split(' · ') : []}
  <div class="provider-bar" class:over={isOver(g)} use:tooltip={[g.summary, outlook(p, kind)].filter(Boolean).join('. ')}>
    <div class="bar-meta tabular">
      <strong>{pct(g.value)}</strong>
      <!-- A narrow row keeps the countdown and drops the clock time (the tooltip has both). -->
      <span class="reset">{#if !g.resetsAt}No reset{:else}↻ {#if left}<span class="at">{at} · </span>{left}{:else}{at}{/if}{/if}</span>
    </div>
    <Meter size="sm" label={PROVIDER_SHORT[p] + ' ' + g.label.toLowerCase()} value={g.value} limit={g.limit}
      valueText={g.summary}
      estimate={kind === 'window' && composerState.estimate?.provider === p ? composerState.estimate : null} />
  </div>
{/snippet}

{#if avg}
  <section class="average-hero" class:sheen aria-label="Average provider usage">
    <div class="average-heading" use:tooltip={'Average of providers with reported usage. Providers without a reading are excluded; each keeps its own quota and budget.'}>
      <h3>Average</h3>
      <span>{avg.of.length ? `${avg.of.length} ${avg.of.length === 1 ? 'account' : 'accounts'}` : 'No readings yet'}</span>
    </div>
    {#each ['window', 'week'] as kind}
      {@const g = kind === 'window' ? avg.window : avg.week}
      <div class="instrument" use:tooltip={g.summary}>
        <span class="instrument-label">{kind === 'window' ? 'Window' : 'Week'}</span>
        <Gauge size="md" label={g.label} value={g.value} limit={g.limit} limitLabel={kind === 'window' ? 'average autopilot budget' : 'average weekly cap today'} />
      </div>
    {/each}
  </section>
{/if}

<div class="provider-list" role="group" aria-label="Usage by provider">
  {#each rows as row (row.p)}
    {@const src = source(row.p)}
    <section class="account" aria-label={PROVIDER_NAMES[row.p] + ' usage'}>
      <div class="account-name">
        <span class="name"><span class="provider-mark" class:codex={row.p === 'codex'} aria-hidden="true">{row.p === 'claude' ? '✳' : '⌘'}</span>{PROVIDER_SHORT[row.p]}</span>
        <span class="src" use:tooltip={row.error || src.tip}><StatusDot tone={row.error ? 'warning' : src.tone} size="sm" /><span>{row.error ? 'check account' : src.text}</span></span>
      </div>
      {@render providerBar(row.g.window, 'window', row.p)}
      {@render providerBar(row.g.week, 'week', row.p)}
    </section>
  {/each}
</div>
{#if rows.some((r) => r.error)}
  <details class="errors"><summary>Account needs attention <Icon name="chevron-down" size={12} /></summary>
    {#each rows.filter((r) => r.error) as row (row.p)}<p role="status">{PROVIDER_SHORT[row.p]}: {row.error}</p>{/each}
    <a class="link" href="#/settings/account">Review account setup</a>
  </details>
{/if}

<style>
  .average-hero, .account { display: grid; grid-template-columns: 82px repeat(2, minmax(0, 1fr)); align-items: center; column-gap: 14px; min-width: 0; }
  .average-hero { position: relative; overflow: hidden; padding: 6px 8px; border: 1px solid var(--line-subtle); border-radius: var(--r-md); background: linear-gradient(125deg, var(--usage-wash), var(--surface-2)); }
  /* A slow light across the average card on the first paint: the readings just arrived. */
  .average-hero.sheen::after { content: ''; position: absolute; inset: 0; background: linear-gradient(100deg, transparent 30%, var(--shimmer) 50%, transparent 70%); transform: translateX(-100%); animation: shimmer 1.6s var(--ease-in-out) 300ms 1 both; pointer-events: none; }
  .average-heading h3 { font-size: calc(14px * var(--fs)); line-height: calc(19px * var(--fs)); font-weight: 650; letter-spacing: -.025em; }
  .average-heading > span { display: block; color: var(--ink-3); font-size: calc(11px * var(--fs)); line-height: calc(15px * var(--fs)); }
  .instrument { display: flex; min-width: 0; flex-direction: column; align-items: center; gap: 1px; }
  .instrument-label { font-size: calc(10px * var(--fs)); line-height: 13px; color: var(--ink-3); text-transform: uppercase; letter-spacing: .07em; font-weight: 550; }
  .instrument :global(.gauge) { max-width: 100%; }
  .provider-list { min-width: 0; container-type: inline-size; }
  @container (max-width: 420px) { .at { display: none; } }
  .account { padding: 6px 9px; border-radius: var(--r-sm); transition: background-color var(--dur-2); }
  .account:hover { background: var(--hover); }
  .account + .account { border-top: 1px solid var(--line-subtle); border-top-left-radius: 0; border-top-right-radius: 0; }
  .account-name { min-width: 0; }
  .provider-mark { color: var(--limit); font-size: 13px; line-height: 15px; }
  .provider-mark.codex { color: var(--series-aqua); }
  .name { display: flex; align-items: center; gap: 5px; font-size: calc(12px * var(--fs)); line-height: calc(16px * var(--fs)); font-weight: 600; }
  .src { display: flex; align-items: center; gap: 4px; color: var(--ink-3); font-size: calc(10.5px * var(--fs)); line-height: calc(14px * var(--fs)); white-space: nowrap; }
  .provider-bar { min-width: 0; }
  .bar-meta { display: flex; align-items: baseline; justify-content: space-between; gap: 4px; margin-bottom: 5px; line-height: calc(14px * var(--fs)); }
  .bar-meta strong { font-size: calc(12px * var(--fs)); font-weight: 650; }
  .reset { font-size: calc(10.5px * var(--fs)); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .over .bar-meta strong { color: var(--warning-ink); }
  .over :global(.meter-fill) { background: var(--warning-ink); }
  .errors { position: relative; font-size: calc(11px * var(--fs)); line-height: 16px; color: var(--warning-ink); }
  .errors summary { display: flex; align-items: center; gap: 6px; }
  .errors[open] { padding: 8px; border-radius: 8px; background: var(--warning-wash); }
  @media (max-width: 390px) { .average-hero, .account { grid-template-columns: 72px repeat(2, minmax(0, 1fr)); column-gap: 8px; } .bar-meta { flex-wrap: wrap; gap: 0 4px; } }
</style>
