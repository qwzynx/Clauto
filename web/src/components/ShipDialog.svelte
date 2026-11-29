<script lang="ts">
  import { onMount } from 'svelte';
  import { fade } from 'svelte/transition';
  import { providerEfforts, type BranchChange, type CardFate, type ChangesView, type ModelOptions, type Project, type Provider, type RefineJob, type Rung, type ShipJob } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app, simple, toast } from '../lib/store.svelte.ts';
  import { copyText } from '../lib/clipboard.ts';
  import { fadeDur } from '../lib/motion.svelte.ts';
  import { plural } from '../lib/format.ts';
  import Dialog from '../ui/Dialog.svelte';
  import SectionHeading from '../ui/SectionHeading.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import Icon from './Icon.svelte';
  import Segmented from './Segmented.svelte';
  import LaneChip from './LaneChip.svelte';
  import TryButton from './TryButton.svelte';
  import { reviewSummary } from '../../../shared/review.ts';
  import ReviewSummary from './projects/ReviewSummary.svelte';
  import RungPicker from './settings/RungPicker.svelte';
  import MergeConflictHelp from './MergeConflictHelp.svelte';

  // Review & push: pick the finished cards, merge them into the base branch and push. Frozen props.
  let { project, onclose }: { project: Project; onclose: () => void } = $props();

  let open = $state(true);
  let view = $state<ChangesView | null>(null);
  let loadError = $state<string | null>(null);
  let retrying = $state(false);
  let selected = $state<Set<string>>(new Set());
  let selectionSeeded = false;
  let knownBranches = new Set<string>();
  let sending = $state(false);
  let copied = $state<string | null>(null);
  // Throwing work away instead of merging it: a whole branch (with what happens to its cards), or one commit on it.
  let discarding = $state<{ branch: string; fate: CardFate } | null>(null);
  let discardingAll = $state<CardFate | null>(null);
  let dropping = $state<{ branch: string; sha: string } | null>(null);
  let reverting = $state<{ sha: string; subject: string } | null>(null);
  // Taking the last merge back whole asks first.
  let undoing = $state(false);
  let cancelling = $state(false);
  // Rewording a commit on a card branch: which one, and its message as it is being edited.
  let rewording = $state<{ branch: string; sha: string; message: string; loading: boolean } | null>(null);
  // A file's changes, read when it is opened: "branch\npath" -> its diff.
  let diffs = $state<Record<string, { text: string; truncated: boolean; error?: string } | 'loading'>>({});
  let shown = $state<Set<string>>(new Set());
  let editing = $state(false);
  // Prompting more on a card before merging it: the branch whose follow-up box is open, and what is typed there.
  let refining = $state<string | null>(null);
  let followUp = $state('');
  let refineSending = $state(false);
  let refineChoices = $state<Record<string, Rung>>({});
  let refineModels = $state<Partial<Record<Provider, ModelOptions>>>({});
  let loadingModels = $state<Partial<Record<Provider, boolean>>>({});

  $effect(() => {
    const provider = view?.branches.find((b) => b.branch === refining)?.refineChoice?.provider;
    if (provider && !refineModels[provider] && !loadingModels[provider]) void loadRefineModels(provider);
  });

  async function loadRefineModels(provider: Provider) {
    loadingModels[provider] = true;
    try {
      refineModels[provider] = await api.get<ModelOptions>(`/models/options?provider=${provider}`);
    } catch (e) {
      refineModels[provider] = { models: [], error: (e as Error).message };
    } finally {
      loadingModels[provider] = false;
    }
  }

  onMount(() => {
    load();
  });

  async function load() {
    try {
      view = await api.get<ChangesView>(`/projects/${project.id}/changes`);
      for (const b of view.branches) {
        if (b.refineChoice && !refineChoices[b.branch]) refineChoices[b.branch] = { model: b.refineChoice.model, effort: b.refineChoice.effort };
      }
      // Ready branches are ticked once, on the first load. Later loads (after a merge, a follow-up, a refresh) keep what the
      // person ticked or unticked: branches that are gone drop out, and new ones start unticked.
      if (!selectionSeeded) {
        selectionSeeded = true;
        // Ready and not known to fail its tests: a card whose tests failed is merged only by choice.
        selected = new Set(view.branches.filter((b) => b.ready && b.testsPassed !== false).map((b) => b.branch));
      } else {
        const here = new Set(view.branches.map((b) => b.branch));
        const unticked = [...knownBranches].some((b) => here.has(b) && !selected.has(b));
        // What can't be merged yet (a card moved away, work in progress) is never left ticked.
        const held = new Set(view.branches.filter((b) => b.hold).map((b) => b.branch));
        const next = new Set([...selected].filter((b) => here.has(b) && !held.has(b)));
        if (!unticked) for (const b of view.branches) if (b.ready && b.testsPassed !== false && !knownBranches.has(b.branch)) next.add(b.branch);
        selected = next;
      }
      knownBranches = new Set(view.branches.map((b) => b.branch));
      if (view.refine?.state === 'running' || view.refine?.state === 'queued') refining = view.refine.branch;
      loadError = null;
    } catch (e) {
      loadError = (e as Error).message;
    }
  }
  async function retry() {
    retrying = true;
    await load();
    retrying = false;
  }

  // Keep finished results visible on reopen. A GET may also recover an event missed while disconnected.
  const job = $derived.by<ShipJob | null>(() => {
    const live = app.ship[project.id];
    const loaded = view?.job;
    if (loaded && (!live || loaded.startedAt > live.startedAt || (loaded.startedAt === live.startedAt && live.state === 'running' && loaded.state !== 'running'))) return loaded;
    return live ?? loaded ?? null;
  });
  const conflicts = $derived(view?.branches.filter((b) => b.conflict) ?? []);
  const running = $derived(sending || job?.state === 'running');
  // The latest follow-up in this project: live from the event stream, else as the view last saw it.
  const refineJob = $derived<RefineJob | null>(app.refine[project.id] ?? view?.refine ?? null);
  // Waiting for its turn or running: nothing else may change the repo meanwhile.
  const refineRunning = $derived(refineJob?.state === 'running' || refineJob?.state === 'queued');
  // Discarding and dropping change the repo too, so only while nothing else does.
  const canEdit = $derived(!!view && !view.blocker && !running && !editing && !refineRunning);
  // A follow-up only waits its turn behind autopilot's card or a prompt, so it can be sent while they work.
  const canRefine = $derived(!!view && !view.refineBlocker && !running && !editing && !refineRunning);

  // A follow-up that ended changed the branch: show its new commits and test result.
  let refreshedFor = 0;
  $effect(() => {
    if (refineJob && refineJob.state !== 'running' && refineJob.state !== 'queued' && refreshedFor !== refineJob.startedAt) {
      const first = refreshedFor === 0 && view?.refine?.startedAt === refineJob.startedAt && view.refine.state === refineJob.state;
      refreshedFor = refineJob.startedAt;
      if (!first) load();
    }
  });

  async function refine(b: BranchChange) {
    const prompt = followUp.trim();
    if (!prompt || refineSending) return;
    refineSending = true;
    try {
      app.refine[project.id] = await api.post<RefineJob>(`/projects/${project.id}/refine`, { branch: b.branch, prompt, ...refineChoices[b.branch] });
      followUp = '';
    } catch (e) {
      toast('error', 'Could not send the follow-up', (e as Error).message);
    } finally {
      refineSending = false;
    }
  }

  async function stopRefine() {
    if (refineJob) await api.post(`/projects/${project.id}/refine/stop`).catch(() => {});
  }

  let reloadedFor = 0;
  $effect(() => {
    if (job && job.state !== 'running' && reloadedFor !== job.startedAt) {
      reloadedFor = job.startedAt;
      load();
    }
  });

  const chosen = $derived(view?.branches.filter((b) => selected.has(b.branch)) ?? []);
  const summary = $derived(view ? reviewSummary(view.branches, view.unpushed) : []);
  const totals = $derived({
    cards: chosen.reduce((n, b) => n + Math.max(1, b.cards.length), 0),
    commits: chosen.reduce((n, b) => n + b.commits.length, 0),
    files: new Set(chosen.flatMap((b) => b.files.map((f) => f.path))).size,
    added: chosen.reduce((n, b) => n + b.added, 0),
    removed: chosen.reduce((n, b) => n + b.removed, 0),
  });
  const base = $derived(view?.base ?? project.baseBranch);
  const canShip = $derived(!!view && !view.blocker && !running && !editing && !refineRunning && (chosen.length > 0 || (!!view.remote && view.unpushed.length > 0)));
  // Merging comes first and pushes nothing, so the merged result can be tried; pushing it is its own step.
  const actionLabel = $derived.by(() => {
    if (!view) return 'Merge';
    if (!chosen.length) return view.remote ? `Push ${plural(view.unpushed.length, 'commit')}` : 'Merge';
    return `Merge ${plural(totals.cards, 'card')} into ${base}`;
  });

  function toggle(branch: string) {
    if (view?.branches.find((b) => b.branch === branch)?.hold) return;
    discardingAll = null;
    const next = new Set(selected);
    if (next.has(branch)) next.delete(branch);
    else next.add(branch);
    selected = next;
  }

  /** Merge the picked cards without pushing, or with nothing picked, push what is on the base branch. */
  async function ship(branches = [...selected]) {
    sending = true;
    try {
      const j = await api.post<ShipJob>(`/projects/${project.id}/ship`, { branches, push: !branches.length });
      const current = app.ship[project.id];
      if (!current || current.startedAt < j.startedAt || (current.startedAt === j.startedAt && current.state === 'running')) app.ship[project.id] = j;
    } catch (e) {
      toast('error', branches.length ? 'Could not merge' : 'Could not push', (e as Error).message);
      load();
    } finally {
      sending = false;
    }
  }

  const fates = [
    ['backlog', 'To Backlog'],
    ['requeue', 'Redo it'],
    ['delete', 'Delete card'],
  ] as const;

  /** A fresh view after an edit, keeping what the user had picked. */
  function refreshed(v: ChangesView) {
    view = v;
    selected = new Set(v.branches.filter((b) => selected.has(b.branch) && !b.hold).map((b) => b.branch));
    // A branch that changed shows its files' changes afresh.
    diffs = {};
    shown = new Set();
  }

  /** Stop the merge that is running: what it merged so far is taken back. */
  async function cancelMerge() {
    cancelling = true;
    try {
      await api.post(`/projects/${project.id}/ship/cancel`);
    } catch (e) {
      toast('error', 'Could not cancel the merge', (e as Error).message);
    } finally {
      cancelling = false;
    }
  }

  /** Take the last merge back whole: the base branch returns to where it was and the cards to review. */
  async function undoMerge() {
    editing = true;
    try {
      const v = await api.post<ChangesView>(`/projects/${project.id}/undo-merge`);
      delete app.ship[project.id];
      refreshed(v);
      // The cards are in review again, ticked as when they were merged.
      selected = new Set(v.branches.filter((b) => b.ready && b.testsPassed !== false).map((b) => b.branch));
      knownBranches = new Set(v.branches.map((b) => b.branch));
      undoing = false;
      toast('info', 'Merge undone', `${base} is back where it was, and the cards are in review again.`);
    } catch (e) {
      toast('error', 'Could not undo the merge', (e as Error).message);
    } finally {
      editing = false;
    }
  }

  async function startReword(branch: string, c: { sha: string; subject: string }) {
    dropping = null;
    rewording = { branch, sha: c.sha, message: c.subject, loading: true };
    try {
      const { message } = await api.get<{ message: string }>(`/projects/${project.id}/commit-message?sha=${c.sha}`);
      if (rewording?.sha === c.sha) rewording = { ...rewording, message, loading: false };
    } catch {
      // The subject alone is still a fair start.
      if (rewording?.sha === c.sha) rewording = { ...rewording, loading: false };
    }
  }

  async function reword() {
    if (!rewording || !rewording.message.trim()) return;
    editing = true;
    try {
      refreshed(await api.post<ChangesView>(`/projects/${project.id}/reword-commit`, { branch: rewording.branch, sha: rewording.sha, message: rewording.message }));
      rewording = null;
    } catch (e) {
      toast('error', 'Could not change the message', (e as Error).message);
    } finally {
      editing = false;
    }
  }

  const diffKey = (branch: string, path: string) => `${branch}\n${path}`;
  /** Show or hide one file's changes; they are read the first time it is opened. */
  async function toggleDiff(branch: string, path: string) {
    const key = diffKey(branch, path);
    const next = new Set(shown);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    shown = next;
    if (!next.has(key) || diffs[key]) return;
    diffs[key] = 'loading';
    try {
      const d = await api.get<{ diff: string; truncated: boolean }>(`/projects/${project.id}/diff?branch=${encodeURIComponent(branch)}&file=${encodeURIComponent(path)}`);
      diffs[key] = { text: d.diff, truncated: d.truncated };
    } catch (e) {
      diffs[key] = { text: '', truncated: false, error: (e as Error).message };
    }
  }
  /** A diff's lines with what each is, for colouring: the file header is left out. */
  function diffLines(text: string): { kind: 'add' | 'del' | 'hunk' | 'ctx'; text: string }[] {
    const lines = text.split('\n');
    const from = lines.findIndex((l) => l.startsWith('@@'));
    return (from < 0 ? lines : lines.slice(from))
      .filter((l, i, all) => !(i === all.length - 1 && l === ''))
      .map((l) => ({ kind: l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx', text: l }));
  }

  async function discard(b: BranchChange, fate: CardFate) {
    editing = true;
    try {
      refreshed(await api.post<ChangesView>(`/projects/${project.id}/discard`, { branch: b.branch, card: fate }));
      discarding = null;
      const cards = plural(Math.max(1, b.cards.length), 'card');
      toast('info', 'Work discarded', fate === 'requeue' ? `${cards} back in This week` : fate === 'backlog' ? `${cards} moved to Backlog` : `${cards} deleted from the board`);
    } catch (e) {
      toast('error', 'Could not discard', (e as Error).message);
    } finally {
      editing = false;
    }
  }

  async function discardSelected(fate: CardFate) {
    const branches = chosen.map((b) => b.branch);
    const cards = plural(totals.cards, 'card');
    editing = true;
    try {
      refreshed(await api.post<ChangesView>(`/projects/${project.id}/discard-selected`, { branches, card: fate }));
      discardingAll = null;
      toast('info', 'Selected work discarded', fate === 'requeue' ? `${cards} back in This week` : fate === 'backlog' ? `${cards} moved to Backlog` : `${cards} deleted from the board`);
    } catch (e) {
      toast('error', 'Could not discard all selected work', (e as Error).message);
      // Some branches may have been discarded before Git failed. Keep the remaining selection accurate.
      discardingAll = null;
      try {
        refreshed(await api.get<ChangesView>(`/projects/${project.id}/changes`));
      } catch (refreshError) {
        loadError = (refreshError as Error).message;
      }
    } finally {
      editing = false;
    }
  }

  async function dropCommit(branch: string, sha: string) {
    editing = true;
    try {
      refreshed(await api.post<ChangesView>(`/projects/${project.id}/drop-commit`, { branch, sha }));
      dropping = null;
    } catch (e) {
      toast('error', 'Could not drop the commit', (e as Error).message);
    } finally {
      editing = false;
    }
  }

  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => () => clearTimeout(copiedTimer));
  async function copySha(sha: string) {
    if (await copyText(sha)) {
      copied = sha;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => copied === sha && (copied = null), 1400);
    }
  }

  async function revertCommit(sha: string) {
    editing = true;
    try {
      refreshed(await api.post<ChangesView>(`/projects/${project.id}/revert-commit`, { sha }));
      reverting = null;
      toast('info', 'Commit reverted', `An undo commit was added to ${base}. Push when ready.`);
    } catch (e) {
      toast('error', 'Could not revert the commit', (e as Error).message);
    } finally {
      editing = false;
    }
  }
</script>

{#snippet commitRow(c: { sha: string; subject: string }, b?: BranchChange)}
  {@const asking = !!b && dropping?.branch === b.branch && dropping.sha === c.sha}
  <li class="commit">
    <button type="button" class="sha" onclick={() => copySha(c.sha)} aria-label="Copy commit {c.sha}" title="Copy">{copied === c.sha ? 'copied' : c.sha}</button>
    <span class="subject" title={c.subject}>{c.subject}</span>
    {#if asking && b}
      <span class="ask">
        <span class="ask-q">Drop this commit?</span>
        <button type="button" class="btn btn-ghost btn-xs" onclick={() => (dropping = null)} disabled={editing}>Keep</button>
        <button type="button" class="btn btn-danger btn-xs" onclick={() => dropCommit(b.branch, c.sha)} disabled={!canEdit} aria-busy={editing || undefined}>
          {#if editing}<Spinner size={12} />{/if}Drop
        </button>
      </span>
    {:else if b}
      <button
        type="button"
        class="btn btn-ghost btn-icon btn-xs drop reword"
        onclick={() => startReword(b.branch, c)}
        disabled={!canEdit}
        aria-label="Change the message of commit {c.sha}: {c.subject}"
        title="Change this commit's message"><Icon name="pencil" size={13} /></button
      >
      {#if b.commits.length > 1}
      <button
        type="button"
        class="btn btn-ghost btn-icon btn-xs drop"
        onclick={() => (dropping = { branch: b.branch, sha: c.sha })}
        disabled={!canEdit}
        aria-label="Drop commit {c.sha}: {c.subject}"
        title="Drop this commit"><Icon name="trash" size={13} /></button
      >
      {/if}
    {:else if !b}
      <button type="button" class="btn btn-ghost btn-xs revert" onclick={() => (reverting = c)} disabled={!canEdit} aria-label="Revert commit {c.sha}: {c.subject}">Revert</button>
    {/if}
  </li>
  {#if b && rewording?.branch === b.branch && rewording.sha === c.sha}
    <li class="reword-box">
      <textarea
        class="input"
        rows="3"
        maxlength="5000"
        bind:value={rewording.message}
        aria-label="Message of commit {c.sha}"
        disabled={editing || rewording.loading}
        onkeydown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); reword(); } else if (e.key === 'Escape') { e.stopPropagation(); rewording = null; } }}
      ></textarea>
      <div class="drow">
        <span class="rhint">The first line is the subject. The card's reference is kept.</span>
        <span class="dbtns">
          <button type="button" class="btn btn-ghost btn-sm" onclick={() => (rewording = null)} disabled={editing}>Cancel</button>
          <button type="button" class="btn btn-primary btn-sm" onclick={reword} disabled={!canEdit || rewording.loading || !rewording.message.trim()} aria-busy={editing || undefined}>
            {#if editing}<Spinner size={14} />{/if}Save message
          </button>
        </span>
      </div>
    </li>
  {/if}
{/snippet}

<Dialog bind:open title="Review changes · {project.name}" size="lg" dismissible={!running && !editing} {onclose} id="ship">
  {#if loadError && !view}
    <ErrorState compact title="Couldn't load the changes" description={loadError} onretry={retry} {retrying} />
  {:else if !view}
    <div class="skel" aria-busy="true" aria-label="Loading changes">
      <Skeleton h={16} w="80%" />
      <Skeleton h={64} r={12} />
      <Skeleton h={64} r={12} />
    </div>
  {:else}
    <p class="intro">
      Merges the cards you pick into <code>{base}</code>, keeping each card's own commits (no merge commits), and runs the tests.
      {#if view.remote}Nothing is pushed yet: try the merged result, then push it to <code>{view.remote}</code>.
      {:else}This repo has no remote, so nothing is pushed.{/if}
      {#if view.startsFrom}<code>{base}</code> doesn't exist here yet, so it's created from <code>{view.startsFrom}</code>.{/if}
    </p>

    {#if summary.length}
      <section class="overview well" aria-labelledby="review-summary">
        <h3 id="review-summary">Summary of changes</h3>
        <ReviewSummary items={summary} />
      </section>
    {/if}

    {#if loadError}
      <div class="callout warn" role="alert"><Icon name="alert" size={16} /><span>Couldn't refresh: {loadError}</span></div>
    {/if}

    {#if view.blocker && !running}
      <div class="callout warn"><Icon name="alert" size={16} /><span>{view.blocker}</span></div>
    {/if}

    {#if conflicts.length}
      <div class="callout warn" role="alert"><Icon name="alert" size={16} /><span><strong>Merge conflicts need attention.</strong> {plural(conflicts.length, 'branch')} could not be merged by Clauto, with or without the AI's help. Choose <strong>Resolve conflicts</strong> on the affected cards below, then refresh and retry.</span></div>
    {/if}

    {#if job}
      <div class="well job" class:ok={job.state === 'done'} class:bad={job.state === 'error'} aria-live="polite">
        {#if job.state === 'running'}
          <div class="jl">
            <Spinner size={16} label="Working" />{#key job.step}<span class="jstep" in:fade={{ duration: fadeDur(140) }}>{job.cancelling ? 'cancelling' : job.step}…</span>{/key}
            {#if !job.step.startsWith('pushing') && job.step !== 'finished'}
              <button type="button" class="btn btn-ghost btn-xs jcancel" onclick={cancelMerge} disabled={cancelling || job.cancelling} title="Stop the merge and put everything back">
                <Icon name="close" size={12} />{job.cancelling ? 'Cancelling' : 'Cancel'}
              </button>
            {/if}
          </div>
        {:else}
          <div class="jl strong">
            {#if job.state === 'done'}<span class="ji good"><Icon name="circle-check" size={18} /></span>
            {:else}<span class="ji bad"><Icon name="circle-x" size={18} /></span>{/if}
            <span>
              {#if job.conflicts.length}Merge conflicts need attention.
              {:else if job.merged.length}{plural(job.merged.length, 'card')} merged into <code>{base}</code>{job.pushed ? ' and pushed' : ''}.{#if !job.push && !job.pushed && view.remote}
                  Try the merged result, then push it.{/if}
              {:else if job.pushed}Pushed <code>{base}</code>.
              {:else}Nothing was merged.{/if}
            </span>
          </div>
          {#if job.error}<p class="jsub err">{job.error}</p>{/if}
          {#if job.output}
            <details class="jout">
              <summary><Icon name="chevron" size={12} />What the tests printed</summary>
              <pre>{job.output}</pre>
            </details>
          {/if}
          <!-- The merged result is tried from the commits listed below, next to Push and Undo merge. -->
          {#if job.resolved?.length}<p class="jsub">Clauto resolved merge conflicts in {plural(job.resolved.length, 'branch')} with AI before merging; the tests ran on the result.</p>{/if}
          {#if job.conflicts.length}
            <p class="jsub">{plural(job.conflicts.length, 'branch')} could not be merged in this attempt. {#if job.merged.length}{plural(job.merged.length, 'card')} merged into <code>{base}</code>{job.pushed ? ' and pushed' : ''}.{:else}No cards were merged.{/if}</p>
          {/if}
        {/if}
      </div>
    {/if}

    {#if view.unpushed.length}
      <SectionHeading title={view.remote ? `On ${base}, not pushed yet` : `Merged into ${base}`} count={view.unpushed.length} level={3}>
        {#snippet right()}
          <span class="pushbar">
            {#if view?.undo}
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => { undoing = !undoing; reverting = null; }} disabled={!canEdit} aria-expanded={undoing} title="Take the last merge back: the cards return to review">
                <Icon name="undo" size={14} />Undo merge
              </button>
            {/if}
            <TryButton {project} branch={base} title="merged result on {base}" />
            {#if view?.remote}
              <button type="button" class="btn btn-primary btn-sm" onclick={() => ship([])} disabled={!canEdit} aria-busy={running || undefined}>
                <Icon name="arrow-up" size={14} />Push to {view.remote}
              </button>
            {/if}
          </span>
        {/snippet}
      </SectionHeading>
      {#if undoing && view.undo}
        <div class="revert-confirm" role="group" aria-label="Confirm undoing the merge">
          <p>
            Undo the last merge? <code>{base}</code> goes back to where it was before it: {plural(view.undo.commits, 'commit')} from {plural(view.undo.cards.length, 'card')} ({view.undo.cards.join(', ')}).
            The work is not lost: its {view.undo.cards.length === 1 ? 'branch comes back and the card returns' : 'branches come back and the cards return'} to review, to refine or merge again. Nothing was pushed.
          </p>
          <div class="drow">
            <span class="dbtns">
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => (undoing = false)} disabled={editing}>Keep the merge</button>
              <button type="button" class="btn btn-danger-solid btn-sm" onclick={undoMerge} disabled={!canEdit} aria-busy={editing || undefined}>
                {#if editing}<Spinner size={14} />{/if}Undo merge
              </button>
            </span>
          </div>
        </div>
      {/if}
      <ul class="commits">{#each view.unpushed as c (c.sha)}{@render commitRow(c)}{/each}</ul>
      {#if reverting}
        <div class="revert-confirm" role="group" aria-label="Confirm revert">
          <p>Revert <code>{reverting.sha}</code> ({reverting.subject})? This adds a new commit on <code>{base}</code> that undoes its changes. Both commits remain in the history. Nothing is pushed yet.</p>
          <div class="drow">
            <span class="dbtns">
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => (reverting = null)} disabled={editing}>Cancel</button>
              <button type="button" class="btn btn-danger-solid btn-sm" onclick={() => revertCommit(reverting!.sha)} disabled={!canEdit} aria-busy={editing || undefined}>
                {#if editing}<Spinner size={14} />{/if}Revert commit
              </button>
            </span>
          </div>
        </div>
      {/if}
    {/if}

    {#if view.branches.length}
      <SectionHeading title="Finished cards" count={view.branches.length} level={3}>
        {#snippet right()}
          <button
            type="button"
            class="btn btn-danger btn-sm"
            onclick={() => { discardingAll = discardingAll === null ? 'backlog' : null; discarding = null; }}
            disabled={!canEdit || !chosen.length}
            aria-expanded={discardingAll !== null}
          ><Icon name="trash" size={14} />Discard selected{chosen.length ? ` (${totals.cards})` : ''}</button>
        {/snippet}
      </SectionHeading>
      {#if discardingAll !== null && chosen.length}
        <div class="discard bulk-discard" role="group" aria-label="Discard selected cards">
          <p>
            Discard {plural(totals.cards, 'selected card')}? This throws away {plural(totals.commits, 'commit')} and deletes {plural(chosen.length, 'branch')}, including pushed copies.
            {#if discardingAll === 'requeue'}The selected cards go back to This week, so {simple() ? 'you can run them again' : 'autopilot does them again'}.
            {:else if discardingAll === 'backlog'}The selected cards move to Backlog.
            {:else}The selected cards are deleted from the board.{/if}
          </p>
          <div class="drow">
            <Segmented size="sm" label="Then the selected cards" options={fates} bind:value={discardingAll} disabled={editing} />
            <span class="dbtns">
              <button type="button" class="btn btn-ghost btn-sm" onclick={() => (discardingAll = null)} disabled={editing}>Keep them</button>
              <button type="button" class="btn btn-danger-solid btn-sm" onclick={() => discardSelected(discardingAll!)} disabled={!canEdit} aria-busy={editing || undefined}>
                {#if editing}<Spinner size={14} />{/if}Discard {plural(totals.cards, 'card')}
              </button>
            </span>
          </div>
        </div>
      {/if}
      <ul class="cards">
        {#each view.branches as b (b.branch)}
          {@const on = selected.has(b.branch)}
          {@const asking = discarding?.branch === b.branch}
          <li class="bcard" class:off={!on}>
            <div class="bhead">
              <label class="bpick">
                <input type="checkbox" checked={on} onchange={() => toggle(b.branch)} disabled={running || editing || !!b.hold} title={b.hold ? `Can't be merged yet: ${b.hold}` : undefined} />
                <span class="bmain">
                  <span class="btitle">{b.title}</span>
                  <span class="bmeta">
                    <LaneChip lane={b.lane} />
                    <code class="tag bname" title="Branch">{b.branch}</code>
                    {#if b.conflict}<span class="tag tag-critical"><Icon name="alert" size={12} />merge conflict</span>{/if}
                    {#if b.testsPassed === true}<span class="tag tag-good"><Icon name="check" size={12} />tests pass</span>
                    {:else if b.testsPassed === false}<span class="tag tag-critical"><Icon name="alert" size={12} />tests failed</span>{/if}
                  </span>
                </span>
                <span class="diff tabular"><span class="add">+{b.added}</span> <span class="del">−{b.removed}</span></span>
              </label>
              <TryButton {project} branch={b.branch} title={b.title} />
              <button
                type="button"
                class="btn btn-secondary btn-sm refine-btn"
                onclick={() => { refining = refining === b.branch ? null : b.branch; discarding = null; }}
                aria-expanded={refining === b.branch}
                aria-label="Refine {b.title}"
                title="Prompt more on this card before merging it"
              ><Icon name="pencil" size={14} /><span class="lbl">Refine</span></button>
              <button
                type="button"
                class="btn btn-ghost btn-icon btn-sm"
                onclick={() => { discarding = asking ? null : { branch: b.branch, fate: 'backlog' }; discardingAll = null; }}
                disabled={editing || (!canEdit && !asking)}
                aria-expanded={asking}
                aria-label="Discard {b.title}"
                title="Discard this work"><Icon name="trash" size={15} /></button
              >
            </div>
            {#if b.conflict}
              <MergeConflictHelp conflict={b.conflict} refreshing={retrying || running || editing || refineRunning} onrefresh={retry} />
            {/if}
            {#if asking && discarding}
              <div class="discard" role="group" aria-label="Discard {b.title}">
                <p>
                  Throws away {plural(b.commits.length, 'commit')} and deletes <code>{b.branch}</code>, including pushed copies.
                  {#if b.cards.length > 1}This discards {plural(b.cards.length, 'card')}: {b.cards.map((c) => c.title).join(', ')}.{/if}
                  {#if discarding.fate === 'requeue'}{b.cards.length > 1 ? 'The cards go' : 'The card goes'} back to This week, so {simple() ? 'you can run' : 'autopilot does'} {b.cards.length > 1 ? 'them' : 'it'} again.
                  {:else if discarding.fate === 'backlog'}{b.cards.length > 1 ? 'The cards move' : 'The card moves'} to Backlog.
                  {:else}{b.cards.length > 1 ? 'The cards are' : 'The card is'} deleted from the board.{/if}
                </p>
                <div class="drow">
                  <Segmented size="sm" label="Then the card" options={fates} bind:value={discarding.fate} disabled={editing} />
                  <span class="dbtns">
                    <button type="button" class="btn btn-ghost btn-sm" onclick={() => (discarding = null)} disabled={editing}>Keep it</button>
                    <button type="button" class="btn btn-danger-solid btn-sm" onclick={() => discard(b, discarding!.fate)} disabled={!canEdit} aria-busy={editing || undefined}>
                      {#if editing}<Spinner size={14} />{/if}Discard
                    </button>
                  </span>
                </div>
              </div>
            {/if}
            {#if refining === b.branch}
              {@const mine = refineJob?.branch === b.branch ? refineJob : null}
              <div class="refine" role="group" aria-label="Refine {b.title}">
                {#if mine}
                  <div class="rstat" aria-live="polite">
                    {#if mine.state === 'queued'}
                      <span class="ji"><Icon name="clock" size={16} /></span><span>Queued: {mine.step}, then it runs.</span>
                      <button type="button" class="btn btn-ghost btn-xs" onclick={stopRefine}><Icon name="close" size={12} />Cancel</button>
                    {:else if mine.state === 'running'}
                      <Spinner size={14} label="Working" /><span>{mine.step}…</span>
                      <button type="button" class="btn btn-ghost btn-xs" onclick={stopRefine}><Icon name="stop" size={12} />Stop</button>
                    {:else if mine.state === 'done'}
                      <span class="ji good"><Icon name="circle-check" size={16} /></span>
                      <span>Done{mine.testsPassed ? ' · tests pass' : ''} · {plural(mine.commits, 'commit')} added</span>
                    {:else}
                      <span class="ji bad"><Icon name="circle-x" size={16} /></span><span>{mine.error}</span>
                    {/if}
                    {#if mine.runId}<a class="btn btn-ghost btn-xs rlink" href="#/runs/{mine.runId}">Details</a>{/if}
                  </div>
                {:else}
                  <p class="rhint">Say what to change. The result is committed on <code>{b.branch}</code> and tested again.</p>
                {/if}
                {#if !mine || (mine.state !== 'running' && mine.state !== 'queued')}
                  {#if b.refineChoice && refineChoices[b.branch]}
                    <RungPicker
                      bind:rung={refineChoices[b.branch]}
                      id="refine-{b.cardId ?? b.branch}"
                      options={refineModels[b.refineChoice.provider]?.models ?? []}
                      efforts={providerEfforts(b.refineChoice.provider)}
                      label="follow-up on {b.title}"
                      disabled={refineSending}
                    />
                    {#if refineModels[b.refineChoice.provider]?.error}
                      <p class="rwarn">Couldn't load the model list. Choose “Other model…” to enter a name.</p>
                    {/if}
                  {/if}
                  <textarea
                    class="input"
                    rows="3"
                    bind:value={followUp}
                    placeholder={mine ? 'Anything else to change?' : 'e.g. Use the same button style as the settings page, and keep the list sorted by date.'}
                    aria-label="Follow-up prompt for {b.title}"
                    disabled={refineSending}
                    onkeydown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); refine(b); } }}
                  ></textarea>
                  <div class="drow">
                    {#if view.refineBlocker && !refineRunning}<span class="rwarn">{view.refineBlocker}</span>
                    {:else if view.refineWait && !refineRunning}<span class="rwait">Waits for {view.refineWait}, then runs.</span>{/if}
                    <span class="dbtns">
                      <button type="button" class="btn btn-ghost btn-sm" onclick={() => (refining = null)} disabled={refineSending}>Close</button>
                      <button type="button" class="btn btn-primary btn-sm" onclick={() => refine(b)} disabled={!followUp.trim() || !canRefine || refineSending} aria-busy={refineSending || undefined}>
                        {#if refineSending}<Spinner size={14} />{:else}<Icon name="send" size={14} />{/if}{mine ? 'Prompt again' : 'Send follow-up'}
                      </button>
                    </span>
                  </div>
                {/if}
              </div>
            {/if}
            <div class="bbody">
              {#if b.cards.length > 1}
                <ul class="related">
                  {#each b.cards as c (c.cardId)}<li><span class="ctitle">{c.title}</span>{#if c.summary}<span class="csum">{c.summary}</span>{/if}</li>{/each}
                </ul>
              {/if}
              {#if b.hold}<p class="wip"><Icon name="alert" size={13} />Can't be merged yet: {b.hold}. Refine it here, or {simple() ? 'continue the card from its board' : 'let autopilot finish the card'}.</p>
              {:else if b.testsPassed === false}<p class="wip"><Icon name="alert" size={13} />Its tests failed, so it isn't ticked. Refine it, or tick it to merge it anyway: the tests run again on the merged result.</p>{/if}
              {#if b.commits.length}<ul class="commits">{#each b.commits as c (c.sha)}{@render commitRow(c, b)}{/each}</ul>{/if}
              {#if b.files.length}
                <details class="files">
                  <summary><Icon name="chevron" size={12} />{plural(b.files.length, 'file')} changed</summary>
                  <ul>
                    {#each b.files as f (f.path)}
                      {@const key = diffKey(b.branch, f.path)}
                      {@const d = diffs[key]}
                      <li class="frow">
                        {#if f.added === null}
                          <span class="fp" title={f.path}><bdi>{f.path}</bdi></span>
                        {:else}
                          <button type="button" class="fp fbtn" title="Show what changed in {f.path}" aria-expanded={shown.has(key)} onclick={() => toggleDiff(b.branch, f.path)}><bdi>{f.path}</bdi></button>
                        {/if}
                        <span class="fs tabular">{f.added === null ? 'binary' : `+${f.added} −${f.removed}`}</span>
                      </li>
                      {#if shown.has(key)}
                        <li class="fdiff">
                          {#if !d || d === 'loading'}<span class="dnote"><Spinner size={12} /> Reading the changes…</span>
                          {:else if d.error}<span class="dnote">Couldn't read the changes: {d.error}</span>
                          {:else if !d.text.trim()}<span class="dnote">No text changes to show.</span>
                          {:else}
                            <pre aria-label="Changes in {f.path}">{#each diffLines(d.text) as l, i (i)}<span class="dl {l.kind}">{l.text}
</span>{/each}</pre>
                            {#if d.truncated}<span class="dnote">The rest is left out: the change is too long to show here.</span>{/if}
                          {/if}
                        </li>
                      {/if}
                    {/each}
                  </ul>
                </details>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {:else if !view.unpushed.length}
      <p class="none">
        Nothing to review. Finished cards show up here once {simple() ? 'a card you run reaches' : 'autopilot moves them to'} Testing{view.remote ? `, and anything on ${base} that isn’t pushed yet shows up too` : ''}.
      </p>
    {/if}
  {/if}

  {#snippet footer()}
    <p class="totals" aria-live="polite">
      {#if chosen.length}<span class="tabular">{plural(totals.cards, 'card')} · {plural(totals.commits, 'commit')} · {plural(totals.files, 'file')} · <span class="add">+{totals.added}</span> <span class="del">−{totals.removed}</span></span>
      {:else}Not ready yet? The work stays on its branches until you merge it.{/if}
    </p>
    <button type="button" class="btn btn-ghost" onclick={() => (open = false)} disabled={running || editing}>Not yet</button>
    <button type="button" class="btn btn-primary" onclick={() => ship()} disabled={!canShip} aria-busy={running || undefined}>
      {#if running}<Spinner size={16} />{:else}<Icon name="git-merge" size={16} />{/if}{actionLabel}
    </button>
  {/snippet}
</Dialog>

<style>
  .overview { margin-bottom: 16px; padding: 14px; }
  .overview h3 { font-size: calc(14px * var(--fs, 1)); font-weight: 600; margin: 0 0 8px; }
  /* Tailwind's reset zeroes the UA `margin: auto` that centres a modal <dialog> (see foundationRequests). */
  :global(dialog.dlg:not(.sheet)) {
    margin: auto;
  }
  .skel {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-top: 4px;
  }
  .intro {
    max-width: 62ch;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-2);
  }
  code {
    font-family: var(--font-mono);
    font-size: 0.92em;
    color: var(--ink-1);
    overflow-wrap: anywhere;
  }
  .callout {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
  }
  .callout :global(svg) {
    flex-shrink: 0;
    margin-top: 1px;
  }
  .callout span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .callout.warn {
    background: var(--warning-wash);
    color: var(--warning-ink);
  }
  .job {
    margin-top: 12px;
    padding: 12px 14px;
    font-size: calc(14px * var(--fs, 1));
  }
  .jl {
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }
  .jl.strong {
    font-weight: 550;
  }
  .ji.good {
    color: var(--good-ink);
  }
  .ji.bad {
    color: var(--critical-ink);
  }
  .jsub {
    margin-top: 6px;
    padding-left: 28px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .jsub.err {
    color: var(--critical-ink);
  }
  .pushbar {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .commits {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .commit {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
  }
  .sha {
    flex-shrink: 0;
    padding: 0 4px;
    margin-left: -4px;
    border-radius: var(--r-xs);
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .sha:hover {
    background: var(--hover);
    color: var(--ink-1);
  }
  .subject {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cards {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .bcard {
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface-1);
    min-width: 0;
    transition: opacity var(--dur-2);
  }
  .bcard.off .bbody {
    opacity: 0.7;
  }
  .bhead {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    padding: 12px 8px 12px 14px;
  }
  .bhead > .btn {
    flex-shrink: 0;
    margin-top: -6px;
    color: var(--ink-3);
  }
  .bhead > :global(.try),
  .bhead > .btn.refine-btn {
    margin-top: -6px;
  }
  .bhead > .btn.refine-btn {
    color: var(--ink-1);
  }
  .bhead > .btn.refine-btn:hover:not(:disabled),
  .bhead > .btn.refine-btn[aria-expanded='true'] {
    background: var(--hover);
    color: var(--ink-1);
  }
  .refine {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 0 14px 12px 44px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--surface-2, var(--hover));
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    min-width: 0;
  }
  .refine textarea {
    min-height: 72px;
  }
  .rhint,
  .rwait {
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .rstat {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .rlink {
    margin-left: auto;
  }
  .rwarn {
    color: var(--warning-ink);
    overflow-wrap: anywhere;
  }
  .bhead > .btn:hover:not(:disabled),
  .bhead > .btn[aria-expanded='true'] {
    background: var(--critical-wash);
    color: var(--critical-ink);
  }
  .bpick {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    flex: 1;
    min-width: 0;
    cursor: pointer;
  }
  .bpick input {
    flex-shrink: 0;
    width: 18px;
    height: 18px;
    margin-top: 1px;
    accent-color: var(--ink-1);
  }
  .bmain {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
    min-width: 0;
  }
  .btitle {
    font-size: calc(14px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    font-weight: 550;
    overflow-wrap: anywhere;
  }
  .bmeta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .bmeta .tag :global(svg) {
    margin-left: -2px;
  }
  .diff {
    flex-shrink: 0;
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(20px * var(--fs, 1));
    color: var(--ink-3);
  }
  .add {
    color: var(--good-ink);
  }
  .del {
    color: var(--critical-ink);
  }
  .discard {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 0 14px 12px 44px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--critical-wash);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    color: var(--ink-1);
  }
  .drow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .bulk-discard {
    margin: 0 0 12px;
  }
  .dbtns {
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
  .drop {
    flex-shrink: 0;
    width: 24px;
    min-height: 24px;
    margin: -2px 0 -2px auto;
    color: var(--ink-3);
    opacity: 0;
  }
  .revert {
    flex-shrink: 0;
    margin-left: auto;
  }
  .revert-confirm {
    margin-top: 10px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--critical-wash);
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    overflow-wrap: anywhere;
  }
  .revert-confirm .drow {
    margin-top: 8px;
  }
  .commit:hover .drop,
  .drop:focus-visible {
    opacity: 1;
  }
  .drop:hover:not(:disabled) {
    background: var(--critical-wash);
    color: var(--critical-ink);
  }
  .ask {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    margin: -2px 0 -2px auto;
    font-size: calc(12px * var(--fs, 1));
  }
  .ask-q {
    color: var(--critical-ink);
    margin-right: 2px;
  }
  .ask .btn {
    min-height: 24px;
    padding: 0 8px;
    font-size: calc(12px * var(--fs, 1));
  }
  .bbody {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 0 14px 12px 44px;
    min-width: 0;
  }
  .bbody:empty {
    display: none;
  }
  .bname {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-2);
    max-width: 100%;
  }
  .related {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding-left: 18px;
  }
  .related li {
    display: flex;
    flex-direction: column;
  }
  .csum {
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-3);
    overflow-wrap: anywhere;
  }
  .ctitle {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    font-weight: 550;
    overflow-wrap: anywhere;
  }
  .wip {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--warning-ink);
  }
  .files summary {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 24px;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
    cursor: pointer;
    list-style: none;
    border-radius: var(--r-xs);
  }
  .files summary::-webkit-details-marker {
    display: none;
  }
  .files summary:hover {
    color: var(--ink-1);
  }
  .files summary :global(svg) {
    transition: transform var(--dur-2) var(--ease-out);
  }
  .files[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .files ul {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-top: 6px;
  }
  .files li {
    display: flex;
    gap: 12px;
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
  }
  .fp {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
  }
  .fs {
    flex-shrink: 0;
    color: var(--ink-3);
  }
  .frow {
    align-items: baseline;
  }
  .fbtn {
    text-align: left;
    border-radius: var(--r-xs);
    cursor: pointer;
  }
  .fbtn:hover,
  .fbtn[aria-expanded='true'] {
    color: var(--ink-1);
    text-decoration: underline;
  }
  .fdiff {
    display: block !important;
    min-width: 0;
  }
  .fdiff pre,
  .jout pre {
    max-height: 320px;
    margin: 2px 0 6px;
    padding: 8px 10px;
    overflow: auto;
    border-radius: var(--r-md);
    background: var(--surface-3);
    font-family: var(--font-mono);
    font-size: calc(12px * var(--fs, 1));
    line-height: calc(17px * var(--fs, 1));
    color: var(--ink-2);
    white-space: pre;
  }
  .dl.add {
    color: var(--good-ink);
  }
  .dl.del {
    color: var(--critical-ink);
  }
  .dl.hunk {
    color: var(--ink-3);
  }
  .dnote {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 0 6px;
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .jstep {
    flex: 1;
    min-width: 0;
  }
  .jcancel {
    flex-shrink: 0;
    margin: -2px 0;
  }
  .jout {
    margin-top: 6px;
    padding-left: 28px;
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-2);
  }
  .jout summary {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
    list-style: none;
  }
  .jout summary::-webkit-details-marker {
    display: none;
  }
  .jout[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  .reword-box {
    display: grid;
    gap: 8px;
    margin: 4px 0 8px;
  }
  .reword-box textarea {
    width: 100%;
    font-family: var(--font-mono);
    font-size: calc(12.5px * var(--fs, 1));
  }
  .drop.reword {
    margin-left: auto;
  }
  .drop.reword + .drop {
    margin-left: 0;
  }
  .drop.reword:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink-1);
  }
  .rhint {
    font-size: calc(12px * var(--fs, 1));
    color: var(--ink-3);
  }
  .none {
    padding: 28px 0;
    text-align: center;
    font-size: calc(14px * var(--fs, 1));
    color: var(--ink-2);
  }
  .totals {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0 auto 0 0;
    align-self: center;
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
  @media (max-width: 767.98px) {
    .totals {
      flex-basis: 100%;
    }
    .bbody {
      padding-left: 14px;
    }
    .bhead {
      padding: 12px 8px 12px 12px;
    }
    .discard,
    .refine {
      margin-left: 12px;
      margin-right: 12px;
    }
    .refine-btn .lbl {
      display: none;
    }
  }
  @media (pointer: coarse) {
    .drop {
      opacity: 1;
    }
    .sha {
      min-height: 28px;
    }
    .bpick input {
      width: 22px;
      height: 22px;
    }
  }
</style>
