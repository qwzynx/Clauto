<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { AppState, Effort, EstimateResponse, ManualOverride, ProviderId } from '../../../shared/types.ts';
  import UsageDial from './UsageDial.svelte';
  import EstimateBar from './EstimateBar.svelte';
  import ProjectPicker from './ProjectPicker.svelte';
  import Icon from './Icon.svelte';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { providerName } from '../lib/format.ts';

  let { appState }: { appState: AppState } = $props();

  const stored = <T,>(k: string, d: T): T => {
    try {
      const v = localStorage.getItem(k);
      return v === null ? d : (JSON.parse(v) as T);
    } catch {
      return d;
    }
  };
  const save = (k: string, v: unknown) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  };

  let prompt = $state(stored('clauto-draft', ''));
  let dial = $state(stored('clauto-dial', 0.5));
  let projectId = $state<number | null>(stored('clauto-project', null));
  let manual = $state<ManualOverride>({});
  let manualOpen = $state(false);
  let est = $state<EstimateResponse | null>(null);
  let runId = $state<number | null>(null);
  let followUp = $state<number | null>(null);
  let sending = $state(false);
  let models = $state<Record<ProviderId, string[]>>({ claude: [], antigravity: [] });
  let textarea: HTMLTextAreaElement;
  let logBox = $state<HTMLDivElement>();

  $effect(() => save('clauto-draft', prompt));
  $effect(() => save('clauto-dial', dial));
  $effect(() => save('clauto-project', projectId));
  $effect(() => {
    if (projectId !== null && !appState.projects.some((p) => p.id === projectId)) projectId = null;
  });

  onMount(() => {
    api.get<Record<ProviderId, string[]>>('/models').then((m) => (models = m)).catch(() => {});
  });

  // Live estimate, throttled rather than debounced so the dial's caption keeps
  // up while it is being dragged. Only the newest request may land, so a slow
  // older reply can't snap the caption back.
  let timer: ReturnType<typeof setTimeout>;
  let lastSent = 0;
  let seq = 0;
  $effect(() => {
    const body = { prompt, dial, projectId, manual: { ...manual } };
    clearTimeout(timer);
    timer = setTimeout(async () => {
      lastSent = Date.now();
      const mine = ++seq;
      try {
        const res = await api.post<EstimateResponse>('/estimate', body);
        if (mine === seq) est = res;
      } catch {
        // offline or needs PIN; the UI shows that elsewhere
      }
    }, Math.max(0, lastSent + 150 - Date.now()));
    return () => clearTimeout(timer);
  });

  const provider = $derived(est?.choice.provider ?? manual.provider ?? appState.projects.find((p) => p.id === projectId)?.provider ?? appState.settings.defaultProvider);
  const usage = $derived(appState.usage.find((u) => u.provider === provider));
  const logs = $derived(runId !== null ? (app.logs[runId] ?? []) : []);
  const done = $derived(runId !== null ? (app.finished[runId] ?? null) : null);
  const running = $derived(runId !== null && !done);
  const effortsFor = (p: ProviderId): Effort[] => (p === 'antigravity' ? ['low', 'medium', 'high', 'max'] : ['low', 'medium', 'high', 'xhigh', 'max']);
  const modelOptions = $derived([...new Set([...appState.settings.ladders[provider].map((r) => r.model), ...(models[provider] ?? [])])]);
  const isManual = $derived(!!(manual.provider || manual.model || manual.effort));

  $effect(() => {
    void logs.length;
    tick().then(() => logBox?.scrollTo({ top: logBox.scrollHeight }));
  });

  function autosize() {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(360, Math.max(96, textarea.scrollHeight)) + 'px';
  }

  async function send() {
    if (!prompt.trim() || sending || running) return;
    sending = true;
    try {
      const res = await api.post<{ runId: number }>('/prompt', { prompt, dial, projectId, manual, resumeRunId: followUp ?? undefined });
      runId = res.runId;
      followUp = null;
      prompt = '';
      await tick();
      autosize();
    } catch (e) {
      toast('error', 'Could not send', (e as Error).message);
    } finally {
      sending = false;
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    }
  }
</script>

<section class="card p-4 sm:p-5">
  <div class="flex flex-col gap-5 lg:flex-row">
    <div class="flex min-w-0 flex-1 flex-col">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="mr-auto text-[15px] font-semibold">Prompt</h2>
        {#if followUp}
          <span class="chip" aria-pressed="true">Follow-up to run #{followUp} <button onclick={() => (followUp = null)} aria-label="Cancel follow-up"><Icon name="close" size={13} /></button></span>
        {/if}
        <ProjectPicker projects={appState.projects} bind:value={projectId} />
      </div>
      <textarea
        bind:this={textarea}
        bind:value={prompt}
        oninput={autosize}
        onkeydown={onKey}
        placeholder="Ask Claude or Antigravity anything. It's sent exactly as you write it."
        class="mt-3 min-h-24 w-full resize-none rounded-xl border border-line bg-surface-2/60 p-3.5 text-[15px] leading-relaxed outline-none placeholder:text-ink-3 focus:border-line-strong focus:bg-surface"
        rows="4"
      ></textarea>
      <div class="mt-3">
        <EstimateBar estimate={done ? (done.estimate ?? est?.estimate ?? null) : (est?.estimate ?? null)} {usage} actual={done ? done.actualWindow : null} />
      </div>
      <div class="mt-4 flex flex-wrap items-center gap-2">
        <button class="btn btn-primary" onclick={send} disabled={!prompt.trim() || sending || running}>
          <Icon name="send" size={16} /> Send <kbd class="ml-1 hidden rounded bg-white/15 px-1 font-mono text-[10px] sm:inline">⌘↵</kbd>
        </button>
        {#if running && runId !== null}
          <button class="btn btn-danger" onclick={() => api.post(`/runs/${runId}/stop`)}><Icon name="stop" size={14} /> Stop</button>
        {/if}
        <span class="ml-auto text-xs text-ink-3">
          {#if est?.choice.appendNote}Low adds a short “work economically” note after your prompt.{:else}Your prompt is sent unchanged.{/if}
        </span>
      </div>
    </div>

    <div class="flex shrink-0 flex-col items-center border-line lg:w-[250px] lg:border-l lg:pl-5">
      <UsageDial bind:value={dial} caption={est ? `${est.choice.model}` : '…'} sub={est ? `${est.choice.effort} effort · ${providerName(est.choice.provider)}${isManual ? ' · manual' : ''}` : ''} />
      <button class="mt-3 text-xs text-ink-3 hover:text-ink" onclick={() => (manualOpen = !manualOpen)} aria-expanded={manualOpen}>
        {manualOpen ? 'Hide manual' : 'Choose manually'}
        <Icon name="down" size={12} class="inline transition-transform {manualOpen ? 'rotate-180' : ''}" />
      </button>
      {#if manualOpen}
        <div class="mt-3 w-full space-y-3 text-left">
          <div>
            <div class="label mb-1.5">Provider</div>
            <div class="flex flex-wrap gap-1.5">
              {#each ['claude', 'antigravity'] as p}
                <button class="chip" aria-pressed={provider === p} onclick={() => (manual = { provider: p as ProviderId })}>{providerName(p)}</button>
              {/each}
            </div>
          </div>
          <div>
            <label class="label mb-1.5 block" for="model">Model</label>
            <select id="model" class="input h-9 text-sm" value={manual.model ?? ''} onchange={(e) => (manual = { ...manual, model: (e.target as HTMLSelectElement).value || undefined })}>
              <option value="">Auto ({est?.choice.model ?? '…'})</option>
              {#each modelOptions as m}<option value={m}>{m}</option>{/each}
            </select>
          </div>
          <div>
            <div class="label mb-1.5">Effort</div>
            <div class="flex flex-wrap gap-1.5">
              {#each effortsFor(provider) as e}
                <button class="chip" aria-pressed={manual.effort === e} onclick={() => (manual = { ...manual, effort: manual.effort === e ? undefined : e })}>{e}</button>
              {/each}
            </div>
          </div>
          {#if isManual}<button class="text-xs text-ink-3 underline" onclick={() => (manual = {})}>Back to automatic</button>{/if}
        </div>
      {/if}
    </div>
  </div>

  {#if runId !== null}
    <div class="mt-5 overflow-hidden rounded-xl border border-line">
      <div class="flex items-center gap-2 border-b border-line bg-surface-2 px-3 py-2 text-xs">
        <span class="h-2 w-2 rounded-full {running ? 'animate-pulse bg-good' : done?.status === 'done' ? 'bg-good' : 'bg-critical'}"></span>
        <span class="font-medium">Run #{runId}</span>
        <span class="text-ink-3">{running ? 'running…' : done?.status}</span>
        <span class="flex-1"></span>
        {#if done && done.status === 'done'}
          <button class="text-ink-2 hover:text-ink" onclick={() => ((followUp = runId), textarea.focus())}>Follow up</button>
        {/if}
        <a href="#/runs/{runId}" class="text-ink-2 hover:text-ink">Details</a>
        <button class="text-ink-3 hover:text-ink" onclick={() => (runId = null)} aria-label="Close output"><Icon name="close" size={14} /></button>
      </div>
      <div bind:this={logBox} class="max-h-80 overflow-y-auto bg-surface p-3 font-mono text-[12.5px] leading-relaxed">
        {#each logs as l}
          {#if l.kind === 'text'}
            <div class="font-sans text-[14px] whitespace-pre-wrap text-ink">{l.line}</div>
          {:else}
            <div class="truncate {l.kind === 'error' ? 'text-critical' : 'text-ink-3'}">{l.kind === 'tool' ? '→ ' : ''}{l.line}</div>
          {/if}
        {:else}
          <div class="text-ink-3">Waiting for output…</div>
        {/each}
        {#if done?.resultText && !logs.some((l) => l.kind === 'text')}
          <div class="font-sans text-[14px] whitespace-pre-wrap">{done.resultText}</div>
        {/if}
      </div>
    </div>
  {/if}
</section>
