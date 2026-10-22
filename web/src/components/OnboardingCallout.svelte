<script lang="ts">
  import { untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import { LANES, type AppState, type BoardSummary, type Provider } from '../../../shared/types.ts';
  import { autopilot, pending } from '../lib/actions.ts';
  import { persisted, PREF } from '../lib/prefs.svelte.ts';
  import { toast } from '../lib/store.svelte.ts';
  import { dur } from '../lib/motion.svelte.ts';
  import Panel from '../ui/Panel.svelte';
  import BrandMark from '../ui/BrandMark.svelte';
  import Icon from './Icon.svelte';

  // The first-run checklist on the dashboard: four steps, each with where to go next. It stays until every step is done
  // or the person dismisses it (remembered on this device; "Clear saved drafts & UI preferences" brings it back).
  let { s, class: cls = '', style = undefined }: { s: AppState; class?: string; style?: string } = $props();

  const pref = persisted<{ dismissed?: boolean; started?: boolean }>(PREF.gettingStarted, {});
  let expanded = $state(false);

  type State = 'done' | 'todo' | 'check';
  interface Step {
    id: string;
    state: State;
    title: string;
    sub: string;
    action?: { label: string; href: string } | { label: string; run: () => void; disabled?: boolean };
  }

  // 1. Claude Code or Codex answered: usage read from the CLI (or an API key's spend). Anything less is only "check":
  //    Clauto can't tell a missing CLI from one it hasn't asked yet, so it never says "broken", only "look here".
  const NAMES: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
  const answered = (p: Provider) => s.providerUsage[p].source === 'server' || (s.providerUsage[p].source === 'api' && !s.providerErrors[p]);
  const connected = $derived(s.settings.providers.filter(answered));
  const providerNote = $derived(s.settings.providers.map((p) => s.providerErrors[p]).find(Boolean) ?? '');

  // 3. A board with every standard lane. The summary lists the lanes a board has; an error means it can't be read at all.
  const missing = (b: BoardSummary) => LANES.filter((l) => !Object.keys(b.counts).some((k) => k.toLowerCase() === l.toLowerCase()));
  const boardOk = (b: BoardSummary) => !b.error && missing(b).length === 0;
  const readyBoard = $derived(s.boards.some(boardOk));
  const needsBoard = $derived(s.projects.find((p) => {
    const b = s.boards.find((x) => x.projectId === p.id);
    return !b || !boardOk(b);
  }));
  const boardProblem = $derived.by(() => {
    const b = needsBoard ? s.boards.find((x) => x.projectId === needsBoard!.id) : undefined;
    if (!needsBoard) return '';
    if (!b) return 'Clauto is still looking at the board.';
    return b.error ? b.error : `Missing lanes: ${missing(b).join(', ')}.`;
  });

  // 4. Autopilot has been on at least once: on or paused now, a task finished this week, or seen on before (remembered).
  const started = $derived(!!pref.value.started || s.autopilot.mode !== 'off' || s.stats.tasksThisWeek > 0);
  $effect(() => {
    if (started && !pref.value.started) untrack(() => { pref.value = { ...pref.value, started: true }; });
  });

  const hasProject = $derived(s.projects.length > 0);
  const steps = $derived<Step[]>([
    {
      id: 'cli',
      state: connected.length ? 'done' : 'check',
      title: s.settings.providers.length > 1 ? 'Your AI providers are connected' : `${NAMES[s.settings.providers[0]]} is connected`,
      sub: connected.length
        ? `Reading your usage from ${connected.map((p) => NAMES[p]).join(' and ')}.`
        : providerNote || `Clauto has not read your usage yet. Check that ${s.settings.providers.map((p) => NAMES[p]).join(' or ')} is installed and signed in, or add another provider.`,
      action: connected.length ? undefined : { label: 'Check setup', href: '#/settings/account' },
    },
    {
      id: 'project',
      state: hasProject ? 'done' : 'todo',
      title: 'Add a project',
      sub: hasProject ? `${s.projects.length === 1 ? s.projects[0].name : `${s.projects.length} projects`} added.` : 'A git repository and its Obsidian Kanban board.',
      action: hasProject ? undefined : { label: 'Add project', href: '#/projects/new' },
    },
    {
      id: 'board',
      state: readyBoard && !needsBoard ? 'done' : 'todo',
      title: 'Set up its board',
      sub: !hasProject
        ? 'Needs a project first.'
        : needsBoard
          ? `${needsBoard.name}: ${boardProblem}`
          : `The standard lanes (${LANES.join(', ')}) are in place.`,
      action: needsBoard ? { label: 'Set up the board', href: `#/projects/${needsBoard.id}` } : undefined,
    },
    {
      id: 'autopilot',
      state: started ? 'done' : 'todo',
      title: 'Start autopilot',
      sub: started ? 'Autopilot has run.' : 'It works through the top card of This week while your usage budget allows.',
      action: started ? undefined : { label: 'Start autopilot', run: () => void autopilot('start'), disabled: !(hasProject && readyBoard) || !!pending.autopilot },
    },
  ]);
  const doneCount = $derived(steps.filter((x) => x.state === 'done').length);
  const visible = $derived(!pref.value.dismissed && doneCount < steps.length);

  function dismiss() {
    pref.value = { ...pref.value, dismissed: true };
    toast('info', 'Getting started hidden', '', {
      action: {
        label: 'Undo',
        run: () => {
          pref.value = { ...pref.value, dismissed: false };
        },
      },
    });
  }
  const label = { done: 'Done', todo: 'To do', check: 'Needs a check' } as const;
</script>

{#if visible}
  <div class={cls} {style} transition:slide={{ duration: dur(260) }}>
    <Panel labelledby="gs-title" padding="compact">
      <div class="gs-head">
        <span class="mark"><BrandMark size={22} /></span>
        <div class="txt">
          <h2 id="gs-title" class="t-section">Make yourself at home</h2>
          <p>{doneCount} of {steps.length} setup steps complete</p>
        </div>
        <div class="progress" aria-label="{doneCount} of {steps.length} setup steps complete">{#each steps as st}<span class:complete={st.state === 'done'}></span>{/each}</div>
        <button type="button" class="btn btn-ghost btn-sm" aria-expanded={expanded} aria-controls="setup-steps" onclick={() => (expanded = !expanded)}>{expanded ? 'Close setup' : 'Continue setup'}<Icon name={expanded ? 'chevron-up' : 'arrow'} size={14} /></button>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" onclick={dismiss} aria-label="Dismiss getting started"><Icon name="close" size={16} /></button>
      </div>

      {#if expanded}
      <ol class="steps" id="setup-steps" transition:slide={{ duration: dur(220) }}>
        {#each steps as st (st.id)}
          <li class="step {st.state}">
            <span class="si" aria-hidden="true"><Icon name={st.state === 'done' ? 'circle-check' : st.state === 'check' ? 'alert' : 'circle'} size={20} /></span>
            <div class="st">
              <span class="st-title"><span class="sr-only">{label[st.state]}: </span>{st.title}</span>
              <span class="st-sub">{st.sub}</span>
            </div>
            {#if st.action && 'href' in st.action}
              <a class="btn btn-secondary btn-sm" href={st.action.href}>{st.action.label}</a>
            {:else if st.action}
              <button type="button" class="btn btn-secondary btn-sm" onclick={st.action.run} disabled={st.action.disabled}>{st.action.label}</button>
            {/if}
          </li>
        {/each}
      </ol>

      <p class="gs-foot"><Icon name="shield" size={14} />Your data stays on this computer. <a class="link" href="#/privacy">Read the privacy policy</a></p>
      {/if}
    </Panel>
  </div>
{/if}

<style>
  .gs-head {
    display: flex;
    align-items: center;
    gap: 12px 16px;
    min-width: 0;
  }
  .mark {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--r-lg);
    background: var(--usage-wash);
    color: var(--usage);
    flex-shrink: 0;
  }
  .txt {
    flex: 1 1 auto;
    min-width: 0;
  }
  .txt p {
    max-width: 62ch;
    font-size: calc(11px * var(--fs, 1));
    line-height: calc(16px * var(--fs, 1));
    color: var(--ink-2);
  }
  .txt .t-section { font-size: calc(12px * var(--fs)); line-height: 17px; }
  .progress { display: flex; gap: 3px; }
  .progress span { width: 22px; height: 4px; border-radius: 3px; background: var(--surface-3); }
  .progress .complete { background: var(--usage); }
  @media (max-width: 767px) { .progress, .mark { display: none; } .gs-head { gap: 4px; } .gs-head > :global(.btn) { font-size: 11px; } }
  .steps {
    margin: 12px 0 0;
    padding: 0;
    list-style: none;
  }
  .step {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 12px;
    padding: 10px 0;
    border-top: 1px solid var(--line-subtle);
  }
  .si {
    display: inline-flex;
    color: var(--ink-4);
  }
  .step.done .si {
    color: var(--good-ink);
  }
  .step.check .si {
    color: var(--warning-ink);
  }
  .st {
    display: grid;
    min-width: 0;
  }
  .st-title {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 550;
  }
  .step.done .st-title {
    color: var(--ink-2);
    font-weight: 500;
  }
  .st-sub {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  /* Narrow: the action drops under the text, indented past the icon. */
  @media (max-width: 559.98px) {
    .step > :global(.btn) {
      grid-column: 2;
      justify-self: start;
      margin-top: 4px;
    }
  }
  .gs-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    margin-top: 4px;
    padding-top: 12px;
    border-top: 1px solid var(--line-subtle);
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-3);
  }
  .gs-foot :global(svg) {
    flex-shrink: 0;
  }
</style>
