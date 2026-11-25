<script lang="ts">
  // Settings → Notifications → Usage alerts: which resets to tell, how long before one to remind, and the usage levels.
  // The server checks them every half minute for every provider you added (server/src/usageAlerts.ts).
  import { slide } from 'svelte/transition';
  import type { Settings } from '../../../../shared/types.ts';
  import { dur } from '../../lib/motion.svelte.ts';
  import Toggle from '../Toggle.svelte';

  let { on = $bindable(false), alerts = $bindable() }: { on: boolean; alerts: Settings['usageAlerts'] } = $props();

  type NumKey = 'windowSoonMin' | 'weekSoonHours' | 'windowMinPct' | 'windowMaxPct' | 'weekMinPct' | 'weekMaxPct';
  const RANGE: Record<NumKey, [number, number]> = { windowSoonMin: [0, 240], weekSoonHours: [0, 72], windowMinPct: [0, 100], windowMaxPct: [0, 100], weekMinPct: [0, 100], weekMaxPct: [0, 100] };

  // A half-typed number leaves the saved one in place; leaving the field shows what will be saved.
  function setNum(k: NumKey, e: Event) {
    const v = Number((e.currentTarget as HTMLInputElement).value);
    const [lo, hi] = RANGE[k];
    if ((e.currentTarget as HTMLInputElement).value.trim() !== '' && Number.isFinite(v)) alerts[k] = Math.min(hi, Math.max(lo, Math.round(v)));
  }
  const showNum = (k: NumKey) => (e: Event) => ((e.currentTarget as HTMLInputElement).value = String(alerts[k]));

  // Levels are typed as "80, 95".
  const levelText = (l: number[]) => l.join(', ');
  function setLevels(k: 'windowAt' | 'weekAt', e: Event) {
    const parts = (e.currentTarget as HTMLInputElement).value.split(/[\s,;%]+/).filter(Boolean).map(Number);
    if (parts.some((p) => !Number.isFinite(p))) return;
    alerts[k] = [...new Set(parts.map((p) => Math.min(100, Math.max(1, Math.round(p)))))].sort((a, b) => a - b).slice(0, 5);
  }
  const showLevels = (k: 'windowAt' | 'weekAt') => (e: Event) => ((e.currentTarget as HTMLInputElement).value = levelText(alerts[k]));

  // The ranges in words, under the fields: what is sent and what stays quiet.
  const rangeText = (min: number, max: number) =>
    min <= 0 && max >= 100 ? 'every alert' : min > max ? '' : max >= 100 ? `from ${min}% used` : min <= 0 ? `up to ${max}% used` : `between ${min}% and ${max}% used`;
  const windowBad = $derived(alerts.windowMinPct > alerts.windowMaxPct);
  const weekBad = $derived(alerts.weekMinPct > alerts.weekMaxPct);
</script>

<div class="ua">
  <Toggle bind:checked={on} label="Usage alerts" hint="When a limit resets, shortly before it does, when usage passes a level, and how your window schedule goes. For every provider you added." />
  {#if on}
    <div class="panel" transition:slide={{ duration: dur(160) }}>
      <div class="group">
        <p class="g-title">Resets</p>
        <div class="toggles">
          <Toggle bind:checked={alerts.windowReset} label="5-hour window reset" hint="Says when the limit lifts with it, and what the window ended at." />
          <Toggle bind:checked={alerts.weekReset} label="Week reset" />
        </div>
      </div>

      <div class="group">
        <p class="g-title">Window schedule</p>
        <div class="toggles">
          <Toggle bind:checked={alerts.windowStarted} label="When Clauto starts a scheduled window" hint="With the goal it is for and when it resets." />
          <Toggle bind:checked={alerts.scheduleSlipped} label="When the schedule slips" hint="A window started at a time that pushes a goal back: what started it and where the schedule carries on." />
        </div>
      </div>

      <div class="group">
        <p class="g-title">Before a reset</p>
        <p class="note">A reminder to use what is left. 0 turns it off.</p>
        <div class="grid">
          <label class="lbl" for="ua-win-soon">5-hour window</label>
          <div class="ctl">
            <div class="input-group n"><input id="ua-win-soon" class="input tabular" type="number" inputmode="numeric" min="0" max="240" value={alerts.windowSoonMin} oninput={(e) => setNum('windowSoonMin', e)} onblur={showNum('windowSoonMin')} /><span class="input-adorn" aria-hidden="true">min</span></div>
            <span class="joint">before it resets</span>
          </div>
          <label class="lbl" for="ua-week-soon">Week</label>
          <div class="ctl">
            <div class="input-group n"><input id="ua-week-soon" class="input tabular" type="number" inputmode="numeric" min="0" max="72" value={alerts.weekSoonHours} oninput={(e) => setNum('weekSoonHours', e)} onblur={showNum('weekSoonHours')} /><span class="input-adorn" aria-hidden="true">h</span></div>
            <span class="joint">before it resets</span>
          </div>
        </div>
        {#if alerts.windowSoonMin > 0}
          <p class="sample">For example: <q>Claude's 5-hour window resets in {alerts.windowSoonMin} min · 30% used, 70% left to use before 14:00.</q></p>
        {/if}
      </div>

      <div class="group">
        <p class="g-title">Usage levels</p>
        <p class="note">Told once each per window, as usage passes them. Up to 5, like <span class="tabular">75, 90</span>. Empty turns it off.</p>
        <div class="grid">
          <label class="lbl" for="ua-win-at">5-hour window</label>
          <div class="ctl">
            <div class="input-group w"><input id="ua-win-at" class="input tabular" inputmode="numeric" placeholder="Off" value={levelText(alerts.windowAt)} oninput={(e) => setLevels('windowAt', e)} onblur={showLevels('windowAt')} /><span class="input-adorn" aria-hidden="true">%</span></div>
          </div>
          <label class="lbl" for="ua-week-at">Week</label>
          <div class="ctl">
            <div class="input-group w"><input id="ua-week-at" class="input tabular" inputmode="numeric" placeholder="Off" value={levelText(alerts.weekAt)} oninput={(e) => setLevels('weekAt', e)} onblur={showLevels('weekAt')} /><span class="input-adorn" aria-hidden="true">%</span></div>
          </div>
        </div>
      </div>

      <div class="group">
        <p class="g-title">Only between</p>
        <p class="note">
          A window's alerts go out only while its usage is in this range: a reset by what it ended at, a reminder or a level by what is used then. Set a minimum to skip windows you barely used. A lifted limit is told above the maximum too.
        </p>
        <div class="grid">
          {#each [['window', '5-hour window', 'windowMinPct', 'windowMaxPct', windowBad], ['week', 'Week', 'weekMinPct', 'weekMaxPct', weekBad]] as const as [id, label, lo, hi, bad] (id)}
            <label class="lbl" for="ua-{id}-min">{label}</label>
            <div class="ctl">
              <div class="input-group n"><input id="ua-{id}-min" aria-label="{label}: minimum usage" aria-invalid={bad || undefined} class="input tabular" type="number" inputmode="numeric" min="0" max="100" value={alerts[lo]} oninput={(e) => setNum(lo, e)} onblur={showNum(lo)} /><span class="input-adorn" aria-hidden="true">%</span></div>
              <span class="joint">to</span>
              <div class="input-group n"><input id="ua-{id}-max" aria-label="{label}: maximum usage" aria-invalid={bad || undefined} class="input tabular" type="number" inputmode="numeric" min="0" max="100" value={alerts[hi]} oninput={(e) => setNum(hi, e)} onblur={showNum(hi)} /><span class="input-adorn" aria-hidden="true">%</span></div>
              <span class="joint" class:err={bad} aria-live="polite">{bad ? 'The minimum is above the maximum.' : rangeText(alerts[lo], alerts[hi])}</span>
            </div>
          {/each}
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .ua {
    min-width: 0;
  }
  .panel {
    display: grid;
    gap: 16px;
    margin: 4px 0 12px;
    padding: 14px 16px;
    border-radius: var(--radius-well);
    background: var(--surface-2);
    border: 1px solid var(--line-subtle);
    min-width: 0;
  }
  .g-title {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
  }
  .note,
  .sample {
    max-width: 64ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .sample {
    margin-top: 8px;
    color: var(--ink-3);
  }
  .toggles {
    display: grid;
  }
  .toggles > :global(* + *) {
    border-top: 1px solid var(--line-subtle);
  }
  .grid {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    align-items: center;
    gap: 10px 16px;
    margin-top: 10px;
  }
  .lbl {
    font-size: calc(13px * var(--fs, 1));
    font-weight: 500;
  }
  .ctl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    min-width: 0;
  }
  .joint {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .joint.err {
    color: var(--critical-ink);
  }
  .input-group.n {
    width: 96px;
  }
  .input-group.w {
    width: 160px;
  }
  @media (max-width: 520px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
    }
    .grid > .ctl {
      margin-bottom: 8px;
    }
  }
</style>
