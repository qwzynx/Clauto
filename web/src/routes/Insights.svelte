<script lang="ts">
  import { untrack } from 'svelte';
  import { PROVIDER_SHORT, type Provider, type RunSummary } from '../../../shared/types.ts';
  import { limitsFor, weekCapToday } from '../../../shared/limits.ts';
  import Segmented from '../components/Segmented.svelte';
  import Gauge from '../ui/Gauge.svelte';
  import Select from '../ui/Select.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import { api } from '../lib/api.ts';
  import { app, providers } from '../lib/store.svelte.ts';
  import { PREF, persistedFrom } from '../lib/prefs.svelte.ts';
  import { clockTime, pct, weekdayShort } from '../lib/format.ts';
  import { monogram } from '../lib/monogram.ts';
  import { projectIcon } from '../lib/projectIcon.ts';

  // Insights: the numbers that matter at a glance, usage over time, how good the estimates are, what got done, where
  // the usage went, and where the window and the week are heading.
  const s = $derived(app.state!);
  const period = persistedFrom<'day' | 'week'>(PREF.insightsPeriod, 'clauto.insights.period', 'week');
  const measure = persistedFrom<'window' | 'week'>(PREF.insightsMeasure, 'clauto.insights.measure', 'window');
  const picked = persistedFrom<Provider>(PREF.insightsProvider, 'clauto.insights.provider', 'claude');
  const provider = $derived<Provider>(providers().includes(picked.value) ? picked.value : (providers()[0] ?? 'claude'));
  const DAY = 864e5;
  const span = $derived(period.value === 'day' ? DAY : 7 * DAY);
  // The minute clock: the charts need the time to the minute, not every second.
  const from = $derived(app.minute - span);

  // The runs the by-project and by-model breakdowns and the daily trends count, newest first.
  let runs = $state<RunSummary[]>([]);
  let runsError = $state('');
  let runsBusy = $state(false);
  // `slim` leaves the prompt and reply text out: only the numbers are used here.
  async function loadRuns() {
    runsBusy = true;
    try {
      runs = await api.get<RunSummary[]>('/runs?limit=500&slim=1');
      runsError = '';
    } catch (e) {
      runsError = e instanceof Error ? e.message : 'Request failed';
    } finally {
      runsBusy = false;
    }
  }
  $effect(() => {
    void app.runsDone;
    untrack(loadRuns);
  });
  const done = $derived(runs.map((r) => app.finished[r.id] ?? r).filter((r) => r.status !== 'running'));
  const inPeriod = $derived(done.filter((r) => r.startedAt >= from && r.provider === provider));

  // ---- the four numbers ----
  const startOf = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const days7 = $derived(Array.from({ length: 7 }, (_, i) => startOf(app.minute) - (6 - i) * DAY));
  const perDay = <T,>(fn: (rs: RunSummary[]) => T) => days7.map((d) => fn(done.filter((r) => r.startedAt >= d && r.startedAt < d + DAY)));
  const spark = (vals: number[]) => {
    const max = Math.max(...vals), min = Math.min(...vals);
    return vals.map((v, i) => `${i ? 'L' : 'M'} ${((i * 100) / Math.max(1, vals.length - 1)).toFixed(1)} ${(27 - ((v - min) / (max - min || 1)) * 24).toFixed(1)}`).join(' ');
  };
  const pairs = $derived(s.stats.estVsActual);
  const recent40 = $derived(pairs.slice(-40));
  const hits = $derived(recent40.filter((p) => p.actual >= p.lo && p.actual <= p.hi).length);
  const weekDays = $derived(s.stats.tasksPerDay.slice(-7));
  const lastWeek = $derived(s.stats.tasksPerDay.slice(-14, -7).reduce((n, d) => n + d.done + d.testing, 0));
  const runsPerDay = $derived(perDay((rs) => rs.length));
  const busiest = $derived.by(() => {
    const i = runsPerDay.indexOf(Math.max(...runsPerDay));
    return runsPerDay[i] ? `${runsPerDay[i]} on ${new Date(days7[i]).toLocaleDateString([], { weekday: 'long' })}` : '';
  });
  const kpis = $derived([
    {
      label: 'Average per card', value: s.stats.avgTaskPct === null ? '–' : pct(s.stats.avgTaskPct, 0), unit: 'of a window', tone: 'usage',
      spark: spark(perDay((rs) => { const t = rs.filter((r) => r.kind === 'task' && r.actualWindow); return t.length ? t.reduce((n, r) => n + (r.actualWindow ?? 0), 0) / t.length : 0; })),
      note: 'over the last 30 finished cards',
    },
    {
      label: 'Estimates on target', value: s.stats.estAccuracy === null ? '–' : pct(s.stats.estAccuracy * 100, 0), unit: 'of runs', tone: 'good',
      spark: spark(recent40.map((_, i) => { const w = recent40.slice(Math.max(0, i - 7), i + 1); return w.filter((p) => p.actual >= p.lo && p.actual <= p.hi).length / w.length; })),
      note: recent40.length ? `${hits} of ${recent40.length} runs landed inside` : 'needs a few finished runs',
    },
    {
      label: 'Cards done', value: String(s.stats.tasksThisWeek), unit: 'this week', tone: 'violet',
      spark: spark(weekDays.map((d) => d.done + d.testing)),
      note: `${lastWeek} the week before`,
    },
    {
      label: 'Runs today', value: String(s.stats.runsToday), unit: s.stats.runsToday === 1 ? 'run' : 'runs', tone: 'limit',
      spark: spark(runsPerDay),
      note: busiest ? `busiest day: ${busiest}` : 'none in the last 7 days',
    },
  ]);

  // ---- usage over time ----
  const series = $derived((provider === 'codex' ? s.stats.codexUsageSeries : provider === 'antigravity' ? s.stats.antigravityUsageSeries : s.stats.usageSeries).filter((p) => p.t >= from));
  const lim = $derived(limitsFor(s.settings, provider));
  const usage = $derived(s.providerUsage[provider]);
  const budget = $derived(measure.value === 'window' ? lim.windowBudgetPct : weekCapToday(lim, new Date(app.minute), usage.week.resetsAt));
  const W = 700, H = 220;
  const chart = $derived.by(() => {
    const pts = series.map((p) => ({ t: p.t, v: measure.value === 'window' ? p.window : p.week })).filter((p) => p.v !== null) as { t: number; v: number }[];
    const x = (t: number) => ((t - from) / span) * W;
    const y = (v: number) => H - (Math.min(100, Math.max(0, v)) / 100) * H;
    // Steps: a reading holds until the next one (Clauto reads usage when it changes, so a straight line between two
    // readings would invent values in between). The last one runs on to now.
    let line = '';
    pts.forEach((p, i) => (line += i ? ` H ${x(p.t).toFixed(1)} V ${y(p.v).toFixed(1)}` : `M ${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`));
    if (pts.length) line += ` H ${x(app.minute).toFixed(1)}`;
    const area = pts.length ? `${line} V ${H} H ${x(pts[0].t).toFixed(1)} Z` : '';
    const peak = pts.reduce<{ t: number; v: number } | null>((m, p) => (!m || p.v > m.v ? p : m), null);
    const over = pts.filter((p, i) => p.v >= budget && (i === 0 || pts[i - 1].v < budget)).length;
    const ticks = period.value === 'day' ? Array.from({ length: 5 }, (_, i) => from + (i * span) / 4) : days7.map((d) => d + DAY / 2);
    return {
      line,
      area,
      grid: (period.value === 'day' ? ticks.slice(1, -1) : days7.slice(1)).map((t) => `M ${x(t).toFixed(1)} 0 V ${H}`).join(' '),
      budgetY: y(budget),
      peak: peak ? { left: `${Math.min(92, Math.max(8, (x(peak.t) / W) * 100)).toFixed(1)}%`, text: `${pct(peak.v, 0)} · ${weekdayShort(peak.t)} ${clockTime(peak.t)}` } : null,
      labels: ticks.map((t) => (period.value === 'day' ? clockTime(t) : weekdayShort(t))),
      over,
      empty: pts.length < 2,
      aria: pts.length ? `${PROVIDER_SHORT[provider]} ${measure.value === 'window' ? '5-hour window' : 'week'} use over the last ${period.value === 'day' ? '24 hours' : '7 days'}${peak ? `, peaking at ${pct(peak.v, 0)}` : ''}${over ? `; it passed the ${budget}% line ${over} ${over === 1 ? 'time' : 'times'}` : ''}.` : 'No readings yet',
    };
  });

  // ---- estimate against actual: the last 12 runs ----
  const est = $derived.by(() => {
    const last = pairs.slice(-12);
    // Scaled to the estimates, so one runaway run doesn't flatten the rest: it sits at the top, marked as off the chart.
    const top = Math.max(1, ...last.map((p) => p.hi)) * 1.3;
    const at = (v: number) => `${((Math.min(v, top) / top) * 100).toFixed(1)}%`;
    return {
      bars: last.map((p) => ({ lo: at(p.lo), band: `${(((Math.min(p.hi, top) - p.lo) / top) * 100).toFixed(1)}%`, at: at(p.actual), clip: p.actual > top, inside: p.actual >= p.lo && p.actual <= p.hi, tip: `Estimated ${pct(p.lo, 1)}–${pct(p.hi, 1)}, used ${pct(p.actual, 2)}` })),
      inside: last.filter((p) => p.actual >= p.lo && p.actual <= p.hi).length,
      above: last.filter((p) => p.actual > p.hi).length,
      below: last.filter((p) => p.actual < p.lo).length,
      count: last.length,
    };
  });

  // ---- cards per day ----
  const cards = $derived.by(() => {
    const ds = weekDays;
    const top = Math.max(1, ...ds.map((d) => d.done + d.testing + d.blocked));
    const h = (n: number) => `${((n / top) * 100).toFixed(1)}%`;
    return {
      days: ds.map((d) => ({ day: weekdayShort(new Date(`${d.day}T12:00:00`).getTime()), done: h(d.done), testing: h(d.testing), blocked: h(d.blocked), tip: `${d.done} done, ${d.testing} to testing, ${d.blocked} blocked` })),
      done: ds.reduce((n, d) => n + d.done, 0),
      testing: ds.reduce((n, d) => n + d.testing, 0),
      blocked: ds.reduce((n, d) => n + d.blocked, 0),
      none: ds.every((d) => !d.done && !d.testing && !d.blocked),
    };
  });

  // ---- where usage went, and which models ----
  const where = $derived.by(() => {
    const by = new Map<number | null, number>();
    for (const r of inPeriod) by.set(r.projectId, (by.get(r.projectId) ?? 0) + (r.actualWindow ?? 0));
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
  const FAMILY_COLOR: Record<string, string> = { Opus: '#a78bfa', Sonnet: 'var(--usage)', Haiku: '#2dd4bf', Codex: '#10a37f', Flash: '#38bdf8', Argon: '#8b5cf6', 'GPT-OSS': '#f59e0b' };
  const models = $derived.by(() => {
    const fam = (m: string) => (/opus/i.test(m) ? 'Opus' : /sonnet/i.test(m) ? 'Sonnet' : /haiku/i.test(m) ? 'Haiku' : /flash/i.test(m) ? 'Flash' : /argon/i.test(m) ? 'Argon' : /gpt-oss/i.test(m) ? 'GPT-OSS' : provider === 'codex' ? 'Codex' : provider === 'antigravity' ? 'Antigravity' : m || 'Default');
    const by = new Map<string, { n: number; used: number; counted: number }>();
    for (const r of inPeriod) {
      const k = fam(r.model);
      const e = by.get(k) ?? { n: 0, used: 0, counted: 0 };
      e.n++;
      if (r.actualWindow !== null) { e.used += r.actualWindow; e.counted++; }
      by.set(k, e);
    }
    const total = [...by.values()].reduce((a, b) => a + b.n, 0);
    return [...by.entries()].sort((a, b) => b[1].n - a[1].n).map(([name, e]) => ({ name, n: e.n, color: FAMILY_COLOR[name] ?? 'var(--ink-3)', flex: e.n, each: e.counted ? pct(e.used / e.counted, 1) : '–', share: total ? e.n / total : 0 }));
  });

  // ---- where it's heading: now, plus the rest of the current pace until the reset (hatched) ----
  const fc = $derived(s.forecast?.[provider]);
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
        note: fc?.window.budgetAt ? `budget out at ${clockTime(fc.window.budgetAt)}` : winTo !== null && w !== null && winTo > w ? `~${Math.round(winTo)}% by the reset` : 'on track',
        warn: !!fc?.window.budgetAt,
      },
      {
        label: 'Week', value: wk, limit: weekCap,
        ghost: wk !== null && weekTo !== null && weekTo > wk ? { lo: 0, hi: Math.min(100, weekTo) - wk } : null,
        note: fc?.week.capAt ? `cap reached ${day(fc.week.capAt)}` : weekTo !== null && usage.week.resetsAt ? `~${Math.round(weekTo)}% by ${day(usage.week.resetsAt)}` : 'on track',
        warn: !!fc?.week.capAt,
      },
    ];
  });
</script>

<header class="ihead">
  <div>
    <h1 id="page-title" tabindex="-1">Insights</h1>
    <p>How your usage, estimates and cards add up.</p>
  </div>
  <div class="ictl">
    <Segmented label="Period" options={[['day', '24 hours'], ['week', '7 days']] as const} value={period.value} onchange={(v) => (period.value = v)} />
    {#if providers().length > 1}
      <Select label="Account" size="md" inline value={provider} options={providers().map((p) => ({ value: p, label: PROVIDER_SHORT[p] }))} onchange={(v) => (picked.value = v as Provider)} />
    {/if}
  </div>
</header>

{#if runsError}
  <ErrorState compact title="Couldn't load the run breakdowns" description={runsError} onretry={loadRuns} retrying={runsBusy} />
{/if}

<div class="kpis">
  {#each kpis as k (k.label)}
    <section class="kpi panel" aria-label={k.label}>
      <div class="kl">{k.label}</div>
      <div class="kv-row">
        <span class="kv tabular">{k.value}<span class="ku">{k.unit}</span></span>
        <svg class="spark tone-{k.tone}" width="96" height="30" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d={k.spark} fill="none" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path></svg>
      </div>
      <div class="kn">{k.note}</div>
    </section>
  {/each}
</div>

<section class="panel big" aria-labelledby="use-h">
  <div class="ph">
    <h2 id="use-h">Usage over time</h2>
    <span class="sub">{PROVIDER_SHORT[provider]}, {measure.value === 'window' ? '5-hour window' : 'week'}, each reading</span>
    <span class="sp"></span>
    <Segmented size="sm" label="Measure" options={[['window', '5-hour window'], ['week', 'Week']] as const} value={measure.value} onchange={(v) => (measure.value = v)} />
  </div>
  <div class="plot">
    <div class="yax" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>
    <div class="area">
      <div class="canvas">
        {#if chart.empty}
          <p class="empty">Not enough readings in this period yet.</p>
        {:else}
          <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none" width="100%" height={H} role="img" aria-label={chart.aria}>
            <defs><linearGradient id="ins-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="ga0"></stop><stop offset="1" class="ga1"></stop></linearGradient></defs>
            <path d="M 0 {H / 2} H {W} M 0 {H - 0.5} H {W}" class="gl" vector-effect="non-scaling-stroke"></path>
            <path d={chart.grid} class="gd" vector-effect="non-scaling-stroke"></path>
            <path d={chart.area} fill="url(#ins-area)"></path>
            <path d={chart.line} class="ln" vector-effect="non-scaling-stroke"></path>
            <path d="M 0 {chart.budgetY} H {W}" class="bl" vector-effect="non-scaling-stroke"></path>
          </svg>
          <span class="btag" style="top: {Math.max(2, chart.budgetY - 18)}px">{measure.value === 'window' ? 'Autopilot budget' : 'Weekly cap'} {pct(budget, 0)}</span>
          {#if chart.peak}<span class="peak tabular" style="left: {chart.peak.left}">{chart.peak.text}</span>{/if}
        {/if}
      </div>
      <div class="xax" aria-hidden="true">{#each chart.labels as l, i (i)}<span>{l}</span>{/each}</div>
    </div>
  </div>
</section>

<div class="two">
  <section class="panel" aria-labelledby="est-h">
    <div class="ph"><h2 id="est-h">Estimate against actual</h2><span class="sp"></span><span class="sub">last {est.count} runs</span></div>
    {#if est.count}
      <div class="bars" role="img" aria-label="{est.count} runs: {est.inside} landed inside their estimate, {est.above} above and {est.below} below">
        {#each est.bars as b, i (i)}
          <span class="bcol" title={b.tip}>
            <span class="band" style="bottom: {b.lo}; height: {b.band}"></span>
            <span class="dot" class:out={!b.inside} class:clip={b.clip} style="bottom: {b.at}"></span>
          </span>
        {/each}
      </div>
      <div class="legend">
        <span><span class="sw hatch"></span>Estimate before the run</span>
        <span><span class="sw dotg"></span>Landed inside ({est.inside})</span>
        <span><span class="sw doto"></span>Landed outside ({est.above + est.below})</span>
      </div>
    {:else}
      <p class="empty pad">Finished runs with an estimate show up here.</p>
    {/if}
  </section>

  <section class="panel" aria-labelledby="cards-h">
    <div class="ph"><h2 id="cards-h">Cards per day</h2><span class="sp"></span><span class="sub">the last 7 days</span></div>
    <div class="stack" class:quiet={cards.none} role="img" aria-label="Last 7 days: {cards.done} done, {cards.testing} to testing, {cards.blocked} blocked">
      {#each cards.days as d, i (i)}
        <span class="scol" title={d.tip}>
          <span class="sg done" style="height: {d.done}"></span>
          <span class="sg testing" style="height: {d.testing}"></span>
          <span class="sg blocked" style="height: {d.blocked}"></span>
        </span>
      {/each}
      {#if cards.none}<span class="none-note">No cards moved by autopilot in the last 7 days.</span>{/if}
    </div>
    <div class="xax even" aria-hidden="true">{#each cards.days as d, i (i)}<span>{d.day}</span>{/each}</div>
    <div class="legend">
      <span><span class="sw done"></span>Done ({cards.done})</span>
      <span><span class="sw testing"></span>Testing ({cards.testing})</span>
      <span><span class="sw blocked"></span>Blocked ({cards.blocked})</span>
    </div>
  </section>
</div>

<div class="three">
  <section class="panel" aria-labelledby="where-h">
    <h2 id="where-h">Where usage went</h2>
    <p class="sub">Share of {PROVIDER_SHORT[provider]}'s use by project, {period.value === 'day' ? 'last 24 hours' : 'last 7 days'}</p>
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
  </section>

  <section class="panel" aria-labelledby="model-h">
    <h2 id="model-h">Models used</h2>
    <p class="sub">Runs in this period, and what each model cost on average</p>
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
  </section>

  <section class="panel" aria-labelledby="head-h">
    <h2 id="head-h">Where it's heading</h2>
    <p class="sub">The hatched part is the rest of the current pace until the reset</p>
    <div class="hg">
      {#each heading as h (h.label)}
        <div class="hi">
          <Gauge size="lg" label={h.label} value={h.value} limit={h.limit} estimate={h.ghost} sub="now" />
          <span class="hl">{h.label}</span>
          <span class="hn" class:warn={h.warn}>{h.note}</span>
        </div>
      {/each}
    </div>
    {#if fc?.pace.step}<p class="pace" class:down={fc.pace.step < 0}>{fc.pace.step < 0 ? 'Autopilot is leaning one step lighter on effort' : 'Autopilot is leaning one step harder on effort'}: {fc.pace.why}</p>{/if}
  </section>
</div>

<style>
  .ihead {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 14px 24px;
    margin-bottom: 20px;
  }
  h1 {
    font-size: calc(26px * var(--fs));
    line-height: calc(32px * var(--fs));
    font-weight: 650;
    letter-spacing: -0.025em;
    outline: none;
  }
  .ihead p {
    margin-top: 4px;
    font-size: calc(14px * var(--fs));
    color: var(--ink-2);
  }
  .ictl {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
    gap: 16px;
    margin-bottom: 20px;
  }
  .kpi {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 16px 18px;
  }
  .kl,
  .kn {
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  .kv-row {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
  }
  .kv {
    font-size: calc(30px * var(--fs));
    line-height: 1.1;
    font-weight: 650;
    letter-spacing: -0.03em;
  }
  .kv {
    white-space: nowrap;
  }
  .ku {
    margin-left: 6px;
    font-size: calc(14px * var(--fs));
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .spark {
    flex: none;
  }
  .spark path {
    stroke: var(--tone);
  }
  .tone-usage { --tone: var(--usage); }
  .tone-good { --tone: var(--good); }
  .tone-violet { --tone: #a78bfa; }
  .tone-limit { --tone: var(--limit); }
  .panel h2 {
    font-size: calc(15px * var(--fs));
    line-height: calc(22px * var(--fs));
    font-weight: 600;
  }
  .ph {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
  }
  .sp {
    flex: 1;
  }
  .sub {
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-3);
  }
  p.sub {
    margin-top: 2px;
  }
  .big {
    margin-bottom: 20px;
  }
  .plot {
    display: flex;
    gap: 10px;
    margin-top: 16px;
  }
  .yax {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: 38px;
    height: 220px;
    font-family: var(--font-mono);
    font-size: calc(11px * var(--fs));
    color: var(--ink-3);
    text-align: right;
  }
  .area {
    flex: 1;
    min-width: 0;
  }
  .canvas {
    position: relative;
    height: 220px;
  }
  .canvas svg {
    display: block;
  }
  .ga0 { stop-color: var(--usage); stop-opacity: 0.32; }
  .ga1 { stop-color: var(--usage); stop-opacity: 0; }
  .gl,
  .gd {
    fill: none;
    stroke: var(--line-subtle);
    stroke-width: 1;
  }
  .ln {
    fill: none;
    stroke: var(--usage);
    stroke-width: 1.8;
    stroke-linejoin: round;
  }
  .bl {
    fill: none;
    stroke: var(--limit);
    stroke-width: 1.3;
    stroke-dasharray: 5 5;
  }
  .btag {
    position: absolute;
    left: 6px;
    font-size: calc(11.5px * var(--fs));
    color: var(--limit);
  }
  .peak {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--surface-3);
    font-size: calc(11.5px * var(--fs));
    white-space: nowrap;
  }
  .xax {
    display: flex;
    justify-content: space-between;
    margin-top: 8px;
    font-size: calc(11.5px * var(--fs));
    color: var(--ink-3);
  }
  .xax.even {
    gap: 14px;
  }
  .xax.even span {
    flex: 1;
    text-align: center;
  }
  .empty {
    display: grid;
    place-items: center;
    height: 100%;
    font-size: calc(13px * var(--fs));
    color: var(--ink-3);
  }
  .empty.pad {
    min-height: 180px;
  }
  .two,
  .three {
    display: grid;
    gap: 20px;
    margin-bottom: 20px;
  }
  .two {
    grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr));
  }
  .three {
    grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
  }
  .bars,
  .stack {
    display: flex;
    align-items: flex-end;
    height: 180px;
    margin-top: 16px;
    border-bottom: 1px solid var(--line);
  }
  .bars {
    gap: 8px;
  }
  .stack {
    gap: 14px;
  }
  .bcol {
    position: relative;
    flex: 1;
    height: 100%;
  }
  .band {
    position: absolute;
    left: 25%;
    right: 25%;
    border-radius: 4px;
    background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--usage-hi) 55%, transparent) 0 2px, color-mix(in srgb, var(--usage-hi) 14%, transparent) 2px 5px);
  }
  .dot {
    position: absolute;
    left: 50%;
    width: 10px;
    height: 10px;
    margin: 0 0 -5px -5px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 0 2px var(--surface-1);
  }
  .dot.out {
    background: var(--warning);
  }
  /* Above the chart's top: a ring at the top edge instead of a dot. */
  .dot.clip {
    background: var(--surface-1);
    box-shadow: 0 0 0 2px var(--warning);
  }
  .stack {
    position: relative;
  }
  .none-note {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: calc(13px * var(--fs));
    color: var(--ink-3);
  }
  .scol {
    flex: 1;
    display: flex;
    flex-direction: column-reverse;
    gap: 2px;
    height: 100%;
  }
  .sg {
    border-radius: 4px;
  }
  .sg.done,
  .sw.done { background: var(--good); }
  .sg.testing,
  .sw.testing { background: var(--warning); }
  .sg.blocked,
  .sw.blocked { background: var(--critical); }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    margin-top: 12px;
    font-size: calc(12.5px * var(--fs));
    color: var(--ink-2);
  }
  .legend > span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .sw {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 3px;
  }
  .sw.hatch {
    width: 16px;
    height: 8px;
    background: repeating-linear-gradient(135deg, var(--usage-hi) 0 2px, transparent 2px 5px);
  }
  .sw.dotg,
  .sw.doto {
    border-radius: 50%;
    background: var(--good);
  }
  .sw.doto {
    background: var(--warning);
  }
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
  .mbar {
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
  .hg {
    display: flex;
    justify-content: space-around;
    gap: 12px;
    margin-top: 14px;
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
  @media (max-width: 767.98px) {
    h1 {
      font-size: calc(22px * var(--fs));
    }
    .kv {
      font-size: calc(26px * var(--fs));
    }
  }
</style>
