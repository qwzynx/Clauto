<script lang="ts">
  import { PROVIDER_SHORT, type Provider } from '../../../../shared/types.ts';
  import InsightPanel from './InsightPanel.svelte';
  import { pct } from '../../lib/format.ts';
  import { periodText, runsIn, useInsightRuns, type Period } from './runs.svelte.ts';

  // An account's runs in the period by model family, and what a run on each cost on average.
  let { provider, period, box = false }: { provider: Provider; period: Period; box?: boolean } = $props();
  useInsightRuns();

  const FAMILY_COLOR: Record<string, string> = { Opus: '#a78bfa', Sonnet: 'var(--usage)', Haiku: '#2dd4bf', Codex: '#10a37f', Flash: '#38bdf8', Argon: '#8b5cf6', 'GPT-OSS': '#f59e0b' };
  const models = $derived.by(() => {
    const fam = (m: string) => (/opus/i.test(m) ? 'Opus' : /sonnet/i.test(m) ? 'Sonnet' : /haiku/i.test(m) ? 'Haiku' : /flash/i.test(m) ? 'Flash' : /argon/i.test(m) ? 'Argon' : /gpt-oss/i.test(m) ? 'GPT-OSS' : provider === 'codex' ? 'Codex' : provider === 'antigravity' ? 'Antigravity' : m || 'Default');
    const by = new Map<string, { n: number; used: number; counted: number }>();
    for (const r of runsIn(provider, period)) {
      const k = fam(r.model);
      const e = by.get(k) ?? { n: 0, used: 0, counted: 0 };
      e.n++;
      if (r.actualWindow !== null) {
        e.used += r.actualWindow;
        e.counted++;
      }
      by.set(k, e);
    }
    return [...by.entries()].sort((a, b) => b[1].n - a[1].n).map(([name, e]) => ({ name, n: e.n, color: FAMILY_COLOR[name] ?? 'var(--ink-3)', flex: e.n, each: e.counted ? pct(e.used / e.counted, 1) : '–' }));
  });
</script>

<InsightPanel title="Models used" sub={box ? `${PROVIDER_SHORT[provider]}, ${periodText(period)}` : 'Runs in this period, and what each model cost on average'} subInline={box} {box}>
  {#if models.length}
    <div class="mbar" aria-hidden="true">{#each models as m (m.name)}<span style="flex: {m.flex}; background: {m.color}"></span>{/each}</div>
    <dl class="ml">
      {#each models as m (m.name)}
        <div><dt><span class="sw" style="background: {m.color}"></span>{m.name}</dt><dd class="mc">{m.n} {m.n === 1 ? 'run' : 'runs'}</dd><dd class="me tabular">{m.each} each</dd></div>
      {/each}
    </dl>
  {:else}
    <p class="empty">No runs in this period.</p>
  {/if}
</InsightPanel>

<style>
  .mbar {
    flex: none;
    display: flex;
    gap: 2px;
    height: 12px;
    margin-top: 16px;
    border-radius: 6px;
    overflow: hidden;
  }
  .ml {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 16px 0 0;
    font-size: calc(13px * var(--fs));
  }
  .ml > div {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 12px;
  }
  .ml dt {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .ml dd {
    margin: 0;
  }
  .mc {
    color: var(--ink-3);
  }
  .me {
    font-family: var(--font-mono);
    color: var(--ink-2);
  }
  .sw {
    flex: none;
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 3px;
  }
  .empty {
    display: grid;
    place-items: center;
    flex: 1 1 auto;
    min-height: 60px;
    font-size: calc(13px * var(--fs));
    color: var(--ink-3);
  }
</style>
