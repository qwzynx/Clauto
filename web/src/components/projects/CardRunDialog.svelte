<script lang="ts">
  import { untrack } from 'svelte';
  import { PROVIDER_SHORT, type CardView, type EstimateResponse, type ManualOverride, type PresetId, type Project, type Provider } from '../../../../shared/types.ts';
  import Dialog from '../../ui/Dialog.svelte';
  import Select from '../../ui/Select.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import Kbd from '../../ui/Kbd.svelte';
  import Segmented from '../Segmented.svelte';
  import EstimateBar from '../EstimateBar.svelte';
  import ManualModel from '../composer/ManualModel.svelte';
  import Icon from '../Icon.svelte';
  import { app } from '../../lib/store.svelte.ts';
  import { cardEstimate, runCard } from '../../lib/actions.ts';
  import { loadNames, modelsFor } from '../../lib/models.svelte.ts';
  import { persisted, PREF } from '../../lib/prefs.svelte.ts';

  // Run a card yourself: the prompt is yours (it starts as the card's own text, without Clauto's "↳" notes), and so
  // is the model, by the same Low / Balanced / Max dial as a prompt or picked by hand. The card then runs as
  // autopilot's do, on a branch of its own with the project's tests and a commit as you, and waits in Testing for
  // Review & push.
  let {
    open = $bindable(false),
    project,
    card,
    ref,
    onclose = undefined,
  }: {
    open: boolean;
    project: Project;
    card: CardView;
    ref: { lane: string; index: number; title: string };
    onclose?: () => void;
  } = $props();

  const s = $derived(app.state!);
  const own = (c: CardView) => {
    const body = c.body
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('↳'))
      .join('\n')
      .trim();
    return body ? `${c.title}\n\n${body}` : c.title;
  };
  let prompt = $state(untrack(() => own(card)));
  // The same dial and provider as the prompt window, so a card runs the way you last prompted.
  const dial = persisted<number>(PREF.dial, 0.5);
  const provider = persisted<Provider>(PREF.provider, untrack(() => s.settings.defaultProvider));
  $effect(() => {
    if (!s.settings.providers.includes(provider.value)) provider.value = s.settings.defaultProvider;
  });
  let manual = $state<ManualOverride>({});
  let showManual = $state(false);
  let est = $state<EstimateResponse | null>(null);
  let sending = $state(false);

  $effect(() => {
    void loadNames(provider.value);
  });
  // A moment after the last change, what it would run on and cost. Only the newest answer lands.
  let seq = 0;
  $effect(() => {
    const body = { prompt, dial: dial.value, provider: provider.value, manual: { ...manual } };
    const id = project.id;
    const timer = setTimeout(async () => {
      const mine = ++seq;
      const res = await cardEstimate(id, body);
      if (mine === seq && res) est = res;
    }, 300);
    return () => clearTimeout(timer);
  });

  const choice = $derived(est?.choice ?? null);
  const preset = $derived<PresetId>(choice?.preset ?? (dial.value < 0.34 ? 'low' : dial.value < 0.67 ? 'balanced' : 'max'));
  const AT: Record<PresetId, number> = { low: 0.15, balanced: 0.5, max: 0.9 };
  const ladder = $derived(provider.value === 'codex' ? s.settings.codexLadder : provider.value === 'antigravity' ? s.settings.antigravityLadder : s.settings.ladder);
  const models = $derived([...new Set([...ladder.map((r) => r.model), ...modelsFor(provider.value)])]);
  const usage = $derived(s.providerUsage[provider.value]);
  const empty = $derived(!prompt.trim());

  async function run() {
    if (empty || sending) return;
    sending = true;
    const ok = await runCard(project.id, ref, { prompt: prompt.trim(), dial: dial.value, provider: provider.value, manual: { ...manual } });
    sending = false;
    if (ok) {
      open = false;
      onclose?.();
    }
  }
</script>

<Dialog bind:open title="Run this card" description={ref.title} size="md" dismissible={!sending} {onclose}>
  <div class="run">
    <label class="lbl" for="card-run-prompt">Your prompt</label>
    <textarea
      id="card-run-prompt"
      class="input"
      rows="8"
      bind:value={prompt}
      maxlength="20000"
      readonly={sending}
      onkeydown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          void run();
        }
      }}
    ></textarea>
    <p class="help">Sent as you write it, in place of the card's text. It runs on a branch of its own in {project.name}, then the tests run, the work is committed as you, and the card waits in Testing for Review &amp; push.</p>

    <div class="pick">
      {#if s.settings.providers.length > 1}
        <Select id="card-run-provider" label="Provider" size="sm" inline bind:value={provider.value} disabled={sending} options={s.settings.providers.map((p) => ({ value: p, label: PROVIDER_SHORT[p] }))} onchange={() => { manual = {}; est = null; }} />
      {/if}
      <Segmented label="Usage level" size="sm" options={[['low', 'Low'], ['balanced', 'Balanced'], ['max', 'Max']] as const} value={preset} onchange={(p) => { manual = {}; dial.value = AT[p]; }} />
      <button type="button" class="btn btn-ghost btn-sm" aria-expanded={showManual} aria-controls="card-run-manual" onclick={() => (showManual = !showManual)}>
        {choice ? `${choice.model} · ${choice.effort}` : 'Model'}<Icon name="down" size={14} />
      </button>
    </div>
    {#if showManual}
      <div id="card-run-manual" class="manual"><ManualModel bind:manual autoModel={choice?.model ?? '…'} {models} id="card-run-mm" /></div>
    {/if}

    <div class="est">
      <EstimateBar compact estimate={est?.estimate ?? null} {usage} budget={null} />
    </div>
  </div>
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (open = false)} disabled={sending}>Cancel</button>
    <button type="button" class="btn btn-primary" onclick={run} disabled={empty || sending} aria-busy={sending || undefined}>
      {#if sending}<Spinner size={16} />{:else}<Icon name="play" size={15} fill />{/if}Run card<Kbd keys={["mod", "enter"]} />
    </button>
  {/snippet}
</Dialog>

<style>
  .run {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .lbl {
    font-size: calc(13px * var(--fs));
    font-weight: 550;
  }
  textarea {
    width: 100%;
    box-sizing: border-box;
    padding: 8px 10px;
    resize: vertical;
    font: inherit;
  }
  @media (pointer: coarse) {
    textarea {
      font-size: max(16px, calc(13px * var(--fs)));
    }
  }
  .help {
    font-size: calc(13px * var(--fs));
    line-height: calc(19px * var(--fs));
    color: var(--ink-3);
  }
  .pick {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 4px;
  }
  .manual {
    padding: 10px 12px;
    border: 1px solid var(--line-subtle);
    border-radius: var(--r-md);
  }
  .est {
    margin-top: 4px;
  }
</style>
