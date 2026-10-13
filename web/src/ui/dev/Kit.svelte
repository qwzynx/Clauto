<script lang="ts">
  // Hidden route #/_kit: every primitive and shared component in its main states (for review).
  // #/_kit/dialog and #/_kit/sheet open that overlay on mount (motion checks).
  import { onMount } from 'svelte';
  import type { BoardEvent, Estimate, UsageState } from '../../../../shared/types.ts';
  import { route } from '../../lib/router.svelte.ts';
  import { app, toast, type LogLine } from '../../lib/store.svelte.ts';
  import { setTheme, theme as themeStore, type Theme } from '../../lib/prefs.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { pct } from '../../lib/format.ts';
  import Icon from '../../components/Icon.svelte';
  import Segmented from '../../components/Segmented.svelte';
  import Toggle from '../../components/Toggle.svelte';
  import LaneChip from '../../components/LaneChip.svelte';
  import EstimateBar from '../../components/EstimateBar.svelte';
  import UsageDial from '../../components/UsageDial.svelte';
  import EventRow from '../../components/EventRow.svelte';
  import SvgDefs from '../SvgDefs.svelte';
  import TooltipLayer from '../TooltipLayer.svelte';
  import Panel from '../Panel.svelte';
  import PanelHeader from '../PanelHeader.svelte';
  import PageHeader from '../PageHeader.svelte';
  import SectionHeading from '../SectionHeading.svelte';
  import Gauge from '../Gauge.svelte';
  import Meter from '../Meter.svelte';
  import Slider from '../Slider.svelte';
  import Spinner from '../Spinner.svelte';
  import StatusDot, { type Tone } from '../StatusDot.svelte';
  import StatusBadge from '../StatusBadge.svelte';
  import Field from '../Field.svelte';
  import Select from '../Select.svelte';
  import Dialog from '../Dialog.svelte';
  import Popover from '../Popover.svelte';
  import Menu, { type MenuItem } from '../Menu.svelte';
  import Skeleton from '../Skeleton.svelte';
  import RouteSkeleton from '../RouteSkeleton.svelte';
  import EmptyState from '../EmptyState.svelte';
  import ErrorState from '../ErrorState.svelte';
  import NumberTicker from '../NumberTicker.svelte';
  import Stat from '../Stat.svelte';
  import Tabs from '../Tabs.svelte';
  import SaveBar from '../SaveBar.svelte';
  import CopyButton from '../CopyButton.svelte';
  import Kbd from '../Kbd.svelte';
  import LogView from '../LogView.svelte';
  import BrandMark from '../BrandMark.svelte';

  const theme = $derived(themeStore.pref);
  let seg = $state<'window' | 'week'>('window');
  let segSm = $state<'low' | 'balanced' | 'max'>('balanced');
  let on = $state(true);
  let off = $state(false);
  let budget = $state(60);
  let plain = $state(30);
  let dial = $state(0.5);
  let tab = $state('usage');
  let pressed = $state<string[]>(['blocked']);
  let dialogOpen = $state(false);
  let sheetOpen = $state(false);
  let confirmOpen = $state(false);
  let menuOpen = $state(false);
  let menuAnchor = $state<HTMLButtonElement>();
  let picked = $state('balanced');
  let dirty = $state(false);
  let saving = $state(false);
  let ticker = $state(42);
  let pingAt = $state(0);
  let loadingBtn = $state(true);

  onMount(() => {
    if (route.parts[1] === 'dialog') dialogOpen = true;
    if (route.parts[1] === 'sheet') sheetOpen = true;
    if (route.parts[1] === 'menu') menuOpen = true;
  });

  const tones: Tone[] = ['off', 'idle', 'waiting', 'working', 'pausing', 'critical', 'neutral', 'usage'];
  const lanes = ['Icebox', 'Backlog', 'This week', 'Doing', 'Testing', 'Blocked', 'Done', null];

  const usage: UsageState = {
    window: { usedPct: 38, resetsAt: Date.now() + 2 * 3600e3 },
    week: { usedPct: 31, resetsAt: Date.now() + 3 * 86400e3 },
    source: 'server',
    spentUsd: null,
    calibrated: true,
    updatedAt: Date.now() - 120e3,
    rateLimitedUntil: null,
    weeklyCapHit: false,
  };
  const apiUsage: UsageState = { ...usage, source: 'api', spentUsd: { window: 1.2, week: 9.4 } };
  const est: Estimate = {
    units: { lo: 0.4, mid: 0.7, hi: 1.1 },
    window: { lo: 4, mid: 6, hi: 9 },
    week: { lo: 0.5, mid: 0.8, hi: 1.2 },
    basis: 'model',
    samples: 23,
    calibrated: true,
  };
  const prior: Estimate = { ...est, basis: 'prior', samples: 0, calibrated: false };

  const ev = (over: Partial<BoardEvent>): BoardEvent => ({
    id: 1,
    ts: Date.now() - 6 * 60e3,
    projectId: 1,
    projectName: 'clauto-web',
    cardId: 'a1',
    title: 'Paginate the run history endpoint',
    fromLane: 'Doing',
    toLane: 'Testing',
    actor: 'ai',
    note: 'Tests pass; added a cursor param and kept the old limit for compatibility.',
    usagePct: 4.2,
    model: 'opus',
    effort: 'high',
    split: [
      { model: 'claude-opus-5-5', pct: 91.4 },
      { model: 'claude-haiku-4-5-20251001', pct: 8.6 },
    ],
    ...over,
  });

  let log = $state<LogLine[]>([
    { line: 'Reading src/server/history.ts', kind: 'tool' },
    { line: 'Planning the change: add a cursor to /api/history and keep limit working.', kind: 'text' },
    { line: 'Edit server/src/app.ts (+18 −4)', kind: 'tool' },
    { line: 'npm test — 42 passed', kind: 'info' },
    { line: 'warning: 1 flaky test retried', kind: 'error' },
  ]);
  function addLine() {
    log.push({ line: `Step ${log.length + 1}: still working…`, kind: log.length % 2 ? 'tool' : 'text' });
  }

  const menuItems = $derived<MenuItem[]>([
    { id: 'low', label: 'Low', icon: 'bolt', meta: 'Alt 1', checked: picked === 'low' },
    { id: 'balanced', label: 'Balanced', icon: 'sliders', meta: 'Alt 2', checked: picked === 'balanced' },
    { id: 'max', label: 'Max', icon: 'sparkle', meta: 'Alt 3', checked: picked === 'max' },
    { id: 'off', label: 'Disabled item', icon: 'lock', disabled: true, checked: false },
    { id: 'stop', label: 'Stop running task…', icon: 'stop', danger: true, separator: true, checked: false },
  ]);

  function save() {
    saving = true;
    setTimeout(() => {
      saving = false;
      dirty = false;
      toast('info', 'Saved', 'Settings updated.');
    }, 900);
  }
</script>

<SvgDefs />
<TooltipLayer />

<div class="kit">
  <PageHeader title="UI kit" subtitle="Every primitive and shared component in its main states. Hidden route, for review only.">
    {#snippet actions()}
      <Segmented
        label="Theme"
        size="sm"
        options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const}
        value={theme}
        onchange={(t) => setTheme(t)}
      />
    {/snippet}
  </PageHeader>

  <div class="grid">
    <!-- Buttons -->
    <Panel labelledby="k-btn" class="wide">
      <PanelHeader id="k-btn" title="Buttons" icon="bolt">
        {#snippet meta()}<span>pills · md 36 · sm 30 · lg 44 (touch 44 · 40)</span>{/snippet}
      </PanelHeader>
      <div class="rowwrap">
        <button class="btn btn-primary"><Icon name="send" size={16} />Send <Kbd keys={['mod', 'enter']} /></button>
        <button class="btn btn-secondary">Secondary</button>
        <button class="btn btn-ghost">Ghost</button>
        <button class="btn btn-danger"><Icon name="stop" size={16} />Stop</button>
        <button class="btn btn-danger-solid">Delete project</button>
        <a class="link link-nav" href="#/_kit">Open history</a>
      </div>
      <div class="rowwrap">
        <button class="btn btn-primary btn-sm">Small primary</button>
        <button class="btn btn-sm">Small</button>
        <button class="btn btn-ghost btn-sm">Small ghost</button>
        <button class="btn btn-primary btn-lg"><Icon name="play" size={16} fill />Start autopilot</button>
        <button class="btn btn-lg">Large</button>
      </div>
      <div class="rowwrap">
        <button class="btn btn-ghost btn-icon" aria-label="Refresh usage" use:tooltip={'Refresh usage'}><Icon name="refresh" size={18} /></button>
        <button class="btn btn-icon" aria-label="Settings" use:tooltip={'Settings'}><Icon name="settings" size={18} /></button>
        <button class="btn btn-ghost btn-icon btn-sm" aria-label="More" use:tooltip={'More'}><Icon name="more" size={18} /></button>
        <button class="btn btn-primary" disabled>Disabled</button>
        <button class="btn" disabled>Disabled</button>
        <button class="btn btn-primary" aria-busy={loadingBtn} onclick={() => (loadingBtn = !loadingBtn)}>
          {#if loadingBtn}<Spinner size={16} />{:else}<Icon name="git-merge" size={16} />{/if}Merge &amp; push
        </button>
        <button class="btn" aria-busy="true"><Spinner size={16} />Saving</button>
      </div>
    </Panel>

    <!-- Inputs -->
    <Panel labelledby="k-in">
      <PanelHeader id="k-in" title="Inputs & fields" icon="pencil" />
      <div class="stack">
        <Field label="Project name" hint="Shown in the Projects list and in notifications." for="k-name">
          <input id="k-name" class="input" placeholder="clauto-web" />
        </Field>
        <Field label="Repository path" for="k-path" error="This folder isn't a git repository.">
          <input id="k-path" class="input input-mono" value="~/code/not-a-repo" />
        </Field>
        <div class="two">
          <Field label="Window budget" for="k-usd">
            <div class="input-group"><span class="input-adorn">$</span><input id="k-usd" class="input tabular" value="12" /></div>
          </Field>
          <Field label="Weekly cap" for="k-pct">
            <div class="input-group"><input id="k-pct" class="input tabular" value="80" /><span class="input-adorn">%</span></div>
          </Field>
        </div>
        <Field label="Default model" for="k-sel">
          <Select id="k-sel" label="Default model" value="Sonnet" options={['Sonnet', 'Opus', 'Haiku'].map((value) => ({value, label: value}))} />
        </Field>
        <Field label="Prompt" for="k-ta" hint="⌘/Ctrl+Enter sends.">
          <textarea id="k-ta" class="input t-body-lg" placeholder="Ask Claude to do something in this project…"></textarea>
        </Field>
        <input class="input" disabled value="Disabled input" aria-label="Disabled input" />
      </div>
    </Panel>

    <!-- Row fields -->
    <Panel labelledby="k-rowf">
      <PanelHeader id="k-rowf" title="Form rows" icon="sliders" />
      <Field layout="row" label="Branch" hint="Clauto pushes task branches here." for="k-br">
        <input id="k-br" class="input input-mono" value="main" />
      </Field>
      <Field layout="row" label="Autopilot budget" hint="% of each 5-hour window autopilot may use." for="k-sl">
        <Slider id="k-sl" label="Autopilot budget" kind="limit" bind:value={budget} current={42} valueText={(v) => `${v}% of each 5-hour window`} />
      </Field>
      <Field layout="row" label="Plain slider" for="k-sl2">
        <Slider id="k-sl2" label="Plain slider" bind:value={plain} />
      </Field>
      <Toggle bind:checked={on} label="Auto-Done when tests pass" hint="Otherwise cards stop in Testing for you to review." />
      <Toggle bind:checked={off} label="Allow pushing task branches" />
      <Toggle checked={false} label="Start on boot (disabled)" hint="Needs the service installed." disabled />
      <div class="rowwrap"><span class="t-small text-ink-2">Bare switch</span><Toggle bind:checked={on} label="Enabled" bare /></div>
    </Panel>

    <!-- Chips -->
    <Panel labelledby="k-chip">
      <PanelHeader id="k-chip" title="Chips, tags, badges, lanes" icon="board" />
      <div class="rowwrap">
        {#each ['doing', 'testing', 'blocked', 'done'] as c (c)}
          <button class="chip" aria-pressed={pressed.includes(c)} onclick={() => (pressed = pressed.includes(c) ? pressed.filter((x) => x !== c) : [...pressed, c])}>{c}</button>
        {/each}
      </div>
      <div class="rowwrap">
        <span class="tag">main</span>
        <span class="tag"><Icon name="lock-open" size={12} />push allowed</span>
        <span class="tag tag-usage">working</span>
        <span class="tag tag-good">tests pass</span>
        <span class="tag tag-warning">paused</span>
        <span class="tag tag-critical">⊘ 2 blocked</span>
        <span class="badge">3</span>
        <span class="badge badge-usage">12</span>
        <span class="badge badge-critical">1</span>
        <span class="badge badge-muted">99+</span>
      </div>
      <div class="rowwrap">
        {#each lanes as l (l)}<LaneChip lane={l} />{/each}
      </div>
      <SectionHeading title="Segmented" />
      <div class="rowwrap">
        <Segmented label="Usage period" options={[['window', '5-hour'], ['week', 'Week']] as const} bind:value={seg} />
        <Segmented label="Preset" size="sm" options={[['low', 'Low'], ['balanced', 'Balanced'], ['max', 'Max']] as const} bind:value={segSm} />
      </div>
      <SectionHeading title="Keys" />
      <div class="rowwrap t-small text-ink-2">
        <span>Palette <Kbd keys={['mod', 'k']} /></span>
        <span>Prompt <Kbd keys={['/']} /></span>
        <span>Shortcuts <Kbd keys={['?']} /></span>
        <span>Go to history <Kbd keys={['g', 'h']} /></span>
      </div>
    </Panel>

    <!-- Gauges -->
    <Panel labelledby="k-g" class="wide">
      <PanelHeader id="k-g" title="Gauges" eyebrow />
      <div class="gauges">
        <figure><Gauge size="lg" value={42} limit={60} limitLabel="autopilot budget" label="5-hour window" /><figcaption>lg · 42 of 60</figcaption></figure>
        <figure><Gauge size="lg" value={72} limit={60} limitLabel="autopilot budget" label="5-hour window" /><figcaption>lg · over limit</figcaption></figure>
        <figure><Gauge size="md" value={31} limit={80} label="week" estimate={{ lo: 4, hi: 9 }} /><figcaption>md · estimate ghost</figcaption></figure>
        <figure><Gauge size="md" value={null} limit={60} label="5-hour window" /><figcaption>md · no data</figcaption></figure>
        <figure><Gauge size="sm" value={ticker} limit={60} label="window" /><figcaption>sm</figcaption></figure>
        <figure>
          <span class="mini"><Gauge size="xs" value={42} limit={60} label="5-hour window" /><span class="tabular">5h 42%</span></span>
          <span class="mini"><Gauge size="xs" value={88} limit={80} label="week" /><span class="tabular">Wk 88%</span></span>
          <figcaption>xs · MiniGauge</figcaption>
        </figure>
      </div>
      <SectionHeading title="Meters" />
      <div class="meters">
        <div class="mrow"><span class="t-caption text-ink-3">xs</span><div class="mini-meter"><Meter size="xs" value={42} limit={60} label="5-hour window" /></div><span class="t-caption tabular">5h 42%</span></div>
        <div class="mrow"><span class="t-caption text-ink-3">sm</span><Meter size="sm" value={31} limit={80} label="week" /></div>
        <div class="mrow"><span class="t-caption text-ink-3">md</span><Meter size="md" value={ticker} limit={60} label="window" /></div>
        <div class="mrow"><span class="t-caption text-ink-3">est</span><Meter size="lg" value={38} limit={60} estimate={{ lo: 4, hi: 9 }} label="window" /></div>
        <div class="mrow"><span class="t-caption text-ink-3">actual</span><Meter size="lg" value={38} limit={60} actual={6.5} label="window" /></div>
        <div class="mrow"><span class="t-caption text-ink-3">null</span><Meter size="md" value={null} label="window" /></div>
      </div>
      <div class="rowwrap">
        <button class="btn btn-sm" onclick={() => (ticker = Math.round(Math.random() * 100))}>Randomise value</button>
        <span class="t-small text-ink-2">NumberTicker: <strong class="t-num-md"><NumberTicker value={ticker} /></strong></span>
      </div>
    </Panel>

    <!-- Status -->
    <Panel labelledby="k-st">
      <PanelHeader id="k-st" title="Status" icon="activity">
        {#snippet actions()}
          <button class="btn btn-ghost btn-sm" onclick={() => (pingAt = Date.now())}>Ping</button>
        {/snippet}
      </PanelHeader>
      <div class="rowwrap">
        {#each [12, 14, 16, 20, 28] as s (s)}<Spinner size={s} />{/each}
        <Spinner size={16} label="Loading" />
      </div>
      <div class="dots">
        {#each tones as t (t)}
          <span class="dotcell"><StatusDot tone={t} ping={pingAt} />{t}</span>
        {/each}
        <span class="dotcell"><StatusDot tone="idle" size="sm" ping={pingAt} />sm</span>
        <span class="dotcell"><StatusDot tone="idle" size="lg" ping={pingAt} />lg</span>
      </div>
      <div class="rowwrap">
        {#each ['running', 'done', 'error', 'killed', 'idle', 'waiting', 'pausing', 'off'] as s (s)}<StatusBadge status={s} />{/each}
      </div>
      <SectionHeading title="Stats" />
      <div class="stats">
        <Stat label="Tasks this week" value={ticker} format={(n) => Math.round(n).toString()} hint="+3 vs last week" />
        <Stat label="Avg. per task" value="4.2%" hint="of a 5h window" />
        <Stat label="Estimate accuracy" value={null} hint="needs 5 runs" />
      </div>
    </Panel>

    <!-- Panels -->
    <Panel labelledby="k-p">
      <PanelHeader id="k-p" title="Panels" icon="table">
        {#snippet meta()}<span class="tag">3 zones</span>{/snippet}
        {#snippet actions()}
          <button class="btn btn-ghost btn-icon btn-sm" aria-label="Refresh" use:tooltip={'Refresh'}><Icon name="refresh" size={16} /></button>
          <button class="btn btn-ghost btn-sm">Details</button>
        {/snippet}
      </PanelHeader>
      <div class="panel-zone"><p class="t-small text-ink-2">A panel zone. Zones are divided by a full-bleed hairline.</p></div>
      <div class="panel-zone">
        <SectionHeading title="Today" count={11}>
          {#snippet right()}<a class="link t-small" href="#/_kit">View all</a>{/snippet}
        </SectionHeading>
        <div class="stack-s">
          <Panel tone="sunken"><p class="t-small">Sunken well: current task, log, callouts.</p></Panel>
          <Panel tone="alert-warning" padding="compact"><p class="t-small"><strong>Weekly cap reached.</strong> Autopilot resumes after the reset.</p></Panel>
          <Panel tone="alert-critical" padding="compact"><p class="t-small"><strong>Board not found.</strong> Check the project's board path.</p></Panel>
        </div>
      </div>
    </Panel>

    <!-- Rows & table -->
    <Panel labelledby="k-rows" padding="none">
      <div class="pad"><PanelHeader id="k-rows" title="List rows & table" icon="runs" /></div>
      <div>
        <a class="row" href="#/_kit"><StatusDot tone="working" /><span><span class="row-title">Explain the estimator</span><span class="row-meta">run #41 · clauto-web · 2m</span></span><span class="tabular t-small">3.1%</span></a>
        <a class="row row-selected" href="#/_kit"><StatusDot tone="good" /><span><span class="row-title">Cache avatars on the profile page with a very long title that truncates</span><span class="row-meta">run #40 · done · 12m</span></span><span class="tabular t-small">5.4%</span></a>
        <a class="row" href="#/_kit"><StatusDot tone="critical" /><span><span class="row-title">Fix flaky login test</span><span class="row-meta">run #39 · error</span></span><span class="tabular t-small">0.8%</span></a>
      </div>
      <div class="tablewrap">
        <table class="table">
          <thead><tr><th>Lane</th><th class="num">Cards</th><th class="num">Usage</th></tr></thead>
          <tbody>
            <tr><td><LaneChip lane="Doing" /></td><td class="num">2</td><td class="num">8.4%</td></tr>
            <tr><td><LaneChip lane="Testing" /></td><td class="num">1</td><td class="num">3.1%</td></tr>
            <tr><td><LaneChip lane="Blocked" /></td><td class="num">1</td><td class="num">–</td></tr>
          </tbody>
        </table>
      </div>
    </Panel>

    <!-- States -->
    <Panel labelledby="k-states">
      <PanelHeader id="k-states" title="Empty, error, loading" icon="info" />
      <div class="two">
        <div class="well">
          <EmptyState icon="board" title="No card moves yet" description="Moves appear here as autopilot and you work the board." compact>
            {#snippet action()}<button class="btn btn-sm">Add project</button>{/snippet}
          </EmptyState>
        </div>
        <div class="well"><ErrorState description="The server didn't answer." compact onretry={() => toast('warn', 'Retrying…')} /></div>
      </div>
      <EmptyState icon="brand" title="Welcome to Clauto" description="Add a project to let autopilot work its board." />
      <div class="skels">
        <Skeleton w="60%" h={14} />
        <Skeleton w="40%" h={12} />
        <div class="rowwrap"><Skeleton w={84} h={84} r={999} /><Skeleton w={84} h={84} r={999} /><Skeleton h={36} r={10} /></div>
      </div>
    </Panel>

    <Panel labelledby="k-rs">
      <PanelHeader id="k-rs" title="Route skeleton · runs" icon="runs" />
      <RouteSkeleton route="runs" />
    </Panel>

    <!-- Tabs, copy, log -->
    <Panel labelledby="k-log" class="wide">
      <PanelHeader id="k-log" title="Log view" icon="runs">
        {#snippet actions()}
          <button class="btn btn-ghost btn-sm" onclick={addLine}><Icon name="plus" size={16} />Add line</button>
          <CopyButton text="npm test -- --run" label="Copy command" />
        {/snippet}
      </PanelHeader>
      <Tabs
        id="k-tabs"
        label="Insights"
        bind:value={tab}
        items={[
          { id: 'usage', label: 'Usage', meta: '3.4%' },
          { id: 'tasks', label: 'Tasks', meta: '12' },
          { id: 'accuracy', label: 'Estimates', meta: '84%' },
        ]}
      />
      <div role="tabpanel" id="k-tabs-panel-{tab}" aria-labelledby="k-tabs-tab-{tab}" class="tabpanel">
        <LogView lines={log} running maxHeight="220px" />
      </div>
      <div class="two">
        <LogView lines={log.slice(0, 2)} resultText="Done. The endpoint now takes ?cursor= and returns nextCursor." maxHeight="200px" />
        <LogView lines={[]} empty="No output yet." />
      </div>
    </Panel>

    <!-- Composer pieces -->
    <Panel labelledby="k-est">
      <PanelHeader id="k-est" title="EstimateBar" icon="chart" />
      <div class="stack">
        <EstimateBar estimate={null} {usage} />
        <EstimateBar estimate={prior} {usage} />
        <EstimateBar estimate={est} {usage} budget={60} />
        <EstimateBar estimate={est} usage={apiUsage} budget={60} />
        <EstimateBar estimate={est} {usage} actual={6.5} budget={60} />
        <EstimateBar estimate={est} {usage} actual={12.4} budget={60} />
        <EstimateBar estimate={null} usage={undefined} budget={null} />
      </div>
    </Panel>

    <Panel labelledby="k-dial">
      <PanelHeader id="k-dial" title="UsageDial" icon="sliders">
        {#snippet meta()}<span class="tabular">{Math.round(dial * 100)}%</span>{/snippet}
      </PanelHeader>
      <div class="center"><UsageDial bind:value={dial} caption="sonnet" sub="medium effort · manual" /></div>
      <SectionHeading title="Events" />
      <div class="events">
        <EventRow event={ev({})} fresh />
        <EventRow event={ev({ id: 2, actor: 'user', fromLane: null, toLane: 'This week', title: 'Show a toast when the push fails', note: null, usagePct: null, model: null, effort: null, split: null })} />
        <EventRow event={ev({ id: 3, fromLane: 'Testing', toLane: 'Blocked', title: 'A very long card title that keeps going so it has to truncate somewhere sensible' })} compact />
      </div>
      {#if app.recentEvents.length}
        <p class="t-caption text-ink-3">app.recentEvents: {app.recentEvents.length} (live)</p>
      {/if}
    </Panel>

    <!-- Overlays -->
    <Panel labelledby="k-ov" class="wide">
      <PanelHeader id="k-ov" title="Overlays & feedback" icon="bell" />
      <div class="rowwrap">
        <button class="btn" onclick={() => (dialogOpen = true)}>Open dialog</button>
        <button class="btn" onclick={() => (sheetOpen = true)}>Open sheet</button>
        <button class="btn btn-danger" onclick={() => (confirmOpen = true)}>Confirm…</button>
        <button class="btn" bind:this={menuAnchor} aria-haspopup="menu" aria-expanded={menuOpen} onclick={() => (menuOpen = !menuOpen)}>
          <Icon name="sliders" size={16} />Menu: {picked}<Icon name="down" size={14} />
        </button>
        <button class="btn btn-ghost" onclick={() => toast('info', 'Autopilot started', 'Taking the top card of This week when the budget allows.')}>Info toast</button>
        <button class="btn btn-ghost" onclick={() => toast('warn', 'Weekly cap reached', 'Autopilot waits for the reset.')}>Warn toast</button>
        <button class="btn btn-ghost" onclick={() => toast('error', 'Could not push', 'remote: Permission to repo denied to clauto-bot.')}>Error toast</button>
        <button class="btn btn-ghost" onclick={() => toast('info', 'Demo app paused', '', { action: { label: 'Undo', run: () => void toast('info', 'Undone') } })}>Toast with action</button>
        <button class="btn btn-ghost" onclick={() => (dirty = true)}>Show SaveBar</button>
      </div>
      <SaveBar visible={dirty} count={2} {saving} onsave={save} ondiscard={() => (dirty = false)} />
    </Panel>
  </div>
</div>

<Dialog bind:open={dialogOpen} title="Review & push" description="Merge finished task branches into main and push." size="md">
  <p class="t-small text-ink-2">Dialogs use the native &lt;dialog&gt; with showModal(): focus is trapped, Esc closes, focus returns to the trigger. Below 768px this becomes a bottom sheet.</p>
  <div class="stack mt">
    <Field label="Commit message" for="k-dlg-in"><input id="k-dlg-in" class="input" value="Merge clauto/42-paginate" /></Field>
    <Toggle checked label="Delete merged branches" />
  </div>
  {#snippet footer()}
    <button class="btn btn-ghost" onclick={() => (dialogOpen = false)}>Cancel</button>
    <button class="btn btn-primary" onclick={() => (dialogOpen = false)}><Icon name="git-merge" size={16} />Merge &amp; push</button>
  {/snippet}
</Dialog>

<Dialog bind:open={sheetOpen} title="Model" description="How much usage this prompt may spend." sheet="always">
  <div class="center"><UsageDial bind:value={dial} caption="opus" sub="high effort" size={200} /></div>
  {#snippet footer()}
    <button class="btn btn-primary" onclick={() => (sheetOpen = false)}>Done</button>
  {/snippet}
</Dialog>

<Dialog bind:open={confirmOpen} title="Stop the running task?" description="Its changes stay on the task branch." size="sm" sheet="never">
  <p class="t-small text-ink-2">Autopilot pauses after stopping.</p>
  {#snippet footer()}
    <button class="btn btn-ghost" onclick={() => (confirmOpen = false)}>Keep running</button>
    <button class="btn btn-danger-solid" onclick={() => (confirmOpen = false)}>Stop task</button>
  {/snippet}
</Dialog>

<Popover bind:open={menuOpen} anchor={menuAnchor} sheetOnPhone title="Usage preset" label="Usage preset">
  <Menu
    label="Usage preset"
    items={menuItems}
    onselect={(i) => {
      if (i.id === 'stop') toast('warn', 'Would stop the task');
      else picked = i.id;
      menuOpen = false;
    }}
  />
</Popover>

<p class="foot t-caption text-ink-3">Ticker {pct(ticker)} · theme {theme}</p>

<style>
  .kit {
    max-width: var(--page-wide);
    margin: 0 auto;
  }
  .grid {
    display: grid;
    gap: 12px;
  }
  @media (min-width: 1024px) {
    .grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
    }
    .grid > :global(.wide) {
      grid-column: 1 / -1;
    }
  }
  .rowwrap {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
  }
  .rowwrap:last-child {
    margin-bottom: 0;
  }
  .stack {
    display: grid;
    gap: 16px;
  }
  .stack-s {
    display: grid;
    gap: 10px;
  }
  .two {
    display: grid;
    gap: 12px;
  }
  @media (min-width: 640px) {
    .two {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .gauges {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 20px 28px;
  }
  figure {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    margin: 0;
  }
  figcaption {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .mini {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
  }
  .meters {
    display: grid;
    gap: 14px;
    margin-bottom: 16px;
  }
  .mrow {
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
  }
  .mini-meter {
    width: 40px;
  }
  .dots {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
    gap: 10px;
    margin-bottom: 12px;
  }
  .dotcell {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
  }
  .pad {
    padding: 20px 20px 0;
  }
  .tablewrap {
    margin: 12px 0 0;
    border-top: 1px solid var(--line-subtle);
    overflow-x: auto;
  }
  .well {
    padding: 4px;
  }
  .skels {
    display: grid;
    gap: 8px;
  }
  .tabpanel {
    margin: 12px 0;
  }
  .center {
    display: flex;
    justify-content: center;
  }
  .events {
    display: grid;
    gap: 14px;
  }
  .mt {
    margin-top: 16px;
  }
  .foot {
    margin-top: 16px;
    text-align: center;
  }
  @media (max-width: 767.98px) {
    .pad {
      padding: 16px 16px 0;
    }
    .stats {
      grid-template-columns: 1fr 1fr;
    }
  }
</style>
