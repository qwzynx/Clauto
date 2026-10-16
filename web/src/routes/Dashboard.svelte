<script lang="ts" module>
  // The entrance stagger runs on the first paint of the session only.
  let introduced = false;
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { app } from '../lib/store.svelte.ts';
  import OnboardingCallout from '../components/OnboardingCallout.svelte';
  import NowPanel from '../components/now/NowPanel.svelte';
  import Composer from '../components/composer/Composer.svelte';
  import ActivityPanel from '../components/ActivityPanel.svelte';
  import InsightsPanel from '../components/InsightsPanel.svelte';
  import Icon from '../components/Icon.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import Toggle from '../components/Toggle.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { persisted } from '../lib/prefs.svelte.ts';
  import { media } from '../lib/media.svelte.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { pending, setDesktopWidget } from '../lib/actions.ts';

  const workspaceTab = persisted<string>('clauto.dashboard-panel', 'insights');

  const s = $derived(app.state!);
  const intro = !introduced;
  onMount(() => {
    introduced = true;
  });
  const i = (n: number) => (intro ? `--i: ${n}` : undefined);
  const rise = intro ? 'rise' : '';

  // The desktop widget runs on the computer Clauto runs on, so the switch isn't offered on a phone.
  const widget = $derived(s.widget);
  const widgetTip = $derived(
    widget.state === 'error'
      ? (widget.error ?? 'The desktop widget stopped')
      : widget.state === 'installing'
        ? 'Installing the desktop widget: a one-time download of about 100 MB'
        : 'A small always-on-top circle at the side of your screen: how much of the 5-hour limit is used, on average. Click it for every provider\'s 5-hour and weekly use.',
  );
  // A failed switch goes back to what the server has: remount it after every request.
  let widgetSync = $state(0);
  async function toggleWidget(on: boolean) {
    await setDesktopWidget(on);
    widgetSync++;
  }
</script>

<div class="dash">
  <header class="dash-heading">
    <div><div class="eyebrow">YOUR WORKSPACE, IN SYNC</div><h1 tabindex="-1">Overview<span class="title-dot">.</span></h1></div>
    <div class="dash-stats">
      <a href="#/history?view=runs"><Icon name="runs" size={15} /><strong>{s.stats.runsToday}</strong><span>runs today</span></a>
      <span class="stat-divider"></span>
      <a href="#/history"><Icon name="circle-check" size={15} /><strong>{s.stats.tasksThisWeek}</strong><span>cards this week</span></a>
      {#if !media.phone}
        <span class="stat-divider"></span>
        <span class="widget-switch" class:failed={widget.state === 'error'} use:tooltip={widgetTip}>
          {#if widget.state === 'installing' || widget.state === 'starting'}<Spinner size={14} />{:else if widget.state === 'error'}<Icon name="alert" size={15} />{:else}<Icon name="clock" size={15} />{/if}
          <!-- As wide as its longest wording, so the counts beside it stay put while it installs. -->
          <span class="wlabel" data-label="Installing widget…"><span>{widget.state === 'installing' ? 'Installing widget…' : 'Desktop widget'}</span></span>
          {#key widgetSync}<Toggle bare label="Desktop widget" checked={s.settings.desktopWidget} disabled={pending.widget} onchange={toggleWidget} />{/key}
        </span>
      {/if}
    </div>
  </header>
  <!-- The first-run checklist: it decides for itself whether to show (until dismissed or every step is done). -->
  <OnboardingCallout {s} class="full {rise}" style={i(0)} />
  <NowPanel {s} class="full {rise}" style={i(1)} />
  <Composer {s} class="prompt {rise}" style={i(2)} />
  <section class="workspace-panel panel {rise}" style={i(3)} aria-label="Workspace insights and activity">
    <Tabs items={[{ id: 'insights', label: 'Insights' }, { id: 'activity', label: 'Activity', meta: String(app.recentEvents.length) }]} bind:value={workspaceTab.value} label="Workspace panel" id="workspace" />
    <!-- Both stay mounted in one box: Insights sets its height and Activity fills it (scrolling if it has more), so
         switching tabs cross-fades in place and never changes the panel's height or the page's length. -->
    <div class="workspace-body">
      {#each ['insights', 'activity'] as id (id)}
        {@const on = workspaceTab.value === id}
        <div class="tab-pane {id}" class:on role="tabpanel" id="workspace-panel-{id}" aria-labelledby="workspace-tab-{id}" inert={!on} aria-hidden={!on}>
          {#if id === 'activity'}<ActivityPanel {s} />{:else}<InsightsPanel {s} />{/if}
        </div>
      {/each}
    </div>
  </section>
  <footer class="dash-footer"><span><span class="live-dot" class:offline={!app.connected}></span>{app.connected ? 'Live workspace' : 'Connecting to workspace'}</span><span>Made for the way you work <span class="footer-slash">/</span> <a href="#/settings">Customize <Icon name="arrow" size={12} /></a></span></footer>
</div>

<style>
  .dash {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    min-width: 0;
  }
  .dash > :global(*) {
    min-width: 0;
  }
  .dash-heading { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 0 2px 2px; }
  .eyebrow { font-size: calc(10px * var(--fs)); line-height: 13px; font-weight: 650; letter-spacing: .15em; color: var(--ink-3); }
  h1 { font-size: calc(26px * var(--fs)); font-weight: 620; line-height: 1.2; letter-spacing: -.045em; outline: none; }
  .title-dot { display: inline-block; color: var(--usage); animation: pop-in 520ms var(--ease-spring) 180ms backwards; }
  .dash-stats, .dash-stats a { display: flex; align-items: center; gap: 8px; }
  .dash-stats { gap: 18px; font-size: calc(12px * var(--fs)); color: var(--ink-3); }
  .dash-stats a { margin: -4px -8px; padding: 4px 8px; border-radius: var(--r-md); transition: color var(--dur-2), background-color var(--dur-2); }
  .dash-stats strong { color: var(--ink-1); font-size: calc(18px * var(--fs)); font-weight: 600; transition: color var(--dur-2); }
  .dash-stats a:hover { color: var(--usage-ink); background: var(--hover); }
  .dash-stats a:hover strong { color: var(--usage-ink); }
  .stat-divider { height: 24px; width: 1px; background: var(--line); }
  .widget-switch { display: flex; align-items: center; gap: 8px; }
  .widget-switch.failed { color: var(--warning-ink); }
  .wlabel { display: inline-grid; justify-items: end; }
  .wlabel > span, .wlabel::after { grid-area: 1 / 1; }
  .wlabel::after { content: attr(data-label); height: 0; overflow: hidden; visibility: hidden; }
  .workspace-panel { min-height: 254px; display: flex; flex-direction: column; padding: 8px 16px 12px; }
  .workspace-body { position: relative; flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; }
  .tab-pane { flex: 1; min-height: 0; min-width: 0; transition: opacity var(--dur-3) var(--ease-out), visibility 0s; }
  .tab-pane:not(.on) { opacity: 0; visibility: hidden; transition: opacity var(--dur-2) var(--ease-out), visibility 0s var(--dur-2); }
  .tab-pane.activity { position: absolute; inset: 0; overflow: auto; overscroll-behavior: contain; }
  .workspace-body :global(.panel) { padding: 0; background: none; border: 0; box-shadow: none; border-radius: 0; }
  .workspace-body :global(.activity-panel) { padding-top: 12px; }
  .dash-footer { grid-column: 1 / -1; display: flex; justify-content: space-between; gap: 12px; font-size: calc(11px * var(--fs)); color: var(--ink-3); padding: 0 2px; }
  .dash-footer > span, .dash-footer a { display: inline-flex; align-items: center; gap: 6px; }
  .dash-footer a { transition: color var(--dur-2); }
  .dash-footer a:hover { color: var(--usage-ink); }
  .live-dot { position: relative; width: 6px; height: 6px; border-radius: 50%; background: var(--good); box-shadow: 0 0 0 3px var(--good-wash); }
  /* A slow breath while the workspace is live. */
  .live-dot:not(.offline)::after { content: ''; position: absolute; inset: 0; border-radius: inherit; background: var(--good); animation: live-breathe 2.8s var(--ease-in-out) infinite; }
  @keyframes live-breathe { 0% { transform: scale(1); opacity: .55; } 70%, 100% { transform: scale(2.6); opacity: 0; } }
  .live-dot.offline { background: var(--warning); box-shadow: 0 0 0 3px var(--warning-wash); }
  .footer-slash { color: var(--line-strong); margin-inline: 4px; }
  @media (min-width: 1024px) {
    .dash {
      grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
      align-content: start;
    }
    .dash > :global(.full) {
      grid-column: 1 / -1;
    }
    .dash > :global(.prompt), .workspace-panel { min-height: 254px; }
  }
  @media (min-width: 1024px) and (min-height: 850px) {
    .dash > :global(.prompt), .workspace-panel { min-height: clamp(310px, 39dvh, 440px); }
  }
  /* Phone: each count stands over its name, right-aligned against the title. */
  @media (max-width: 767px) {
    .dash-heading { align-items: flex-end; }
    .dash-stats { gap: 6px; }
    .dash-stats a { flex-direction: column; align-items: flex-end; gap: 0; margin: -4px -6px; padding: 4px 6px; }
    .dash-stats a :global(svg), .stat-divider { display: none; }
    .dash-stats strong { font-size: calc(19px * var(--fs)); line-height: calc(22px * var(--fs)); }
    .dash-stats span { font-size: calc(11px * var(--fs)); line-height: calc(14px * var(--fs)); white-space: nowrap; }
    .eyebrow { font-size: calc(9px * var(--fs)); }
    h1 { font-size: calc(26px * var(--fs)); }
    .dash-footer > span:last-child { display: none; }
  }
</style>
