<script lang="ts" module>
  // Last focus request this session already acted on (survives remounts, so going back to the page doesn't refocus).
  let consumed = 0;
</script>

<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { PROVIDER_SHORT, type AppState, type EstimateResponse, type ManualOverride, type PresetId, type Provider, type RunSummary } from '../../../../shared/types.ts';
  import { limitsFor } from '../../../../shared/limits.ts';
  import { goalText, hhmm, pushesGoal, scheduleFor, windowEndsAt } from '../../../../shared/windowPlan.ts';
  import Panel from '../../ui/Panel.svelte';
  import PanelHeader from '../../ui/PanelHeader.svelte';
  import Kbd from '../../ui/Kbd.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import Select from '../../ui/Select.svelte';
  import UsageDial from '../UsageDial.svelte';
  import EstimateBar from '../EstimateBar.svelte';
  import ProjectPicker from '../ProjectPicker.svelte';
  import Segmented from '../Segmented.svelte';
  import Icon from '../Icon.svelte';
  import RunOutput from './RunOutput.svelte';
  import ModelSheet from './ModelSheet.svelte';
  import ManualModel from './ManualModel.svelte';
  import { composerState } from './state.svelte.ts';
  import { api } from '../../lib/api.ts';
  import { app, toast, ui } from '../../lib/store.svelte.ts';
  import { loadNames, modelsFor } from '../../lib/models.svelte.ts';
  import { persisted, PREF } from '../../lib/prefs.svelte.ts';
  import { media } from '../../lib/media.svelte.ts';
  import { motion } from '../../lib/motion.svelte.ts';
  import { shortcut } from '../../lib/shortcuts.svelte.ts';
  import { stopRun, pending } from '../../lib/actions.ts';
  import { pct } from '../../lib/format.ts';
  import { tooltip } from '../../lib/tooltip.ts';

  // In the floating prompt window it also gets the window's own buttons: fold down to the title bar, and close.
  let {
    s,
    class: cls = '',
    style = undefined,
    onminimize = undefined,
    onclose = undefined,
  }: { s: AppState; class?: string; style?: string; onminimize?: () => void; onclose?: () => void } = $props();

  // Existing storage keys: clauto-draft, clauto-dial, clauto-project (+ clauto.ui.manual).
  const draftStore = persisted<string>(PREF.draft, '');
  // The text is kept here while typing and written to storage a moment after the last key (and on blur, send or close),
  // not on every keystroke.
  let draftText = $state(untrack(() => draftStore.value));
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  function flushDraft() {
    clearTimeout(draftTimer);
    draftTimer = undefined;
    if (draftStore.value !== draftText) draftStore.value = draftText;
  }
  const draft = {
    get value() {
      return draftText;
    },
    set value(v: string) {
      draftText = v;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(flushDraft, 300);
    },
  };
  // "Clear saved drafts" elsewhere empties the stored value: follow it.
  $effect(() => {
    const stored = draftStore.value;
    untrack(() => {
      if (stored === '' && draftText !== '' && draftTimer === undefined) draftText = '';
    });
  });
  onDestroy(flushDraft);
  const dial = persisted<number>(PREF.dial, 0.5);
  const project = persisted<number | null>(PREF.project, null);
  const manualOpen = persisted<boolean>(PREF.manual, false);
  const provider = persisted<Provider>(PREF.provider, untrack(() => s.settings.defaultProvider));
  // A provider taken away since is no longer offered: prompts go to the default instead.
  $effect(() => {
    if (!s.settings.providers.includes(provider.value)) provider.value = s.settings.defaultProvider;
  });

  let manual = $state<ManualOverride>({});
  let est = $state<EstimateResponse | null>(null);
  let runId = $state<number | null>(composerState.run?.id ?? null);
  let outputVisible = $state(composerState.run !== null);
  let startedAt = $state<number | null>(composerState.run?.startedAt ?? null);
  let sending = $state(false);
  let sheet = $state(false);
  let focused = $state(false);
  let ta = $state<HTMLTextAreaElement>();
  let root = $state<HTMLElement>();

  $effect(() => {
    if (project.value !== null && !s.projects.some((p) => p.id === project.value)) project.value = null;
  });
  $effect(() => {
    // Shared with the other screens and cached: the answer lands in modelsFor().
    void loadNames(provider.value);
    void s.settings.providers.join(',');
  });
  $effect(() => {
    const id = ui.followUp;
    if (!id) return;
    api.get<RunSummary>(`/runs/${id}`).then((r) => {
      if (ui.followUp !== id) return;
      provider.value = r.provider;
      project.value = r.projectId;
      manual = { model: r.model, effort: r.effort as ManualOverride['effort'] };
    }).catch(() => {});
  });

  // Live estimate, asked a moment after the last change. Only the newest request may land.
  let timer: ReturnType<typeof setTimeout>;
  let seq = 0;
  $effect(() => {
    const body = { prompt: draft.value, dial: dial.value, projectId: project.value, provider: provider.value, manual: { ...manual } };
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const res = await api.post<EstimateResponse>('/estimate', body);
        if (mine === seq) est = res;
      } catch {
        // offline or PIN needed; shown elsewhere
      }
    }, 300);
    return () => clearTimeout(timer);
  });

  const usage = $derived(s.providerUsage[provider.value]);
  const logs = $derived(runId !== null ? (app.logs[runId] ?? []) : []);
  const done = $derived(runId !== null ? (app.finished[runId] ?? null) : null);
  const running = $derived(runId !== null && !done);
  const isManual = $derived(!!(manual.model || manual.effort));
  const modelOptions = $derived([...new Set([...(provider.value === 'codex' ? s.settings.codexLadder : provider.value === 'antigravity' ? s.settings.antigravityLadder : s.settings.ladder).map((r) => r.model), ...modelsFor(provider.value)])]);
  const choice = $derived(est?.choice ?? null);
  const preset = $derived<PresetId>(choice?.preset ?? (dial.value < 0.34 ? 'low' : dial.value < 0.67 ? 'balanced' : 'max'));
  const AT: Record<PresetId, number> = { low: 0.15, balanced: 0.5, max: 0.9 };
  const dialCaption = $derived(choice ? choice.model : '…');
  const dialSub = $derived(choice ? `${choice.effort} effort${isManual ? ' · manual' : ''}` : '');

  // Warnings (inline, never blocking), except: the server answers 409 while autopilot works in the project.
  const busyProject = $derived.by(() => {
    const ap = s.autopilot;
    if (ap.mode !== 'working' || !ap.current || project.value === null || ap.current.projectId !== project.value) return null;
    return s.projects.find((p) => p.id === project.value) ?? null;
  });
  const budget = $derived(limitsFor(s.settings, provider.value).windowBudgetPct);
  const left = $derived(Math.max(0, budget - (usage.window.usedPct ?? 0)));
  const overBudget = $derived(!!draft.value.trim() && !done && !!est?.estimate.window && usage.window.usedPct !== null && est.estimate.window.hi > left);
  // On a window schedule, a prompt sent now that would start a window running past a goal: said, never blocked.
  const pushed = $derived(draft.value.trim() && !running && !done ? pushesGoal(scheduleFor(s.settings, provider.value), app.minute, windowEndsAt(usage, app.minute)) : null);
  const clockOf = (t: number) => hhmm(new Date(t).getHours() * 60 + new Date(t).getMinutes());
  const canSend = $derived(!!draft.value.trim() && !sending && !running && !busyProject);

  // Mirror the estimate as a hatched ghost on the 5h gauge while typing.
  $effect(() => {
    const w = est?.estimate.window;
    composerState.estimate = draft.value.trim() && !running && !done && w ? { lo: w.lo, hi: w.hi, provider: provider.value } : null;
    return () => (composerState.estimate = null);
  });
  $effect(() => {
    ui.activeRunId = running ? runId : null;
  });
  $effect(() => () => (ui.activeRunId = null));

  function autosize() {
    if (!ta) return;
    const phone = media.phone;
    // Stay expanded while there is a draft, so tapping Send (which blurs the field) doesn't shift the layout under the finger.
    const min = phone ? (focused || draft.value.trim() ? 116 : 68) : 80;
    const max = phone ? Math.max(min, Math.round(innerHeight * 0.4)) : 160;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(max, Math.max(min, ta.scrollHeight))}px`;
  }
  $effect(() => {
    void draft.value;
    void focused;
    void media.phone;
    tick().then(autosize);
  });

  function onFocus() {
    focused = true;
    if (media.phone) setTimeout(() => ta?.scrollIntoView({ block: 'start', behavior: motion.reduced ? 'auto' : 'smooth' }), 60);
  }

  async function send() {
    if (!canSend) return;
    sending = true;
    const refocus = document.activeElement === ta;
    try {
      const res = await api.post<{ runId: number }>('/prompt', {
        prompt: draft.value,
        dial: dial.value,
        projectId: project.value,
        provider: provider.value,
        manual,
        resumeRunId: ui.followUp ?? undefined,
      });
      runId = res.runId;
      startedAt = Date.now();
      composerState.run = { id: res.runId, startedAt };
      outputVisible = true;
      ui.followUp = null;
      draft.value = '';
      flushDraft();
      await tick();
      autosize();
      if (refocus) ta?.focus();
    } catch (e) {
      toast('error', 'Could not send', (e as Error).message);
    } finally {
      sending = false;
    }
  }

  function closeOutput() {
    runId = null;
    startedAt = null;
    composerState.run = null;
    outputVisible = false;
  }
  function followUp() {
    if (runId === null) return;
    ui.followUp = runId;
    outputVisible = false;
    tick().then(() => ta?.focus());
  }

  // focus request (the Clauto menu's "New prompt", "/", the palette): the counter changes, focus once per change
  $effect(() => {
    const n = ui.focusComposer;
    if (n === consumed) return;
    consumed = n;
    outputVisible = false;
    tick().then(() => {
      ta?.focus();
      ta?.scrollIntoView({ block: 'center', behavior: motion.reduced ? 'auto' : 'smooth' });
    });
  });

  function within() {
    return !!root && root.contains(document.activeElement);
  }
  $effect(() => {
    // Registering pushes onto the shortcut list (reactive state): do it untracked or the effect feeds itself.
    const offs = untrack(() => [
      shortcut({ keys: 'mod+enter', allowInInput: true, when: within, run: () => void send(), label: 'Send prompt', group: 'Prompt' }),
      shortcut({ keys: 'mod+.', allowInInput: true, when: () => running, run: () => runId !== null && void stopRun(runId), label: 'Stop the running prompt', group: 'Prompt' }),
      ...(['low', 'balanced', 'max'] as PresetId[]).map((p, i) =>
        shortcut({ keys: `alt+${i + 1}`, allowInInput: true, when: within, run: () => (dial.value = AT[p]), label: `Dial preset ${p[0].toUpperCase()}${p.slice(1)}`, group: 'Prompt' }),
      ),
    ]);
    return () => offs.forEach((o) => o());
  });

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    if (ui.followUp !== null) {
      ui.followUp = null;
      e.preventDefault();
    } else ta?.blur();
  }
</script>

<div bind:this={root} class="cmpwrap {cls}" {style}>
  <Panel label="Prompt">
    <PanelHeader title="New prompt" icon="pencil">
      {#snippet meta()}
        {#if runId !== null}
          <button type="button" class="output-toggle" onclick={() => (outputVisible = !outputVisible)}>{outputVisible ? 'Compose' : running ? 'Live output' : 'View result'}<Icon name="arrow" size={12} /></button>
        {/if}
        {#if ui.followUp !== null}
          <span class="chip chip-on">
            Follow-up to run #{ui.followUp}
            <button type="button" class="x" aria-label="Cancel follow-up" onclick={() => (ui.followUp = null)}><Icon name="close" size={13} /></button>
          </span>
        {/if}
      {/snippet}
      {#snippet actions()}
        {#if outputVisible && running && runId !== null}
          <button type="button" class="btn btn-danger btn-sm" aria-busy={pending.runs[runId] || undefined} onclick={() => stopRun(runId!)}><Icon name="stop" size={12} />Stop</button>
        {/if}
        {#if s.settings.providers.length > 1}
          <Select id="prompt-provider" label="Prompt provider" size="sm" inline bind:value={provider.value} disabled={running || ui.followUp !== null} options={s.settings.providers.map((p) => ({ value: p, label: PROVIDER_SHORT[p] }))} onchange={() => { manual = {}; est = null; }} />
        {/if}
        <ProjectPicker projects={s.projects} bind:value={project.value} />
        {#if onminimize}<button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Fold the prompt window" onclick={onminimize}><Icon name="minus" size={16} /></button>{/if}
        {#if onclose}<button type="button" class="btn btn-ghost btn-icon btn-sm" aria-label="Close the prompt window" onclick={onclose}><Icon name="close" size={16} /></button>{/if}
      {/snippet}
    </PanelHeader>

    <div class="grid" class:show-output={outputVisible && runId !== null}>
      <div class="main">
        <label class="sr-only" for="prompt-text">Prompt</label>
        <textarea
          id="prompt-text"
          bind:this={ta}
          bind:value={draft.value}
          class="input ta"
          placeholder={`What would you like ${PROVIDER_SHORT[provider.value]} to work on?`}
          rows="2"
          onfocus={onFocus}
          onblur={() => {
            focused = false;
            flushDraft();
          }}
          onkeydown={onKey}
          oninput={autosize}
        ></textarea>

        <div class="est">
          {#if provider.value === 'codex' || provider.value === 'antigravity'}
            <p class="t-small">{PROVIDER_SHORT[provider.value]} reports tokens after a run. Account quotas are shown separately above.</p>
          {:else}
            <EstimateBar compact estimate={done ? (done.estimate ?? est?.estimate ?? null) : (est?.estimate ?? null)} {usage} actual={done ? done.actualWindow : null} {budget} />
          {/if}
        </div>

        <!-- Warnings come and go as you type, so they never sit above Run (they would push it under the pointer):
             beside it where there is room, under it on a phone. -->
        {#snippet econ()}
          {#if est?.choice.appendNote}<span class="econ" use:tooltip={'Low adds a short “work economically” note after your prompt'}>+ economy note</span>{/if}
        {/snippet}
        {#snippet warning()}
          {#if busyProject}
            <p class="warn" role="status"><Icon name="alert" size={14} /> Autopilot is busy in {busyProject.name}</p>
          {:else if overBudget && est?.estimate.window}
            <p class="warn" role="status"><Icon name="alert" size={14} /> May exceed the 5h budget ({pct(left)} left)</p>
          {:else if pushed}
            <p class="warn" role="status" use:tooltip={`Your schedule has “${goalText(pushed.anchor.goal)}”${pushed.anchor.goal.label ? ` (${pushed.anchor.goal.label})` : ''}. Sending now starts ${PROVIDER_SHORT[provider.value]}'s window until ${clockOf(pushed.until)}, so that window would start then instead.`}>
              <Icon name="clock" size={14} /> Starts a window until {clockOf(pushed.until)}, past your {clockOf(pushed.anchor.start)} window
            </p>
          {/if}
        {/snippet}

        {#if media.phone}
          <div class="pre">
            <Segmented label="Usage level" size="sm" options={[['low', 'Low'], ['balanced', 'Balanced'], ['max', 'Max']] as const} value={preset} onchange={(p) => (dial.value = AT[p])} />
          </div>
        {/if}

        <div class="foot">
          <span class="note">
            <!-- Phone: what the prompt will run on sits beside Run, one tap from changing it. -->
            {#if media.phone}
              <button type="button" class="chip mchip" aria-label="Choose manually: {choice ? `${choice.model} · ${choice.effort}` : 'model and effort'}" onclick={() => (sheet = true)}>
                <span class="mtxt">{choice ? `${choice.model} · ${choice.effort}` : 'model · effort'}</span>
                <Icon name="down" size={14} />
              </button>
            {/if}
            {#if !media.phone}{@render econ()}{@render warning()}{/if}
          </span>
          <div class="acts">
            {#if running && runId !== null}
              <button type="button" class="btn btn-danger" aria-busy={pending.runs[runId] || undefined} onclick={() => stopRun(runId!)}>
                {#if pending.runs[runId]}<Spinner size={14} />{:else}<Icon name="stop" size={14} />{/if} Stop <Kbd keys={['mod', '.']} />
              </button>
            {/if}
            <button type="button" class="btn btn-primary" disabled={!canSend} aria-busy={sending || undefined} onclick={() => send()}>
              {#if sending}<Spinner size={16} />{:else}<Icon name="send" size={16} />{/if} Run prompt <Kbd keys={['mod', 'enter']} />
            </button>
          </div>
        </div>
        {#if media.phone && (est?.choice.appendNote || busyProject || overBudget || pushed)}<div class="under">{@render econ()}{@render warning()}</div>{/if}
      </div>

      {#if !media.phone}
        <div class="dialcol">
          <span class="dial-label t-label">INTELLIGENCE / USAGE</span>
          <!-- The strip under the arc names Low, Balanced and Max, so the arc keeps only its ticks (names beside it would spill out of the column). -->
          <UsageDial bind:value={dial.value} caption={dialCaption} sub={dialSub} size={156} arcLabels={false} />
          <button type="button" class="btn btn-ghost btn-sm manual" aria-expanded={manualOpen.value} aria-controls="manual-panel" onclick={() => (manualOpen.value = !manualOpen.value)}>
            Choose manually <span class="chev" class:up={manualOpen.value}><Icon name="down" size={14} /></span>
          </button>
          {#if manualOpen.value}
            <div id="manual-panel" class="mp"><ManualModel bind:manual autoModel={choice?.model ?? '…'} models={modelOptions} /></div>
          {/if}
        </div>
      {/if}

      {#if runId !== null && outputVisible}
        <RunOutput {runId} {startedAt} {logs} {done} maxHeight={media.phone ? '260px' : '150px'} onfollowup={followUp} onclose={closeOutput} />
      {/if}
    </div>
  </Panel>
</div>

{#if media.phone}
  <ModelSheet bind:open={sheet} bind:dial={dial.value} bind:manual caption={dialCaption} sub={dialSub} autoModel={choice?.model ?? '…'} models={modelOptions} />
{/if}

<style>
  .cmpwrap {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .cmpwrap > :global(.panel) { flex: 1; display: flex; flex-direction: column; }
  .dial-label { font-size: calc(10px * var(--fs)); letter-spacing: .11em; margin: 4px 0 10px; }
  .note:empty { display: none; }
  .show-output .main, .show-output .dialcol { display: none; }
  .output-toggle { display: inline-flex; align-items: center; gap: 4px; color: var(--usage-ink); font-size: calc(12px * var(--fs)); }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px 16px;
    min-width: 0;
    flex: 1;
  }
  @media (min-width: 768px) {
    .grid {
      grid-template-columns: minmax(0, 1fr) 178px;
    }
  }
  @media (min-width: 1024px) {
    .grid {
      grid-template-columns: minmax(0, 1fr) 178px;
    }
  }
  @media (min-width: 1280px) {
    .grid {
      grid-template-columns: minmax(0, 1fr) 178px;
    }
  }
  .main {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .ta {
    display: block;
    height: auto;
    min-height: 68px;
    padding: 10px 12px;
    font-size: calc(15px * var(--fs, 1));
    line-height: calc(24px * var(--fs, 1));
    resize: none;
    flex: 1;
    background: var(--surface-2);
    border-color: var(--line);
    border-radius: 10px;
  }
  /* Typing here: the border takes the focus color, like every text field (no glow, the panel stays as it is). */
  .ta:focus {
    border-color: var(--focus);
  }
  @media (min-width: 768px) {
    .ta {
      min-height: 80px;
    }
  }
  @media (pointer: coarse) {
    .ta {
      font-size: max(16px, calc(15px * var(--fs, 1))); /* iOS zooms the page on focus below 16px */
    }
  }
  .est {
    margin-top: 8px;
  }
  .warn {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0;
    animation: fade-in var(--dur-3) var(--ease-out);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--warning-ink);
  }
  .warn :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  /* Phone: the three levels share the full width evenly. */
  .pre {
    display: grid;
    margin-top: 12px;
  }
  .pre :global(.seg) {
    display: grid;
    width: 100%;
  }
  .mchip {
    min-width: 0;
    max-width: 100%;
  }
  .econ {
    white-space: nowrap;
  }
  /* Phone: what comes and goes as you type sits under Run, never beside or above it. */
  .under {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    margin-top: 8px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .mtxt {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    margin-top: 8px;
    min-width: 0;
  }
  .note {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    flex: 1 1 12rem;
    min-width: 0;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-3);
  }
  /* Phone: the model chip shares the row with Run; on the smallest screens Run drops below it rather than cut it short. */
  @media (max-width: 767.98px) {
    .note {
      flex: 1 1 0;
      min-width: min(9rem, 100%);
    }
  }
  .acts {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  .chip .x {
    display: inline-flex;
    margin-right: -4px;
  }
  .dialcol {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    padding-left: 16px;
    border-left: 1px solid var(--line-subtle);
  }
  .manual {
    margin-top: 6px;
    color: var(--ink-2);
  }
  .chev {
    display: inline-flex;
    transition: transform var(--dur-3) var(--ease-out);
  }
  .chev.up {
    transform: rotate(180deg);
  }
  .mp {
    width: 100%;
    margin-top: 10px;
  }
  @media (max-width: 767.98px) {
    /* Phone: while typing, Send (+ the economy line) stays above the keyboard. */
    .foot {
      margin-inline: calc(-1 * var(--panel-x, 18px));
      padding-inline: var(--panel-x, 18px);
    }
    .cmpwrap:has(.ta:focus, .foot:focus-within) .foot {
      position: sticky;
      bottom: 0;
      z-index: 2;
      padding-block: 10px;
      background: var(--surface-1);
      border-top: 1px solid var(--line-subtle);
    }
  }
</style>
