<script lang="ts">
  import type { Settings, UsageState } from '../../../shared/types.ts';
  import { weekCapToday } from '../../../shared/limits.ts';
  import Ring from './Ring.svelte';
  import Icon from './Icon.svelte';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { countdown, ago } from '../lib/format.ts';

  let { usage, settings }: { usage: UsageState; settings: Settings } = $props();
  const color = 'var(--series-1)';
  const resets = (t: number | null, none: string) => (t ? `resets in ${countdown(t, app.now)}` : none);
  const usd = (n: number, of: number) => `$${n.toFixed(2)} of $${of}`;
  const windowSub = $derived(
    usage.spentUsd ? `${usd(usage.spentUsd.window, settings.apiWindowUsd)} · ${resets(usage.window.resetsAt, 'no active window')}` : resets(usage.window.resetsAt, 'no active window'),
  );
  const weekSub = $derived(usage.spentUsd ? `${usd(usage.spentUsd.week, settings.apiWeekUsd)} · ${resets(usage.week.resetsAt, 'none yet')}` : resets(usage.week.resetsAt, ''));

  let refreshing = $state(false);
  async function refresh() {
    refreshing = true;
    const r = await api.post<{ ok: boolean; error: string | null }>('/usage/refresh', {}).catch((e) => ({ ok: false, error: e.message }));
    refreshing = false;
    if (!r.ok) toast('error', 'Usage check failed', r.error ?? '');
  }
</script>

<section class="card flex h-full flex-col p-5">
  <header class="flex items-center justify-between gap-2">
    <h2 class="card-title">
      <span class="badge-icon" style="--tint: {color}"><Icon name="bolt" size={16} /></span>
      Claude usage
    </h2>
    <div class="flex items-center gap-1 rounded-full border border-line bg-surface-2/60 py-0.5 pr-0.5 pl-2.5">
      {#if usage.source === 'api'}
        <a href="#/settings" class="py-0.5 pr-2 text-xs text-ink-3" title="Billed to an Anthropic API key; % of the spending budgets set in Settings">API key · budgets</a>
      {:else if usage.source === 'server'}
        <span class="relative mr-0.5 flex h-1.5 w-1.5"><span class="absolute inset-0 animate-ping rounded-full bg-good opacity-60"></span><span class="relative h-1.5 w-1.5 rounded-full bg-good"></span></span>
        <span class="text-xs text-ink-3" title="Percentages reported by Claude, updated every few minutes and after every run">live · {ago(usage.updatedAt, app.now)}</span>
      {:else if usage.source === 'local'}
        <a href="#/settings" class="text-xs text-ink-3 underline decoration-dotted underline-offset-2" title="Claude hasn't reported its limits yet, so Clauto counts usage itself">
          estimated{usage.calibrated ? '' : ' · calibrate'}
        </a>
      {:else}
        <span class="text-xs text-ink-3">no runs yet</span>
      {/if}
      {#if usage.source !== 'api'}
      <button type="button" class="flex h-6 w-6 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-50" onclick={refresh} disabled={refreshing} aria-label="Update usage" title="Update usage from Claude">
        <span class="block" class:animate-spin={refreshing}><Icon name="refresh" size={15} /></span>
      </button>
      {/if}
    </div>
  </header>

  <div class="my-auto flex justify-around gap-2 pt-5 pb-1">
    <Ring value={usage.window.usedPct} marker={settings.windowBudgetPct} markerLabel="Autopilot budget per 5h window" {color} label="5-hour window" sub={windowSub} />
    <Ring value={usage.week.usedPct} marker={weekCapToday(settings, new Date(app.now))} markerLabel={settings.weeklyRamp ? "Today's share of the weekly cap" : 'Weekly cap'} {color} label="This week" sub={weekSub} />
  </div>

  {#if usage.rateLimitedUntil}
    <p class="mt-4 flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px]">
      <span class="text-critical"><Icon name="block" size={16} /></span>
      Limit reached · resets in <span class="tabular font-medium">{countdown(usage.rateLimitedUntil, app.now)}</span>
    </p>
  {:else if usage.weeklyCapHit}
    <p class="mt-4 flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px]">
      <span class="text-serious"><Icon name="alert" size={16} /></span>
      {#if settings.resumeOnWeeklyReset && usage.week.resetsAt}
        Weekly cap reached · autopilot resumes in <span class="tabular font-medium">{countdown(usage.week.resetsAt, app.now)}</span>
      {:else}
        Weekly cap reached. Autopilot is stopped until you <a href="#/settings" class="underline">change the limits</a>.
      {/if}
    </p>
  {/if}
</section>
