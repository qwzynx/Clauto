<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import Gauge from '../ui/Gauge.svelte';
  import Select from '../ui/Select.svelte';
  import StatusDot from '../ui/StatusDot.svelte';
  import AutopilotDial from '../components/AutopilotDial.svelte';
  import AutopilotProvider from '../components/AutopilotProvider.svelte';
  import StopMenu from '../components/StopMenu.svelte';
  import { app, providers, simple } from '../lib/store.svelte.ts';
  import { autopilot, cardPending, continueCard, pending, refreshUsage } from '../lib/actions.ts';
  import { ago, resetAt } from '../lib/format.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { shell } from '../lib/commands.svelte.ts';
  import { autopilotView, gauges, isOver } from './status.svelte.ts';
  import { PROVIDER_SHORT, type Provider } from '../../../shared/types.ts';

  // The remote control: autopilot headline, reason and current task, Start / Pause / Stop now, effort, both gauges.
  // Shown in the status popover (≥768) and the status sheet (phone).
  let { onclose }: { onclose: () => void } = $props();

  const ap = $derived(autopilotView());
  let provider = $state<Provider>(providers()[0]);
  // Always one you added: taking the one on show away shows the first that's left.
  $effect(() => {
    if (!providers().includes(provider)) provider = providers()[0];
  });
  const g = $derived(gauges(provider));
  const s = $derived(app.state);
  const offline = $derived(app.link !== 'live');
  const current = $derived(s?.autopilot.current && s.autopilot.current.taskId ? s.autopilot.current : null);
  const currentProject = $derived(current ? s?.projects.find((p) => p.id === current.projectId) : null);
  const enabledCount = $derived(s?.projects.filter((p) => p.enabled).length ?? 0);
  const canStop = $derived(ap?.stoppable === true);
  const busy = $derived(pending.autopilot !== null);
  const isApi = $derived(s?.providerUsage[provider].source === 'api');
  const source = $derived(
    !s
      ? ''
      : s.providerUsage[provider].source === 'api'
        ? 'API budgets'
        : s.providerUsage[provider].source === 'server'
          ? `Live · updated ${ago(s.providerUsage[provider].updatedAt, app.now)}`
          : s.providerUsage[provider].source === 'local'
            ? 'Estimated from Clauto runs'
            : 'No usage data yet',
  );

  let confirmStop = $state(false);
  let revert: ReturnType<typeof setTimeout> | null = null;
  let cancelBtn = $state<HTMLButtonElement>();
  let mainBtn = $state<HTMLButtonElement>();

  async function arm() {
    confirmStop = true;
    if (revert) clearTimeout(revert);
    revert = setTimeout(() => disarm(false), 6000);
    await tick();
    cancelBtn?.focus();
  }
  async function disarm(focus = true) {
    if (revert) clearTimeout(revert);
    revert = null;
    confirmStop = false;
    if (focus) {
      await tick();
      mainBtn?.focus();
    }
  }
  async function act(action: 'start' | 'pause' | 'pause-after' | 'stop') {
    const wasStop = action === 'stop';
    const ok = await autopilot(action);
    if (wasStop || ok) await disarm(wasStop);
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape' && confirmStop) {
      e.preventDefault();
      e.stopPropagation();
      void disarm();
    }
  }
  onMount(() => {
    if (shell.armStop) {
      shell.armStop = false;
      if (canStop) void arm();
    }
    return () => {
      if (revert) clearTimeout(revert);
    };
  });
  // The task ended while asking: nothing left to stop.
  $effect(() => {
    if (!canStop && confirmStop) void disarm(false);
  });
</script>

{#snippet gaugeBlock(v: NonNullable<typeof g>['window'])}
  <div class="gb">
    <Gauge size="sm" value={v.value} limit={v.limit} label={v.label} limitLabel={v.short === '5h' ? 'autopilot budget' : 'cap today'} />
    <div class="gb-text">
      <div class="gb-l">{v.label}</div>
      {#if v.limit < 100}<div class="gb-s" class:over={isOver(v)}>{isOver(v) ? 'Over' : 'of'} {Math.round(v.limit)}% {v.short === '5h' ? 'budget' : 'cap today'}</div>{/if}
      <div class="gb-s">{v.resetsAt ? `resets ${resetAt(v.resetsAt, app.now)}` : 'no active window'}</div>
    </div>
  </div>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="sp" onkeydown={key}>
  {#if ap}
    <section class="ap" aria-label={simple() ? 'Running card' : 'Autopilot'}>
      <div class="ap-head">
        <StatusDot tone={ap.tone} size="lg" />
        <h3 class="ap-title">{ap.headline}</h3>
        {#if ap.time}<span class="ap-time tabular">{ap.time}</span>{/if}
      </div>
      {#if ap.reason}<p class="ap-reason">{ap.reason}</p>{/if}

      {#if current}
        <div class="task well">
          <div class="t-label task-eyebrow">{currentProject?.name ?? 'Task'} · {current.step}</div>
          <div class="task-title clamp-2" title={current.title}>{current.title}</div>
          {#if current.chatOf}<div class="task-chat clamp-2">same chat as "{current.chatOf}"</div>{/if}
        </div>
      {/if}

      <div class="ctl" use:tooltip={offline ? 'Offline — reconnecting' : ''}>
        {#if simple()}
          <!-- Simple mode: a card you ran yourself pauses now and continues when you ask; there is no autopilot to start. -->
          {#if ap.working}
            <button bind:this={mainBtn} class="btn" type="button" onclick={() => act('pause')} disabled={offline || busy} aria-busy={pending.autopilot === 'pause'}>
              <Icon name="pause" size={15} /> Pause
            </button>
          {:else if current}
            <button bind:this={mainBtn} class="btn btn-primary" type="button" onclick={() => void continueCard(current.taskId)} disabled={offline || busy || cardPending.act} aria-busy={cardPending.act}>
              <Icon name="play" size={15} fill /> Continue
            </button>
          {/if}
        {:else if !s?.autopilot.enabled}
          <button bind:this={mainBtn} class="btn btn-primary" type="button" onclick={() => act('start')} disabled={offline || busy || enabledCount === 0} aria-busy={pending.autopilot === 'start'}>
            <Icon name="play" size={15} fill /> {ap.mode === 'paused' ? 'Resume' : 'Start autopilot'}
          </button>
        {:else}
          {@const after = !!ap.working}
          <button bind:this={mainBtn} class="btn" type="button" onclick={() => act(after ? 'pause-after' : 'pause')} disabled={offline || busy} aria-busy={pending.autopilot === 'pause' || pending.autopilot === 'pause-after'}>
            <Icon name="pause" size={15} /> {after ? 'Pause after this card' : 'Pause'}
          </button>
        {/if}
        {#if canStop}
          {#if confirmStop}
            <div class="confirm" role="group" aria-label="Confirm stop">
              <button class="btn btn-danger-solid" type="button" onclick={() => act('stop')} disabled={offline || busy} aria-busy={pending.autopilot === 'stop'}>Stop now: the card goes to Blocked</button>
              <button bind:this={cancelBtn} class="btn btn-ghost" type="button" onclick={() => disarm()}>Cancel</button>
            </div>
          {:else}
            <StopMenu disabled={offline || busy} onstopnow={arm} />
          {/if}
        {/if}
      </div>
      {#if enabledCount === 0 && !s?.autopilot.enabled && !simple()}
        <p class="hint"><a class="link" href="#/projects/new" onclick={onclose}>Add a project</a> to start.</p>
      {/if}
    </section>
  {/if}

  {#if g}
    <section class="gauges" aria-label="Usage">
      <div class="g-head">
        {#if providers().length > 1}
          <Select label="Usage provider" size="sm" bind:value={provider} options={providers().map((p) => ({ value: p, label: `${PROVIDER_SHORT[p]} usage` }))} />
        {:else}
          <span class="t-label">{PROVIDER_SHORT[provider]} usage</span>
        {/if}
        <span class="g-src">{source}</span>
        {#if !isApi}
          <button class="btn btn-ghost btn-icon btn-xs" type="button" onclick={() => refreshUsage(provider)} aria-label="Refresh usage" aria-busy={pending.usage} disabled={offline || pending.usage} use:tooltip={'Refresh usage'}>
            <Icon name="refresh" size={14} class={pending.usage ? 'spin' : ''} />
          </button>
        {/if}
      </div>
      <div class="g-grid">
        {@render gaugeBlock(g.window)}
        {@render gaugeBlock(g.week)}
      </div>
    </section>
  {/if}

  {#if ap && !simple()}
    <section aria-label="Autopilot provider"><AutopilotProvider id="sp-provider" /></section>
    <section class="effort" aria-label="Autopilot effort">
      <div class="g-head">
        <span class="t-label">Effort</span>
        <span class="g-src">from the next card</span>
      </div>
      <AutopilotDial />
    </section>
  {/if}

  <a class="open-dash link" href="#/" onclick={onclose}>Open Cockpit <Icon name="chevron" size={14} /></a>
</div>

<style>
  .sp {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
    padding: 12px;
  }
  :global(.dlg-body) > .sp {
    padding: 0;
  }
  .ap-head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .ap-title {
    font-size: calc(17px * var(--fs, 1));
    line-height: calc(24px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: -0.012em;
  }
  .ap-time {
    margin-left: auto;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
  }
  .ap-reason {
    margin-top: 4px;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  .task {
    margin-top: 12px;
    padding: 10px 12px;
    min-width: 0;
  }
  .task-eyebrow {
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .task-chat {
    margin-top: 2px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .task-title {
    margin-top: 2px;
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 550;
  }
  .ctl {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 14px;
  }
  .confirm {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .hint {
    margin-top: 8px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  .effort,
  .gauges {
    padding-top: 14px;
    border-top: 1px solid var(--line-subtle);
  }
  .effort {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .effort .g-head {
    align-self: stretch;
    margin-bottom: 14px;
  }
  .g-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
  }
  .g-head .t-label {
    color: var(--ink-3);
  }
  .g-src {
    flex: 1;
    min-width: 0;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .g-grid {
    display: grid;
    gap: 14px;
  }
  .gb {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
  }
  .gb-text {
    min-width: 0;
  }
  .gb-l {
    font-size: calc(14px * var(--fs, 1));
    font-weight: 600;
  }
  .gb-s {
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-2);
  }
  .gb-s.over {
    color: var(--critical-ink);
    font-weight: 600;
  }
  .open-dash {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    align-self: flex-start;
    font-size: calc(13.5px * var(--fs, 1));
  }
</style>
