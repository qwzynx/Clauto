<script lang="ts">
  import type { Settings, UsageState } from '../../../shared/types.ts';
  import Ring from './Ring.svelte';
  import Icon from './Icon.svelte';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { countdown, ago } from '../lib/format.ts';

  let { usage, settings }: { usage: UsageState; settings: Settings } = $props();
  const color = 'var(--series-1)';
  const windowSub = $derived(usage.window.resetsAt ? `resets in ${countdown(usage.window.resetsAt, app.now)}` : 'no active window');
  const weekSub = $derived(usage.week.resetsAt ? `resets in ${countdown(usage.week.resetsAt, app.now)}` : '');

  let refreshing = $state(false);
  async function refresh() {
    refreshing = true;
    const r = await api.post<{ ok: boolean; error: string | null }>('/usage/refresh', {}).catch((e) => ({ ok: false, error: e.message }));
    refreshing = false;
    if (!r.ok) toast('error', 'Usage check failed', r.error ?? '');
  }
</script>

<section class="card flex flex-col p-5">
  <header class="flex items-center justify-between gap-2">
    <h2 class="flex items-center gap-2 text-[15px] font-semibold">
      <span class="h-2.5 w-2.5 rounded-full" style="background: {color}"></span>
      Claude
    </h2>
    <div class="flex items-center gap-2">
      {#if usage.source === 'server'}
        <span class="text-xs text-ink-3" title="Percentages reported by Claude, updated after every run">live · {ago(usage.updatedAt, app.now)}</span>
      {:else if usage.source === 'local'}
        <a href="#/settings" class="text-xs text-ink-3 underline decoration-dotted underline-offset-2" title="Claude hasn't reported its limits yet, so Clauto counts usage itself">
          estimated{usage.calibrated ? '' : ' · calibrate'}
        </a>
      {:else}
        <span class="text-xs text-ink-3">no runs yet</span>
      {/if}
      <button type="button" class="text-ink-3 hover:text-ink disabled:opacity-50" onclick={refresh} disabled={refreshing} aria-label="Update usage" title="Update usage (sends the cheapest possible prompt)">
        <span class="block" class:animate-spin={refreshing}><Icon name="refresh" size={15} /></span>
      </button>
    </div>
  </header>

  <div class="mt-4 flex justify-around gap-2">
    <Ring value={usage.window.usedPct} marker={settings.windowBudgetPct} markerLabel="Autopilot budget per 5h window" {color} label="5-hour window" sub={windowSub} />
    <Ring value={usage.week.usedPct} marker={settings.weeklyCapPct} markerLabel="Weekly cap" {color} label="This week" sub={weekSub} />
  </div>

  {#if usage.rateLimitedUntil}
    <p class="mt-4 flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-[13px]">
      <span class="text-critical"><Icon name="block" size={16} /></span>
      Limit reached · resets in <span class="tabular font-medium">{countdown(usage.rateLimitedUntil, app.now)}</span>
    </p>
  {:else if usage.weeklyCapHit}
    <p class="mt-4 flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-[13px]">
      <span class="text-serious"><Icon name="alert" size={16} /></span>
      {#if settings.resumeOnWeeklyReset && usage.week.resetsAt}
        Weekly cap reached · autopilot resumes in <span class="tabular font-medium">{countdown(usage.week.resetsAt, app.now)}</span>
      {:else}
        Weekly cap reached. Autopilot is stopped until you <a href="#/settings" class="underline">change the limits</a>.
      {/if}
    </p>
  {/if}
</section>
