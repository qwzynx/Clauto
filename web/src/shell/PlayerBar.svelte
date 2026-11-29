<script lang="ts">
  import { PROVIDER_SHORT } from '../../../shared/types.ts';
  import Icon from '../components/Icon.svelte';
  import StopMenu from '../components/StopMenu.svelte';
  import Gauge from '../ui/Gauge.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import { app, providers, simple, ui } from '../lib/store.svelte.ts';
  import { layout, media } from '../lib/media.svelte.ts';
  import { autopilot, cardPending, continueCard, pending } from '../lib/actions.ts';
  import { elapsed, pct } from '../lib/format.ts';
  import { tooltip } from '../lib/tooltip.ts';
  import { monogram } from '../lib/monogram.ts';
  import { projectIcon } from '../lib/projectIcon.ts';
  import { newPrompt, openStatus } from '../lib/commands.svelte.ts';
  import { EFFORT_LABEL, STAGES, nextCard, stageOf } from '../lib/stages.ts';
  import { autopilotView, gauges, isOver } from './status.svelte.ts';
  import { composerState } from '../components/composer/state.svelte.ts';

  // Autopilot as a player, on every page: the card in hand (or the next one), play/pause and stop, the card's stage,
  // the effort, and a small gauge per account. The gauges and the effort open the status panel (`el` anchors it).
  let { el = $bindable<HTMLButtonElement | undefined>(undefined) }: { el?: HTMLButtonElement } = $props();

  const s = $derived(app.state);
  const ap = $derived(autopilotView());
  const cur = $derived(s?.autopilot.current && s.autopilot.current.taskId ? s.autopilot.current : null);
  // Simple mode: no autopilot to play or pause, only a card you ran yourself while it runs or waits paused.
  const plain = $derived(simple());
  const next = $derived(s && !cur && !plain ? nextCard(s) : null);
  const projectName = $derived(cur ? (s?.projects.find((p) => p.id === cur.projectId)?.name ?? 'Task') : (next?.project ?? null));
  const mark = $derived(projectName ? monogram(projectName) : null);
  const markId = $derived(cur ? cur.projectId : (next?.projectId ?? null));
  const title = $derived(cur?.title ?? next?.title ?? (plain ? 'No card running' : s && s.projects.some((p) => p.enabled) ? 'Nothing in This week' : 'No project enabled'));
  const sub = $derived.by(() => {
    if (plain && !(ap && cur)) return 'Prompt away, or run a card from its board';
    if (!ap) return '';
    if (cur && ap.working) return `${projectName} · ${cur.step} · ${elapsed(cur.startedAt, app.now)}`;
    if (cur) return cur.step === 'paused' ? `${projectName} · paused` : `${projectName} · paused · ${cur.step}`;
    const head = ap.headline === 'Autopilot off' ? 'Off' : ap.headline;
    return [next ? `Next in ${next.project}` : null, head, ap.time].filter(Boolean).join(' · ');
  });
  const stage = $derived(cur ? stageOf(cur.step, cur.phase) : -1);
  const enabled = $derived(!!s?.autopilot.enabled);
  const anyEnabled = $derived(!!s?.projects.some((p) => p.enabled));
  const effort = $derived(s ? EFFORT_LABEL[s.autopilot.effort] : 'Auto');
  const meters = $derived(s ? providers().map((p) => ({ p, name: PROVIDER_SHORT[p], g: gauges(p)!.window, est: composerState.estimate?.provider === p ? composerState.estimate : null })) : []);
  const gaugeLabel = $derived(meters.map((m) => `${m.name} ${pct(m.g.value)}`).join(', '));

  function main() {
    if (plain) {
      if (ap?.working) void autopilot('pause');
      else if (cur) void continueCard(cur.taskId);
      return;
    }
    if (enabled) void autopilot(ap?.working ? 'pause-after' : 'pause');
    else void autopilot('start');
  }
</script>

{#if s && (ap || plain)}
  <footer class="player" class:mini={layout.dock} class:phone={media.phone} aria-label={plain ? 'Usage and running card' : 'Autopilot'}>
    <a class="now" href={cur ? `#/projects/${cur.projectId}` : next ? `#/projects/${next.projectId}` : '#/projects'}>
      {#if mark}<span class="mono" style="--c: {mark.color}" aria-hidden="true" use:projectIcon={markId}>{mark.letters}</span>{:else}<span class="mono empty" aria-hidden="true"><Icon name="board" size={16} /></span>{/if}
      <span class="txt">
        <span class="t">{title}</span>
        <span class="sub tabular">{sub}</span>
      </span>
    </a>

    {#if plain && !(ap && cur)}
      <div class="ctl"></div>
    {:else if plain}
    <div class="ctl">
      <div class="btns">
        {#if !media.phone}
          <span class="stop-slot">
            {#if ap?.stoppable}<StopMenu small tip={ap.working ? '' : 'Take or stop the paused card'} onstopnow={() => openStatus(true)} />{/if}
          </span>
        {/if}
        <button
          type="button"
          class="play"
          aria-label={ap?.working ? 'Pause the card' : 'Continue the card'}
          aria-busy={!!pending.autopilot || cardPending.act || undefined}
          use:tooltip={ap?.working ? 'Pause: it stops now and continues when you ask' : 'Continue where it stopped'}
          onclick={main}
        >
          {#if pending.autopilot === 'pause' || cardPending.act}<Spinner size={16} />{:else}<Icon name={ap?.working ? 'pause' : 'play'} size={17} fill={!ap?.working} />{/if}
        </button>
      </div>
      {#if !media.phone}
        <div class="stages" role="img" aria-label={stage >= 0 ? `Stage ${stage + 1} of ${STAGES.length}: ${STAGES[stage]}` : 'No card in progress'}>
          {#each STAGES as name, i (name)}
            <span class="seg" class:done={i < stage} class:now={i === stage} use:tooltip={name}></span>
          {/each}
        </div>
      {/if}
    </div>
    {:else if ap}
    <div class="ctl">
      <div class="btns">
        {#if !media.phone}
          <span class="stop-slot">
            {#if ap.stoppable}<StopMenu small tip={ap.working ? '' : 'Skip, take or stop the paused card'} onstopnow={() => openStatus(true)} />{/if}
          </span>
        {/if}
        <button
          type="button"
          class="play"
          aria-label={enabled ? (ap.working ? 'Pause after this card' : 'Pause') : ap.mode === 'paused' ? 'Resume autopilot' : 'Start autopilot'}
          aria-busy={!!pending.autopilot || undefined}
          disabled={!enabled && !anyEnabled}
          use:tooltip={enabled ? (ap.working ? 'Pause after this card' : 'Pause') : ap.mode === 'paused' ? 'Resume' : 'Start autopilot'}
          onclick={main}
        >
          {#if pending.autopilot === 'start' || pending.autopilot === 'pause' || pending.autopilot === 'pause-after'}<Spinner size={16} />{:else}<Icon name={enabled ? 'pause' : 'play'} size={17} fill={!enabled} />{/if}
        </button>
        {#if !media.phone}
          <button type="button" class="effort" onclick={() => openStatus()} use:tooltip={'Effort and which account autopilot runs on'}>Effort <strong>{effort}</strong></button>
        {/if}
      </div>
      {#if !media.phone}
        <div class="stages" role="img" aria-label={stage >= 0 ? `Stage ${stage + 1} of ${STAGES.length}: ${STAGES[stage]}` : 'No card in progress'}>
          {#each STAGES as name, i (name)}
            <span class="seg" class:done={i < stage} class:now={i === stage} use:tooltip={name}></span>
          {/each}
        </div>
      {/if}
    </div>
    {/if}

    <div class="right">
      <button bind:this={el} type="button" class="meters" aria-haspopup="dialog" aria-expanded={ui.statusOpen} aria-label="Usage: {gaugeLabel}. Open status" onclick={() => (ui.statusOpen = !ui.statusOpen)}>
        {#each meters as m (m.p)}
          <span class="m">
            <Gauge size="xs" label={m.g.label} value={m.g.value} limit={m.g.limit} estimate={m.est} />
            {#if !media.phone}<span class="mt"><span class="mn">{m.name}</span><span class="mv tabular" class:over={isOver(m.g)}>{pct(m.g.value)}</span></span>{/if}
          </span>
        {/each}
      </button>
      {#if !media.phone}
        <button type="button" class="compose" aria-label="New prompt" use:tooltip={'New prompt · /'} onclick={() => void newPrompt()}><Icon name="pencil" size={16} /></button>
      {/if}
    </div>
  </footer>
{/if}

<style>
  .player {
    position: fixed;
    left: 0;
    right: 0;
    bottom: var(--player-bottom, 0px);
    z-index: 25;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 20px;
    height: var(--player-size, 72px);
    padding: 0 16px 0 14px;
    box-sizing: border-box;
    background: var(--sidebar, var(--surface-2));
    border-top: 1px solid var(--line-subtle);
  }
  .now {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    color: var(--ink-1);
  }
  .mono {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: var(--c);
    font-size: 14px;
    font-weight: 700;
  }
  .mono.empty {
    background: var(--surface-3);
    color: var(--ink-3);
  }
  .txt {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .t,
  .sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .t {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    font-weight: 600;
  }
  .sub {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
  .ctl {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    width: 300px;
  }
  .btns {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 12px;
    width: 100%;
  }
  /* The stop button's place is kept when there is nothing to stop, so play never moves. */
  .stop-slot {
    display: flex;
    justify-content: flex-end;
    min-height: var(--ctl-sm);
  }
  .play {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--ink-1);
    color: var(--ink-inverse);
    transition: transform var(--dur-1) var(--ease-out), opacity var(--dur-2);
  }
  .play:active:not(:disabled) {
    transform: scale(0.94);
  }
  .play:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
  .effort {
    justify-self: start;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 0 11px;
    border: 1px solid var(--line);
    border-radius: var(--r-full);
    color: var(--ink-3);
    font-size: calc(12px * var(--fs, 1));
    white-space: nowrap;
    transition: border-color var(--dur-2), color var(--dur-2);
  }
  .effort strong {
    color: var(--ink-1);
    font-weight: 600;
  }
  @media (hover: hover) {
    .effort:hover {
      border-color: var(--line-strong);
      color: var(--ink-2);
    }
  }
  .stages {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 3px;
    width: 100%;
  }
  .seg {
    height: 3px;
    border-radius: 2px;
    background: var(--line);
    transition: background-color var(--dur-3);
  }
  .seg.done {
    background: var(--good);
  }
  .seg.now {
    background: linear-gradient(90deg, var(--usage-hi), var(--usage));
  }
  .right {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    min-width: 0;
  }
  .meters {
    display: flex;
    align-items: center;
    gap: 16px;
    min-height: 44px;
    padding: 0 12px;
    border-radius: var(--r-full);
    color: var(--ink-1);
    transition: background-color var(--dur-2);
  }
  .meters:hover,
  .meters[aria-expanded='true'] {
    background: var(--hover);
  }
  .m {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .m :global(.gauge) {
    --gauge-size: 26px;
  }
  .mt {
    display: flex;
    flex-direction: column;
    line-height: 1.15;
    text-align: left;
  }
  .mn {
    font-size: calc(11.5px * var(--fs, 1));
    color: var(--ink-3);
  }
  .mv {
    font-size: calc(13px * var(--fs, 1));
    font-weight: 600;
  }
  .mv.over {
    color: var(--critical-ink);
  }
  .compose {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border: 1px solid var(--line);
    border-radius: 50%;
    background: var(--surface-1);
    color: var(--ink-1);
  }
  .compose:hover {
    border-color: var(--line-strong);
  }
  /* A narrower window: the stage strip and effort keep their place, the text side gives way. */
  @media (max-width: 1100px) {
    .player {
      gap: 12px;
    }
    .ctl {
      width: 240px;
    }
    .mn {
      display: none;
    }
  }
  /* Phone and touch tablet: a mini player floating over the tab bar, the card and play beside the account gauges. */
  .player.mini {
    left: max(8px, calc(50vw - 300px));
    right: max(8px, calc(50vw - 300px));
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 6px;
    height: var(--player-size, 60px);
    padding: 0 6px 0 8px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--surface-raised);
    box-shadow: var(--e2);
  }
  .mini .mono {
    width: 40px;
    height: 40px;
    border-radius: 9px;
    font-size: 13px;
  }
  .mini .ctl {
    order: 2;
    width: auto;
  }
  .mini .right {
    order: 3;
  }
  .mini .btns {
    display: flex;
  }
  .mini .stages {
    display: none;
  }
  .mini .play {
    width: 44px;
    height: 44px;
    background: transparent;
    color: var(--ink-1);
  }
  .mini .meters {
    gap: 6px;
    padding: 0 6px;
  }
  .mini .m :global(.gauge) {
    --gauge-size: 24px;
  }
</style>
