<script lang="ts">
  import { PROVIDER_SHORT, type Provider } from '../../../../shared/types.ts';
  import InsightPanel from './InsightPanel.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { pct } from '../../lib/format.ts';
  import { monogram } from '../../lib/monogram.ts';
  import { projectIcon } from '../../lib/projectIcon.ts';
  import { periodText, runsIn, useInsightRuns, type Period } from './runs.svelte.ts';

  // An account's use in the period, split by project (the six that used the most).
  let { provider, period, box = false }: { provider: Provider; period: Period; box?: boolean } = $props();
  const s = $derived(app.state!);
  useInsightRuns();

  const where = $derived.by(() => {
    const by = new Map<number | null, number>();
    for (const r of runsIn(provider, period)) by.set(r.projectId, (by.get(r.projectId) ?? 0) + (r.actualWindow ?? 0));
    const total = [...by.values()].reduce((a, b) => a + b, 0);
    return [...by.entries()]
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([id, v]) => {
        const name = id === null ? 'Prompts without a project' : (s.projects.find((p) => p.id === id)?.name ?? 'Removed project');
        const mk = monogram(name);
        const share = total ? (v / total) * 100 : 0;
        return { id, name, mark: id === null ? null : mk, share: pct(share, 0), w: `${share.toFixed(1)}%`, used: pct(v, 1) };
      });
  });
</script>

<InsightPanel title="Where usage went" sub={box ? `${PROVIDER_SHORT[provider]}, ${periodText(period)}` : `Share of ${PROVIDER_SHORT[provider]}'s use by project, ${periodText(period)}`} subInline={box} {box}>
  {#if where.length}
    <ol class="wl">
      {#each where as w (w.name)}
        <li>
          <div class="wr">{#if w.mark}<span class="mono" style="--c: {w.mark.color}" aria-hidden="true" use:projectIcon={w.id}>{w.mark.letters}</span>{:else}<span class="mono none" aria-hidden="true"></span>{/if}<span class="wn">{w.name}</span><span class="wv tabular" title="{w.used} of a window in all">{w.share}</span></div>
          <div class="wb" aria-hidden="true"><span style="width: {w.w}; --c: {w.mark?.color ?? 'var(--ink-3)'}"></span></div>
        </li>
      {/each}
    </ol>
  {:else}
    <p class="empty">No measured runs in this period.</p>
  {/if}
</InsightPanel>

<style>
  .wl {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin: 14px 0 0;
    padding: 0;
    list-style: none;
  }
  .wr {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: calc(13px * var(--fs));
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 8px;
    font-weight: 700;
  }
  .mono.none {
    background: var(--surface-3);
  }
  .wn {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wv {
    font-family: var(--font-mono);
    color: var(--ink-2);
  }
  .wb {
    height: 6px;
    margin-top: 6px;
    border-radius: 3px;
    background: var(--surface-3);
  }
  .wb span {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--c);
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
