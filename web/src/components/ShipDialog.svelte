<script lang="ts">
  import { onMount } from 'svelte';
  import { fade } from 'svelte/transition';
  import type { ChangesView, Project, ShipJob } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { copyText } from '../lib/clipboard.ts';
  import { fadeDur } from '../lib/motion.svelte.ts';
  import { plural } from '../lib/format.ts';
  import Dialog from '../ui/Dialog.svelte';
  import SectionHeading from '../ui/SectionHeading.svelte';
  import ErrorState from '../ui/ErrorState.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import Icon from './Icon.svelte';
  import LaneChip from './LaneChip.svelte';

  // Review & push: pick the finished cards, merge them into the base branch and push. Frozen props.
  let { project, onclose }: { project: Project; onclose: () => void } = $props();

  let open = $state(true);
  let view = $state<ChangesView | null>(null);
  let loadError = $state<string | null>(null);
  let retrying = $state(false);
  let selected = $state<Set<string>>(new Set());
  let startedAt = $state<number | null>(null);
  let sending = $state(false);
  let copied = $state<string | null>(null);

  onMount(() => {
    load();
  });

  async function load() {
    try {
      view = await api.get<ChangesView>(`/projects/${project.id}/changes`);
      selected = new Set(view.branches.filter((b) => b.ready).map((b) => b.branch));
      if (view.job?.state === 'running') startedAt = view.job.startedAt;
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

  // The job this dialog started (or found running), kept live by the event stream.
  const job = $derived<ShipJob | null>(startedAt !== null && app.ship[project.id]?.startedAt === startedAt ? app.ship[project.id] : null);
  const running = $derived(sending || job?.state === 'running');

  let reloadedFor = 0;
  $effect(() => {
    if (job && job.state !== 'running' && reloadedFor !== job.startedAt) {
      reloadedFor = job.startedAt;
      load();
    }
  });

  const chosen = $derived(view?.branches.filter((b) => selected.has(b.branch)) ?? []);
  const totals = $derived({
    cards: chosen.reduce((n, b) => n + Math.max(1, b.cards.length), 0),
    commits: chosen.reduce((n, b) => n + b.commits.length, 0),
    files: new Set(chosen.flatMap((b) => b.files.map((f) => f.path))).size,
    added: chosen.reduce((n, b) => n + b.added, 0),
    removed: chosen.reduce((n, b) => n + b.removed, 0),
  });
  const base = $derived(view?.base ?? project.baseBranch);
  const canShip = $derived(!!view && !view.blocker && !running && (chosen.length > 0 || (!!view.remote && view.unpushed.length > 0)));
  const actionLabel = $derived.by(() => {
    if (!view) return 'Merge & push';
    if (!chosen.length) return `Push ${plural(view.unpushed.length, 'commit')}`;
    const cards = plural(totals.cards, 'card');
    return view.remote ? `Merge ${cards} & push` : `Merge ${cards} into ${base}`;
  });

  function toggle(branch: string) {
    const next = new Set(selected);
    if (next.has(branch)) next.delete(branch);
    else next.add(branch);
    selected = next;
  }

  async function ship() {
    sending = true;
    try {
      const j = await api.post<ShipJob>(`/projects/${project.id}/ship`, { branches: [...selected] });
      app.ship[project.id] = j;
      startedAt = j.startedAt;
    } catch (e) {
      toast('error', 'Could not merge', (e as Error).message);
      load();
    } finally {
      sending = false;
    }
  }

  async function copySha(sha: string) {
    if (await copyText(sha)) {
      copied = sha;
      setTimeout(() => copied === sha && (copied = null), 1400);
    }
  }
</script>

{#snippet commitRow(c: { sha: string; subject: string })}
  <li class="commit">
    <button type="button" class="sha" onclick={() => copySha(c.sha)} aria-label="Copy commit {c.sha}" title="Copy">{copied === c.sha ? 'copied' : c.sha}</button>
    <span class="subject" title={c.subject}>{c.subject}</span>
  </li>
{/snippet}

<Dialog bind:open title="Review changes · {project.name}" size="lg" dismissible={!running} {onclose} id="ship">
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
      {#if view.remote}Merges the cards you pick into <code>{base}</code> (no merge commits), runs the tests and pushes to <code>{view.remote}</code>.
      {:else}This repo has no remote, so the cards you pick are merged into <code>{base}</code> only.{/if}
      {#if view.startsFrom}<code>{base}</code> doesn't exist here yet, so it's created from <code>{view.startsFrom}</code>.{/if}
    </p>

    {#if loadError}
      <div class="callout warn" role="alert"><Icon name="alert" size={16} /><span>Couldn't refresh: {loadError}</span></div>
    {/if}

    {#if view.blocker && !running}
      <div class="callout warn"><Icon name="alert" size={16} /><span>{view.blocker}</span></div>
    {/if}

    {#if job}
      <div class="well job" class:ok={job.state === 'done'} class:bad={job.state === 'error'} aria-live="polite">
        {#if job.state === 'running'}
          <div class="jl"><Spinner size={16} label="Working" />{#key job.step}<span in:fade={{ duration: fadeDur(140) }}>{job.step}…</span>{/key}</div>
        {:else}
          <div class="jl strong">
            {#if job.state === 'done'}<span class="ji good"><Icon name="circle-check" size={18} /></span>
            {:else}<span class="ji bad"><Icon name="circle-x" size={18} /></span>{/if}
            <span>
              {#if job.merged.length}{plural(job.merged.length, 'card')} merged into <code>{base}</code>{job.pushed ? ' and pushed' : ''}.
              {:else if job.pushed}Pushed <code>{base}</code>.
              {:else}Nothing was merged.{/if}
            </span>
          </div>
          {#if job.error}<p class="jsub err">{job.error}</p>{/if}
          {#each job.conflicts as c (c.branch)}
            <p class="jsub"><code>{c.branch}</code> was skipped: {c.reason}. Its card stays where it is.</p>
          {/each}
        {/if}
      </div>
    {/if}

    {#if view.unpushed.length}
      <SectionHeading title="On {base}, not pushed yet" count={view.unpushed.length} level={3} />
      <ul class="commits">{#each view.unpushed as c (c.sha)}{@render commitRow(c)}{/each}</ul>
    {/if}

    {#if view.branches.length}
      <SectionHeading title="Finished cards" count={view.branches.length} level={3} />
      <ul class="cards">
        {#each view.branches as b (b.branch)}
          {@const on = selected.has(b.branch)}
          <li class="bcard" class:off={!on}>
            <label class="bhead">
              <input type="checkbox" checked={on} onchange={() => toggle(b.branch)} disabled={running} />
              <span class="bmain">
                <span class="btitle">{b.title}</span>
                <span class="bmeta">
                  <LaneChip lane={b.lane} />
                  <code class="tag bname" title="Branch">{b.branch}</code>
                  {#if b.testsPassed === true}<span class="tag tag-good"><Icon name="check" size={12} />tests pass</span>
                  {:else if b.testsPassed === false}<span class="tag tag-critical"><Icon name="alert" size={12} />tests failed</span>{/if}
                </span>
              </span>
              <span class="diff tabular"><span class="add">+{b.added}</span> <span class="del">−{b.removed}</span></span>
            </label>
            <div class="bbody">
              {#if b.cards.length > 1}
                <p class="sum">Related cards, done on one branch so they merge together.</p>
                <ul class="related">
                  {#each b.cards as c (c.cardId)}
                    <li><span class="ctitle">{c.title}</span>{#if c.summary}<span class="sum">{c.summary}</span>{/if}</li>
                  {/each}
                </ul>
              {:else if b.summary}<p class="sum">{b.summary}</p>{/if}
              {#if b.wip}<p class="wip"><Icon name="alert" size={13} />Includes work in progress from a blocked round.</p>{/if}
              {#if b.commits.length}<ul class="commits">{#each b.commits as c (c.sha)}{@render commitRow(c)}{/each}</ul>{/if}
              {#if b.files.length}
                <details class="files">
                  <summary><Icon name="chevron" size={12} />{plural(b.files.length, 'file')} changed</summary>
                  <ul>
                    {#each b.files as f (f.path)}
                      <li>
                        <span class="fp" title={f.path}><bdi>{f.path}</bdi></span>
                        <span class="fs tabular">{f.added === null ? 'binary' : `+${f.added} −${f.removed}`}</span>
                      </li>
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
        Nothing to review. Finished cards show up here once autopilot moves them to Testing{view.remote ? `, and anything on ${base} that isn’t pushed yet shows up too` : ''}.
      </p>
    {/if}
  {/if}

  {#snippet footer()}
    <p class="totals" aria-live="polite">
      {#if chosen.length}<span class="tabular">{plural(totals.cards, 'card')} · {plural(totals.commits, 'commit')} · {plural(totals.files, 'file')} · <span class="add">+{totals.added}</span> <span class="del">−{totals.removed}</span></span>
      {:else}Not ready yet? The work stays on its branches until you push.{/if}
    </p>
    <button type="button" class="btn btn-ghost" onclick={() => (open = false)} disabled={running}>Not yet</button>
    <button type="button" class="btn btn-primary" onclick={ship} disabled={!canShip} aria-busy={running || undefined}>
      {#if running}<Spinner size={16} />{:else}<Icon name="git-merge" size={16} />{/if}{actionLabel}
    </button>
  {/snippet}
</Dialog>

<style>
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
    font-size: 13px;
    line-height: 19px;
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
    font-size: 13px;
    line-height: 19px;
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
    font-size: 14px;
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
    font-size: 13px;
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }
  .jsub.err {
    color: var(--critical-ink);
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
    font-size: 13px;
    line-height: 20px;
  }
  .sha {
    flex-shrink: 0;
    padding: 0 4px;
    margin-left: -4px;
    border-radius: var(--r-xs);
    font-family: var(--font-mono);
    font-size: 12px;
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
    gap: 12px;
    padding: 12px 14px;
    cursor: pointer;
  }
  .bhead input {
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
    font-size: 14px;
    line-height: 20px;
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
    font-size: 12px;
    line-height: 20px;
    color: var(--ink-3);
  }
  .add {
    color: var(--good-ink);
  }
  .del {
    color: var(--critical-ink);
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
  .sum {
    font-size: 13px;
    line-height: 19px;
    color: var(--ink-2);
  }
  .bname {
    font-size: 12px;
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
  .ctitle {
    font-size: 13px;
    line-height: 19px;
    font-weight: 550;
    overflow-wrap: anywhere;
  }
  .wip {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--warning-ink);
  }
  .files summary {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 24px;
    font-size: 13px;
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
    font-size: 12px;
    line-height: 18px;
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
  .none {
    padding: 28px 0;
    text-align: center;
    font-size: 14px;
    color: var(--ink-2);
  }
  .totals {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0 auto 0 0;
    align-self: center;
    font-size: 13px;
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
      padding: 12px;
    }
  }
  @media (pointer: coarse) {
    .sha {
      min-height: 28px;
    }
    .bhead input {
      width: 22px;
      height: 22px;
    }
  }
</style>
