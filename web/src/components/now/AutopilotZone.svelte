<script lang="ts">
  import { tick } from 'svelte';
  import { PROVIDER_SHORT, type AppState, type AutopilotMode, type Project } from '../../../../shared/types.ts';
  import PanelHeader from '../../ui/PanelHeader.svelte';
  import StatusDot, { type Tone } from '../../ui/StatusDot.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import Icon from '../Icon.svelte';
  import AutopilotDial from '../AutopilotDial.svelte';
  import AutopilotProvider from '../AutopilotProvider.svelte';
  import LaneTable from './LaneTable.svelte';
  import Popover from '../../ui/Popover.svelte';
  import ShipDialog from '../ShipDialog.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { autopilot, pending } from '../../lib/actions.ts';
  import { media } from '../../lib/media.svelte.ts';
  import { tooltip } from '../../lib/tooltip.ts';
  import { countdown, elapsed } from '../../lib/format.ts';

  let { s }: { s: AppState } = $props();
  const ap = $derived(s.autopilot);
  const enabled = $derived(s.projects.filter((p) => p.enabled));
  const current = $derived(ap.current && ap.current.taskId ? ap.current : null);
  const currentProject = $derived(current ? s.projects.find((p) => p.id === current.projectId) : null);
  const working = $derived(ap.mode === 'working' || ap.mode === 'pausing');
  const stoppable = $derived(working || (ap.mode === 'paused' && !!current));

  const HEAD: Record<AutopilotMode, string> = { off: 'Off', idle: 'Idle', waiting: 'Waiting', working: 'Working', pausing: 'Finishing up', paused: 'Paused' };
  const TONE: Record<AutopilotMode, Tone> = { off: 'off', idle: 'idle', waiting: 'waiting', working: 'working', pausing: 'pausing', paused: 'warning' };
  const headline = $derived(HEAD[ap.mode]);
  const nextCheck = $derived(
    ap.nextWakeAt && (ap.mode === 'waiting' || ap.mode === 'idle') ? (ap.nextWakeAt <= app.now ? 'checking…' : `next in ${countdown(ap.nextWakeAt, app.now)}`) : '',
  );

  // Stop now: inline two-step confirm, reverts after 6s, Esc cancels, focus on Cancel.
  let confirming = $state(false);
  let primary = $state<HTMLButtonElement>();
  let cancelBtn = $state<HTMLButtonElement>();
  let revert: ReturnType<typeof setTimeout> | null = null;
  function ask() {
    confirming = true;
    if (revert) clearTimeout(revert);
    revert = setTimeout(() => cancel(false), 6000);
    tick().then(() => cancelBtn?.focus());
  }
  function cancel(refocus = true) {
    if (revert) clearTimeout(revert);
    revert = null;
    confirming = false;
    if (refocus) tick().then(() => primary?.focus());
  }
  async function stopNow() {
    if (revert) clearTimeout(revert);
    await autopilot('stop');
    confirming = false;
    tick().then(() => primary?.focus());
  }
  $effect(() => {
    if (!stoppable) confirming = false;
  });
  $effect(() => () => {
    if (revert) clearTimeout(revert);
  });

  let shipFor = $state<Project | null>(null);
  let projectsOpen = $state(false);
  let projectsAnchor = $state<HTMLButtonElement>();
  const readyCount = $derived(s.boards.filter((b) => enabled.some((p) => p.id === b.projectId)).reduce((n, b) => n + (b.ready ?? 0), 0));
  // The reason only when it says something the headline and task card don't.
  const reason = $derived(!current && ap.reason && !['stopped', 'starting'].includes(ap.reason) ? ap.reason : '');
</script>

<div class="az">
  <PanelHeader title="Autopilot" icon="sparkle">
    {#snippet actions()}
      {#if enabled.length}
        <button bind:this={projectsAnchor} type="button" class="btn btn-ghost btn-sm project-trigger" aria-expanded={projectsOpen} onclick={() => (projectsOpen = !projectsOpen)}>
          {#if readyCount}<span class="badge badge-usage">{readyCount} ready</span>{/if}
          {enabled.length} {enabled.length === 1 ? 'project' : 'projects'}<Icon name="chevron-down" size={12} />
        </button>
      {:else if !media.phone}
        <a href="#/projects" class="link link-nav plink">{enabled.length}/{s.projects.length} enabled</a>
      {/if}
    {/snippet}
  </PanelHeader>

  <div class="az-top">
    <div class="az-main">
      <div class="head">
        <div class="title">
          <StatusDot tone={TONE[ap.mode]} size="lg" ping={ap.mode} label="Autopilot {headline}" />
          {#key headline}<span class="headline xfade">{headline}</span>{/key}
          {#if nextCheck}<span class="next tabular">{nextCheck}</span>{/if}
        </div>
        <div class="ctl">
          {#if !ap.enabled}
            <button
              bind:this={primary}
              type="button"
              class="btn btn-primary btn-sm"
              disabled={enabled.length === 0}
              aria-busy={pending.autopilot === 'start' || undefined}
              onclick={() => autopilot('start')}
            >
              {#if pending.autopilot === 'start'}<Spinner size={16} />{:else}<Icon name="play" size={14} fill />{/if}
              {ap.mode === 'paused' ? 'Resume' : 'Start autopilot'}
            </button>
          {:else}
            <button bind:this={primary} type="button" class="btn btn-secondary btn-sm" aria-busy={pending.autopilot === 'pause' || undefined} onclick={() => autopilot('pause')}>
              {#if pending.autopilot === 'pause'}<Spinner size={16} />{:else}<Icon name="pause" size={14} />{/if} Pause
            </button>
          {/if}
          {#if stoppable && !confirming}
            <button type="button" class="btn btn-danger btn-sm" use:tooltip={working ? 'Kill the running task now' : 'Give up on the paused task'} onclick={ask}><Icon name="stop" size={13} /> Stop now</button>
          {/if}
        </div>
      </div>
      {#if enabled.length === 0 && s.projects.length > 0}
        <p class="hint"><a href="#/projects" class="link">Enable a project</a> to start.</p>
      {/if}
      <div class="prov"><AutopilotProvider /></div>
      {#if !current && !enabled.length}
        <div class="standby"><Icon name="board" size={20} /><div><strong>Your next idea starts here.</strong><a href={s.projects.length ? '#/projects' : '#/projects/new'} class="link">{s.projects.length ? 'Enable a project' : 'Connect your first project'} <Icon name="arrow" size={12} /></a></div></div>
      {/if}

      {#if confirming}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions (Esc cancels the confirm) -->
        <div class="confirm" role="alertdialog" aria-label="Stop the running task now?" tabindex="-1" onkeydown={(e) => e.key === 'Escape' && (e.stopPropagation(), cancel())}>
          <p>Stop now? The card goes to Blocked.</p>
          <div class="cbtns">
            <button type="button" class="btn btn-danger-solid btn-sm" aria-busy={pending.autopilot === 'stop' || undefined} onclick={stopNow}>Stop now</button>
            <button bind:this={cancelBtn} type="button" class="btn btn-ghost btn-sm" onclick={() => cancel()}>Cancel</button>
          </div>
        </div>
      {/if}

      {#if reason}<p class="reason">{reason}</p>{/if}

      {#if current}
        <div class="well task">
          {#if working}<span class="scan" aria-hidden="true"><span class="bar"></span></span>{/if}
          <div class="t-label step">
            <span class="ellip">{currentProject?.name ?? 'Task'}</span>
            <span aria-hidden="true">·</span>
            {#key current.step}<span class="ellip xfade">{current.step}</span>{/key}
          </div>
          <div class="ttl clamp-2" title={current.title}>{current.title}</div>
          <!-- What it runs on and why: the card's size, what was learned, the effort setting, the week's pace. -->
          {#if current.why || current.pick}<div class="pick" title={current.why ?? current.pick}>{current.why ?? current.pick}</div>{/if}
          <div class="tmeta tabular">{elapsed(current.startedAt, app.now)}{#if current.provider} · on {PROVIDER_SHORT[current.provider]}{/if}</div>
        </div>
      {/if}
    </div>
    <section class="az-effort" aria-labelledby="az-effort-h">
      <div class="eff-head">
        <h3 id="az-effort-h" class="t-label">Effort</h3>
        <span class="eff-note">from the next card</span>
      </div>
      <AutopilotDial size={156} />
    </section>
  </div>

  {#if media.phone && s.projects.length > 0}
    <a href="#/projects" class="link link-nav plink-b">{enabled.length}/{s.projects.length} enabled</a>
  {/if}
</div>

<Popover bind:open={projectsOpen} anchor={projectsAnchor} width={720} placement="bottom-end" sheetOnPhone title="Autopilot projects">
  <div class="project-detail"><PanelHeader title="Project queue">{#snippet actions()}<a href="#/projects" class="link">Manage projects</a>{/snippet}</PanelHeader>
    <LaneTable projects={enabled} boards={s.boards} onship={(p) => { projectsOpen = false; shipFor = p; }} />
  </div>
</Popover>

{#if shipFor}<ShipDialog project={shipFor} onclose={() => (shipFor = null)} />{/if}

<style>
  .az {
    min-width: 0;
    container-type: inline-size;
  }
  /* Status and controls, then effort: side by side once the zone is wide enough, stacked below that. */
  .az-top {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .az-main {
    min-width: 0;
  }
  .az-effort {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--line-subtle);
  }
  .eff-head {
    display: flex;
    align-self: stretch;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 14px;
  }
  .eff-head .t-label {
    color: var(--ink-3);
  }
  .eff-note {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  @container (min-width: 390px) {
    .az-top {
      grid-template-columns: minmax(0, 1fr) 190px;
    }
    .az-main {
      padding-right: 16px;
    }
    .az-effort {
      margin-top: 0;
      padding: 0 0 0 16px;
      border-top: 0;
      border-left: 1px solid var(--line-subtle);
    }
  }
  .plink {
    margin-right: 6px;
    font-size: calc(13px * var(--fs, 1));
  }
  .plink-b {
    display: inline-block;
    margin-top: 10px;
    font-size: calc(13px * var(--fs, 1));
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    min-width: 0;
  }
  .title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 10px;
    min-width: 0;
  }
  .title :global(.dot-wrap) {
    align-self: center;
  }
  .headline {
    font-size: calc(18px * var(--fs, 1));
    line-height: calc(24px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  @media (min-width: 1024px) {
    .headline {
      font-size: calc(28px * var(--fs, 1));
      line-height: calc(34px * var(--fs, 1));
      font-weight: 600;
      letter-spacing: -0.02em;
    }
  }
  .xfade {
    animation: rise 180ms var(--ease-out) backwards;
    --rise: 3px;
  }
  .next {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .ctl {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-left: auto;
  }
  .hint {
    margin-top: 6px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
    text-align: right;
  }
  .prov {
    margin-top: 10px;
  }
  .reason {
    margin-top: 6px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    margin-top: 10px;
    padding: 8px 10px 8px 12px;
    border-radius: var(--r-md);
    background: var(--critical-wash);
    animation: fade-in var(--dur-3) var(--ease-out);
  }
  .confirm p {
    min-width: 0;
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
    color: var(--critical-ink);
  }
  .cbtns {
    display: flex;
    gap: 6px;
  }
  .task {
    position: relative;
    overflow: hidden;
    margin-top: 12px;
    padding: 12px 14px;
  }
  .scan {
    position: absolute;
    inset: 0 0 auto;
    height: 2px;
    overflow: hidden;
    background: var(--usage-track);
  }
  .bar {
    display: block;
    width: 30%;
    height: 100%;
    background: var(--usage);
    animation: scan var(--period-scan) var(--ease-in-out) infinite;
  }
  .step {
    display: flex;
    gap: 6px;
    min-width: 0;
  }
  .ellip {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ttl {
    margin-top: 4px;
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 550;
    overflow-wrap: anywhere;
  }
  .pick {
    margin-top: 2px;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  .tmeta {
    margin-top: 2px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .project-detail { padding: 12px; min-width: 0; }
  .project-trigger { color: var(--ink-3); font-size: calc(11px * var(--fs)); }
  .eff-head { margin-bottom: 8px; }
  .eff-note { font-size: calc(10px * var(--fs)); }
  .az-main { display: flex; flex-direction: column; }
  .head { align-items: center; gap: 10px; }
  .ctl { margin-left: 0; }
  .reason { font-size: calc(12px * var(--fs)); }
  .standby { display: flex; align-items: center; gap: 10px; margin-top: 14px; padding: 10px; border: 1px dashed var(--line-strong); border-radius: 8px; color: var(--ink-3); }
  .standby strong { display: block; font-size: calc(11px * var(--fs)); font-weight: 500; color: var(--ink-2); }
  .standby a { display: inline-flex; align-items: center; gap: 4px; font-size: calc(11px * var(--fs)); }
  @media (min-width: 1024px) { .task { max-height: 110px; overflow: auto; padding: 8px 10px; margin-top: 8px; } }
</style>
