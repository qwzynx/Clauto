<script lang="ts">
  import { PROVIDER_INFO, PROVIDER_NAMES, PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import PaceGauge from './PaceGauge.svelte';
  import { app, simple } from '../../lib/store.svelte.ts';
  import { media } from '../../lib/media.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { refreshUsage } from '../../lib/actions.ts';
  import { ago, aheadTime, clockTight, clockTime, countdownShort, pct } from '../../lib/format.ts';
  import { newPromptOn } from '../../lib/commands.svelte.ts';
  import { composerState } from '../composer/state.svelte.ts';
  import { instruments } from './pace.ts';
  import { goalText, nextStart, scheduleFor, windowEndsAt } from '../../../../shared/windowPlan.ts';

  // One account in the instrument cluster: its window and week as dials, and beside them the three readings a
  // person typing prompts by hand keeps checking: how fast it is going, where that lands, and how fresh the numbers are.
  // A limit the provider hit turns the pod red in place (amber for the weekly cap), so nothing above or below moves.
  let { s, provider, most = false }: { s: AppState; provider: Provider; most?: boolean } = $props();

  const usage = $derived(s.providerUsage[provider]);
  const inst = $derived(instruments(s, provider, app.now));
  const fc = $derived(s.forecast?.[provider]);
  const limited = $derived(!!usage.rateLimitedUntil && usage.rateLimitedUntil > app.now);
  const capped = $derived(!limited && usage.weeklyCapHit);
  const windowName = $derived(PROVIDER_INFO[provider].windowName);
  // Every provider's window is five hours long.
  const short = '5h';
  const step = $derived(fc?.pace.step ?? 0);
  const estimate = $derived(composerState.estimate?.provider === provider ? composerState.estimate : null);
  const weekday = (t: number) => `${new Date(t).toLocaleDateString([], { weekday: 'short' })} ${clockTime(t)}`;
  // Under each dial, as wide as the dial: the countdown, and for the window the clock time too (the week's is in the tooltip).
  const reset = (t: number | null, none: string, withTime: boolean) =>
    t && t > app.now ? `↻ ${countdownShort(t, app.now)}${withTime ? ` · ${clockTight(t)}` : ''}` : none;
  const resetTip = (t: number | null) => (t && t > app.now ? `Resets ${weekday(t)}, in ${countdownShort(t, app.now)}` : '');

  type Tone = 'plain' | 'good' | 'warn' | 'crit' | 'off';
  interface Readout {
    k: string;
    v: string;
    /** The value in parts that may wrap apart (the window's and the week's landing). */
    vs?: string[];
    sub?: string;
    subWarn?: boolean;
    tone?: Tone;
    tip: string;
    href?: string;
  }

  const source = $derived.by((): Readout => {
    const err = s.providerErrors[provider];
    if (err && (usage.source === 'none' || usage.source === 'api')) return { k: 'Source', v: 'not set up', tone: 'crit', tip: err };
    if (usage.source === 'api') return { k: 'Source', v: 'API key', tone: 'plain', tip: `Billed to ${provider === 'claude' ? 'an Anthropic' : provider === 'codex' ? 'an OpenAI' : 'a Gemini'} API key; % of the spending budgets set in Settings` };
    if (usage.source === 'server') return { k: 'Source', v: `live · ${ago(usage.updatedAt, app.now)}`, tone: 'good', tip: `Reported by ${PROVIDER_NAMES[provider]}, including what you run outside Clauto` };
    if (usage.source === 'local') return { k: 'Source', v: 'estimated', tone: 'warn', tip: `${PROVIDER_NAMES[provider]} hasn't reported its limits yet, so Clauto counts usage itself` };
    return { k: 'Source', v: 'no data', tone: 'off', tip: 'Usage not reported yet. Refresh to check this account.' };
  });

  const usd = (n: number) => `$${n.toFixed(2)}`;
  const budgets = $derived(
    provider === 'codex'
      ? [s.settings.codexApiWindowUsd, s.settings.codexApiWeekUsd]
      : provider === 'antigravity'
        ? [s.settings.antigravityApiWindowUsd, s.settings.antigravityApiWeekUsd]
        : [s.settings.apiWindowUsd, s.settings.apiWeekUsd],
  );

  const readouts = $derived.by((): Readout[] => {
    if (limited) {
      const until = usage.rateLimitedUntil!;
      return [
        { k: 'Status', v: 'Limit reached', tone: 'crit', tip: `${PROVIDER_NAMES[provider]} stopped taking work until its window resets` },
        { k: 'Back at', v: aheadTime(until, app.now), sub: `in ${countdownShort(until, app.now)}`, tip: `The limit lifts at ${weekday(until)}` },
        source,
      ];
    }
    if (capped) {
      const at = usage.week.resetsAt;
      return [
        { k: 'Status', v: 'Weekly cap reached', tone: 'warn', tip: 'Autopilot leaves this account alone until the week resets or the cap is raised' },
        s.settings.resumeOnWeeklyReset && at
          ? { k: 'Back at', v: aheadTime(at, app.now), sub: `in ${countdownShort(at, app.now)}`, tip: `Autopilot resumes when the week resets, ${weekday(at)}` }
          : { k: 'Back', v: 'when you raise the cap', tip: 'Work on this account waits until the limits change', href: '#/settings/limits' },
        source,
      ];
    }
    if (usage.source === 'api' && usage.spentUsd) {
      return [
        { k: 'Spent', v: usd(usage.spentUsd.window), sub: `of $${budgets[0]} · window`, tip: 'Spent in this window, against the window budget set in Settings' },
        { k: 'This week', v: usd(usage.spentUsd.week), sub: `of $${budgets[1]}`, tip: 'Spent this week, against the weekly budget set in Settings' },
        source,
      ];
    }
    // On a window schedule with no window running, when the next one starts says more than a pace of nothing.
    const sched = scheduleFor(s.settings, provider);
    const next = sched.mode === 'schedule' && windowEndsAt(usage, app.minute) === null ? nextStart(sched, app.minute, null) : null;
    const rate = fc?.window.ratePerHour ?? null;
    const goal = next?.anchor?.goal;
    const pace: Readout = next
      ? {
          k: 'Next window',
          v: aheadTime(Math.max(next.start, app.now), app.now),
          sub: goal ? (goal.label || goalText(goal)) : 'lined up',
          tip: goal ? `Clauto starts it for your goal: ${goalText(goal)}${goal.label ? ` (${goal.label})` : ''}` : "Clauto starts it so your next goal's window starts on time",
          href: '#/settings/windows',
        }
      : fc?.window.budgetAt && !simple()
      ? { k: 'Pace', v: `${pct(rate)}/h`, sub: `budget out ${clockTime(fc.window.budgetAt)}`, subWarn: true, tip: `Over the last 90 minutes; at this pace autopilot's budget runs out at ${clockTime(fc.window.budgetAt)}` }
      : fc?.window.limitAt
        ? { k: 'Pace', v: `${pct(rate)}/h`, sub: `full at ${clockTime(fc.window.limitAt)}`, subWarn: true, tip: `Over the last 90 minutes; at this pace the window is full at ${clockTime(fc.window.limitAt)}` }
        : rate === null
          ? { k: 'Pace', v: '–', sub: 'needs more readings', tip: 'The pace is worked out from the last 90 minutes of readings' }
          : { k: 'Pace', v: `${pct(rate)}/h`, sub: 'on track', tip: 'Over the last 90 minutes: the budget lasts until the window resets' };
    const w = fc?.week;
    // Past 100% the pace would hit the limit before the reset: say so rather than print an impossible share.
    const land = (name: string, n: number | null) => (n === null ? null : n >= 100 ? `${name} full` : `${name} ~${pct(n, 0)}`);
    const parts = [land(short, inst.window.projected), land('wk', inst.week.projected)].filter(Boolean);
    const landing: Readout = {
      k: 'At reset',
      v: parts.length ? parts.join(' · ') : '–',
      vs: parts.length > 1 ? (parts as string[]) : undefined,
      sub: w?.capAt ? `cap ${weekday(w.capAt)}` : undefined,
      subWarn: !!w?.capAt,
      tip: w?.capAt
        ? `At this pace the weekly cap is reached ${weekday(w.capAt)}`
        : 'Where this pace lands by each reset: the pale arc on the dials',
    };
    return [pace, landing, source];
  });

  let busy = $state(false);
  async function refresh() {
    busy = true;
    try {
      await refreshUsage(provider);
    } finally {
      busy = false;
    }
  }
  const canRefresh = $derived(usage.source !== 'api');
  const error = $derived(s.providerErrors[provider] && usage.source !== 'none' && usage.source !== 'api' ? s.providerErrors[provider] : null);
  const big = $derived(media.phone ? 120 : 132);
  const small = $derived(media.phone ? 96 : 104);
</script>

<div class="pod" class:crit={limited} class:warn={capped} role="group" aria-labelledby="pod-{provider}">
  <header class="ph">
    <span class="mark {provider}" aria-hidden="true"></span>
    <h3 id="pod-{provider}" class="name">{PROVIDER_SHORT[provider]}</h3>
    {#if step && !limited}
      <span class="lean" class:down={step < 0} use:tooltip={fc?.pace.why ?? ''}>
        <Icon name={step > 0 ? 'chevron-up' : 'chevron-down'} size={11} />{step > 0 ? 'more' : 'less'} effort
      </span>
    {/if}
    <span class="sp"></span>
    {#if most}
      <button type="button" class="most" onclick={() => void newPromptOn(provider)} use:tooltip={`Most budget left: start a prompt on ${PROVIDER_SHORT[provider]}`}>
        <Icon name="plus" size={12} />Most room
      </button>
    {/if}
    <button
      type="button"
      class="btn btn-ghost btn-icon btn-sm refresh"
      aria-label="Refresh {PROVIDER_NAMES[provider]} usage"
      aria-busy={busy || undefined}
      disabled={!canRefresh || busy}
      use:tooltip={canRefresh ? `Update usage from ${PROVIDER_NAMES[provider]}` : source.tip}
      onclick={refresh}
    >
      {#if busy}<Spinner size={14} />{:else}<Icon name="refresh" size={15} />{/if}
    </button>
  </header>

  <div class="body">
    <div class="inst" style="width: {big}px">
      <PaceGauge size={big} label={windowName} value={inst.window.value} limit={inst.window.limit} projected={inst.window.projected} time={inst.window.time} {estimate} {limited} />
      <span class="cap">{windowName}</span>
      <span class="left tabular" use:tooltip={resetTip(inst.window.resetsAt)}>{reset(inst.window.resetsAt, 'No active window', true)}</span>
    </div>
    <div class="inst" style="width: {small}px">
      <PaceGauge size={small} label="This week" value={inst.week.value} limit={inst.week.limit} projected={inst.week.projected} time={inst.week.time} />
      <span class="cap" use:tooltip={s.settings.weeklyRamp ? "Measured against today's share of the weekly cap" : ''}>Week</span>
      <span class="left tabular" use:tooltip={resetTip(inst.week.resetsAt)}>{reset(inst.week.resetsAt, 'No reset yet', false)}</span>
    </div>
    <dl class="reads">
      {#each readouts as r (r.k)}
        <div class="rd">
          <dt>{r.k}</dt>
          <dd use:tooltip={r.tip}>
            {#if r.tone && r.tone !== 'plain'}<span class="dot {r.tone}" aria-hidden="true"></span>{/if}
            {#if r.href}<a class="link v" href={r.href}>{r.v}</a>
            {:else if r.vs}{#each r.vs as part, j (j)}<span class="v tabular">{part}{j < r.vs.length - 1 ? ' ·' : ''}</span>{/each}
            {:else}<span class="v tabular" class:crit={r.tone === 'crit'}>{r.v}</span>{/if}
            {#if r.sub}<span class="sub tabular" class:warn={r.subWarn}>{r.sub}</span>{/if}
          </dd>
        </div>
      {/each}
    </dl>
  </div>
  {#if error}<p class="err" role="status"><Icon name="alert" size={13} /><span>{error}</span></p>{/if}
</div>

<style>
  /* Pods take four shares of spare width to the summary cell's one, which fills a row of its own when it wraps. */
  .pod {
    flex: 4 1 360px;
    min-width: 0;
    box-sizing: border-box;
    padding: 12px 16px 14px 18px;
    border-right: 1px solid var(--line-subtle);
  }
  .pod.crit {
    background: color-mix(in srgb, var(--critical-wash) 70%, transparent);
  }
  .pod.warn {
    background: color-mix(in srgb, var(--warning-wash) 70%, transparent);
  }
  .ph {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;
  }
  .mark {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 3px;
    background: var(--limit);
  }
  .mark.codex {
    background: var(--series-aqua);
  }
  .mark.antigravity {
    background: var(--series-violet);
  }
  .name {
    font-size: calc(14px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  .lean {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 0 8px 0 5px;
    border-radius: var(--r-full);
    background: var(--usage-wash);
    color: var(--usage-ink);
    font-size: calc(11px * var(--fs, 1));
    font-weight: 550;
    line-height: calc(20px * var(--fs, 1));
    white-space: nowrap;
  }
  .lean.down {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  .sp {
    flex: 1;
  }
  .most {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 26px;
    padding: 0 10px 0 8px;
    border-radius: var(--r-full);
    background: var(--good-wash);
    color: var(--good-ink);
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
    white-space: nowrap;
    transition: background-color var(--dur-2);
  }
  .most:hover {
    background: color-mix(in srgb, var(--good) 22%, transparent);
  }
  .refresh {
    margin-right: -8px;
    color: var(--ink-3);
  }
  .body {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 10px 14px;
    margin-top: 4px;
  }
  .inst {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    line-height: 1.3;
  }
  .cap {
    margin-top: -6px;
    font-size: calc(12px * var(--fs, 1));
    font-weight: 600;
  }
  .left,
  .cap {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .left {
    font-size: calc(11.5px * var(--fs, 1));
    color: var(--ink-3);
  }
  .reads {
    flex: 1 1 124px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 9px;
    margin: 0 0 4px;
    padding-left: 14px;
    border-left: 1px solid var(--line-subtle);
  }
  .rd {
    min-width: 0;
  }
  dt {
    font-size: calc(10.5px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  /* The value and its note side by side, the note under it when the column is narrow. */
  dd {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 6px;
    min-width: 0;
    margin: 2px 0 0;
    white-space: nowrap;
  }
  .v {
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 600;
    color: var(--ink-1);
  }
  .v.crit {
    color: var(--critical-ink);
  }
  a.v {
    color: var(--usage-ink);
  }
  .sub {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 500;
    color: var(--ink-3);
  }
  .sub.warn {
    color: var(--warning-ink);
  }
  .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }
  .dot.good {
    background: var(--good);
  }
  .dot.warn {
    background: var(--warning);
  }
  .dot.crit {
    background: var(--critical);
  }
  .dot.off {
    background: var(--neutral);
  }
  .err {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin-top: 8px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  .err :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--warning-ink);
  }
  /* A phone stacks the pods: a hairline under each instead of beside it. */
  @media (max-width: 767.98px) {
    .pod {
      flex-basis: 100%;
      padding: 12px 16px 14px;
      border-right: 0;
      border-bottom: 1px solid var(--line-subtle);
    }
    .reads {
      flex-basis: 100%;
      flex-direction: row;
      flex-wrap: wrap;
      gap: 8px 18px;
      padding: 10px 0 0;
      border-left: 0;
      border-top: 1px solid var(--line-subtle);
    }
  }
</style>
