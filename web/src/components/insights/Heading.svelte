<script lang="ts">
  import { PROVIDER_SHORT, type Provider } from '../../../../shared/types.ts';
  import { limitsFor, weekCapToday } from '../../../../shared/limits.ts';
  import Gauge from '../../ui/Gauge.svelte';
  import InsightPanel from './InsightPanel.svelte';
  import { app, simple } from '../../lib/store.svelte.ts';
  import { clockTime, weekdayShort } from '../../lib/format.ts';

  // Where an account's window and week are heading: now, plus the rest of the current pace until the reset (hatched).
  let { provider, box = false }: { provider: Provider; box?: boolean } = $props();
  const s = $derived(app.state!);

  const fc = $derived(s.forecast?.[provider]);
  const lim = $derived(limitsFor(s.settings, provider));
  const usage = $derived(s.providerUsage[provider]);
  const heading = $derived.by(() => {
    const w = usage.window.usedPct, wk = usage.week.usedPct;
    const hoursLeft = usage.window.resetsAt ? Math.max(0, (usage.window.resetsAt - app.minute) / 36e5) : 0;
    const winTo = w !== null && fc?.window.ratePerHour ? Math.min(100, w + fc.window.ratePerHour * hoursLeft) : w;
    const weekTo = fc?.week.projectedPct ?? wk;
    const weekCap = weekCapToday(lim, new Date(app.minute), usage.week.resetsAt);
    const day = (t: number) => `${weekdayShort(t)} ${clockTime(t)}`;
    return [
      {
        label: provider === 'codex' ? 'Usage window' : '5-hour window', value: w, limit: lim.windowBudgetPct,
        ghost: w !== null && winTo !== null && winTo > w ? { lo: 0, hi: winTo - w } : null,
        note: fc?.window.budgetAt ? `${simple() ? 'limit' : 'budget out'} at ${clockTime(fc.window.budgetAt)}` : winTo !== null && w !== null && winTo > w ? `~${Math.round(winTo)}% by the reset` : 'on track',
        warn: !!fc?.window.budgetAt,
      },
      {
        label: 'Week', value: wk, limit: weekCap,
        ghost: wk !== null && weekTo !== null && weekTo > wk ? { lo: 0, hi: Math.min(100, weekTo) - wk } : null,
        note: fc?.week.capAt ? `${simple() ? 'limit' : 'cap'} reached ${day(fc.week.capAt)}` : weekTo !== null && usage.week.resetsAt ? `~${Math.round(weekTo)}% by ${day(usage.week.resetsAt)}` : 'on track',
        warn: !!fc?.week.capAt,
      },
    ];
  });
</script>

<InsightPanel title="Where it's heading" sub={box ? PROVIDER_SHORT[provider] : 'The hatched part is the rest of the current pace until the reset'} subInline={box} {box}>
  <div class="hg" class:fill={box}>
    {#each heading as h (h.label)}
      <div class="hi">
        <Gauge size="lg" label={h.label} value={h.value} limit={h.limit} estimate={h.ghost} sub="now" />
        <span class="hl">{h.label}</span>
        <span class="hn" class:warn={h.warn}>{h.note}</span>
      </div>
    {/each}
  </div>
  {#if fc?.pace.step && !simple()}<p class="pace" class:down={fc.pace.step < 0}>{fc.pace.step < 0 ? 'Autopilot is leaning one step lighter on effort' : 'Autopilot is leaning one step harder on effort'}: {fc.pace.why}</p>{/if}
</InsightPanel>

<style>
  .hg {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-around;
    gap: 12px;
    margin-top: 14px;
  }
  .hg.fill {
    flex: 1 1 auto;
    align-items: center;
    align-content: center;
  }
  .hi {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    min-width: 0;
  }
  .hl {
    margin-top: 6px;
    font-size: calc(13px * var(--fs));
    font-weight: 600;
  }
  .hn {
    font-size: calc(12px * var(--fs));
    color: var(--ink-3);
  }
  .hn.warn {
    color: var(--warning-ink);
  }
  .pace {
    margin-top: 14px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--usage-wash);
    font-size: calc(12.5px * var(--fs));
    color: var(--usage-ink);
    overflow-wrap: anywhere;
  }
  .pace.down {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
</style>
