<script lang="ts">
  import { PROVIDER_SHORT, type AppState } from '../../../../shared/types.ts';
  import { limitsFor } from '../../../../shared/limits.ts';
  import Icon from '../Icon.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import AccountPod from './AccountPod.svelte';
  import { app, pending, providers, simple } from '../../lib/store.svelte.ts';
  import { refreshAllUsage } from '../../lib/actions.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { pct, plural } from '../../lib/format.ts';
  import { averageGauges } from '../../shell/status.svelte.ts';
  import { instruments, mostRoom } from './pace.ts';

  // The instrument cluster: a pod of dials per account, then one cell for all of them together, how to read the dials,
  // and the limits they are measured against.
  let { s }: { s: AppState } = $props();
  const list = $derived(providers());
  const most = $derived(mostRoom(s, list, app.now));
  const lim = $derived(limitsFor(s.settings, list[0] ?? 'claude'));

  // More than one account: their average against the average limit. One: how much it has left before autopilot stops.
  const fleet = $derived.by(() => {
    if (list.length > 1) {
      const avg = averageGauges();
      if (!avg) return null;
      return {
        label: avg.of.length === list.length ? `Average of ${plural(list.length, 'account')}` : `${avg.of.length} of ${list.length} accounts read`,
        tip: 'Each account still stops at its own limits',
        left: false,
        bars: [
          { k: '5h', v: avg.window.value, limit: avg.window.limit, tip: avg.window.summary },
          { k: 'Wk', v: avg.week.value, limit: avg.week.limit, tip: avg.week.summary },
        ],
      };
    }
    const i = instruments(s, list[0] ?? 'claude', app.now);
    const left = (v: number | null, l: number) => (v === null ? null : Math.max(0, l - v));
    const who = simple() ? '' : ' for autopilot';
    return {
      label: simple() ? 'Left on this account' : 'Budget left before autopilot stops',
      tip: simple() ? 'What is left of the window and of the week' : `Autopilot stops at ${pct(i.window.limit)} of the window and ${pct(i.week.limit)} of the week`,
      left: true,
      bars: [
        { k: '5h', v: left(i.window.value, i.window.limit), limit: 100, tip: `${pct(left(i.window.value, i.window.limit))} of the window left${who}` },
        { k: 'Wk', v: left(i.week.value, i.week.limit), limit: 100, tip: `${pct(left(i.week.value, i.week.limit))} of the week left${who}` },
      ],
    };
  });
  const tone = (v: number | null, limit: number, left: boolean) => (left ? 'good' : v === null ? '' : v >= limit ? 'over' : v >= limit - 10 ? 'near' : '');
</script>

<section class="cluster panel panel-flush" aria-labelledby="usage-h">
  <h2 id="usage-h" class="sr-only">Usage</h2>
  {#each list as p (p)}<AccountPod {s} provider={p} most={most === p} />{/each}

  <div class="fleet">
    <div class="fin">
    <div class="fh">
      <span class="eyebrow" aria-hidden="true">Usage</span>
      <span class="sp"></span>
      <a href="#/insights" class="link small">Trends</a>
      <button
        type="button"
        class="btn btn-ghost btn-icon btn-sm refresh"
        aria-label="Read every account's usage again"
        aria-busy={pending.usage || undefined}
        disabled={pending.usage}
        use:tooltip={"Read every account's usage again"}
        onclick={() => void refreshAllUsage(list)}
      >
        {#if pending.usage}<Spinner size={14} />{:else}<Icon name="refresh" size={15} />{/if}
      </button>
    </div>

    {#if fleet}
      <div class="fb">
        <div class="fl" use:tooltip={fleet.tip}>{fleet.label}</div>
        <div class="bars">
          {#each fleet.bars as b (b.k)}
            <div class="bar">
              <span class="bk">{b.k}</span>
              <div class="bt" role="meter" aria-label="{fleet.left ? 'Left of the' : 'Average'} {b.k === '5h' ? 'window' : 'week'}" aria-valuemin={0} aria-valuemax={100} aria-valuenow={b.v ?? undefined} aria-valuetext={b.tip} use:tooltip={b.tip}>
                <div class="bf {tone(b.v, b.limit, fleet.left)}" style="transform: scaleX({(b.v ?? 0) / 100})"></div>
                {#if b.limit < 100}<div class="bl" style="left: {b.limit}%"></div>{/if}
              </div>
              <span class="bv tabular">{pct(b.v, 0)}</span>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <ul class="legend" aria-label="How to read the dials">
      <li><span class="key used" aria-hidden="true"></span>Used</li>
      <li use:tooltip={'Where the last 90 minutes’ pace lands by the reset'}><span class="key ghost" aria-hidden="true"></span>Pace to reset</li>
      <li><span class="key time" aria-hidden="true"></span>Time gone</li>
      {#if !simple()}<li><span class="key notch" aria-hidden="true"></span>Autopilot stops</li>{/if}
    </ul>

    {#if !simple()}
    <div class="lim">
      <span class="lt" use:tooltip={`Autopilot stops at ${pct(lim.windowBudgetPct)} of a window and ${pct(lim.weeklyCapPct)} of a week`}>Stops at {pct(lim.windowBudgetPct)} of a window{s.settings.perProviderLimits && list.length > 1 ? ` (${PROVIDER_SHORT[list[0]]})` : ''} · {pct(lim.weeklyCapPct)} of a week</span>
      <a href="#/settings/limits" class="link small">Limits</a>
    </div>
    {/if}
    </div>
  </div>
</section>

<style>
  .cluster {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    overflow: hidden;
  }
  /* Beside the pods it keeps to its width; on a row of its own (a narrower window) it spreads across it. */
  .fleet {
    flex: 1 1 260px;
    min-width: 0;
    box-sizing: border-box;
    padding: 12px 20px 14px;
    background: var(--surface-2);
    container-type: inline-size;
  }
  .fin {
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  @container (min-width: 520px) {
    .fin {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 10px 32px;
    }
    .fh,
    .lim {
      grid-column: 1 / -1;
    }
    .legend {
      align-self: center;
      padding-top: 0;
      border-top: 0;
    }
  }
  .fh {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
  }
  .eyebrow {
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .sp {
    flex: 1;
  }
  .small {
    padding: 0 4px;
    font-size: calc(12.5px * var(--fs, 1));
  }
  .refresh {
    margin-right: -8px;
    color: var(--ink-3);
  }
  .fl {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .bars {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 8px;
  }
  .bar {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) 40px;
    align-items: center;
    gap: 8px;
  }
  .bk {
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-2);
  }
  .bt {
    position: relative;
    height: 6px;
    border-radius: 3px;
    background: var(--usage-track);
  }
  .bf {
    position: absolute;
    inset: 0;
    border-radius: 3px;
    background: var(--usage);
    transform-origin: left center;
    transition: transform var(--dur-data) var(--ease-out);
  }
  .bf.near {
    background: var(--warning);
  }
  .bf.over {
    background: var(--critical);
  }
  .bf.good {
    background: var(--good);
  }
  .bl {
    position: absolute;
    top: -3px;
    width: 2px;
    height: 12px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--limit);
    box-shadow: 0 0 0 1px var(--surface-2);
  }
  .bv {
    text-align: right;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 650;
  }
  .legend {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px 8px;
    margin: 0;
    padding: 10px 0 0;
    list-style: none;
    border-top: 1px solid var(--line);
    font-size: calc(11.5px * var(--fs, 1));
    white-space: nowrap;
    color: var(--ink-2);
  }
  .legend li {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .key {
    flex: none;
    width: 12px;
    height: 6px;
    border-radius: 3px;
  }
  .key.used {
    background: var(--usage);
  }
  .key.ghost {
    background: color-mix(in srgb, var(--usage) 30%, transparent);
  }
  .key.time {
    height: 2px;
    background: var(--ink-3);
  }
  .key.notch {
    width: 3px;
    height: 11px;
    margin: 0 4.5px;
    border-radius: 1px;
    background: var(--limit);
  }
  .lim {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: auto;
    font-size: calc(11.5px * var(--fs, 1));
    color: var(--ink-3);
  }
  .lt {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lim .small {
    flex: none;
    padding: 0;
  }
  @media (max-width: 767.98px) {
    .fleet {
      flex-basis: 100%;
      padding: 12px 16px 14px;
    }
  }
</style>
