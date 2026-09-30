<script lang="ts">
  import { onMount } from 'svelte';
  import type { ChangesView, Project, ShipJob } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import Icon from './Icon.svelte';
  import LaneChip from './LaneChip.svelte';

  let { project, onclose }: { project: Project; onclose: () => void } = $props();

  let dlg: HTMLDialogElement;
  let view = $state<ChangesView | null>(null);
  let loadError = $state<string | null>(null);
  let selected = $state<Set<string>>(new Set());
  let startedAt = $state<number | null>(null);
  let sending = $state(false);

  onMount(() => {
    dlg.showModal();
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
    commits: chosen.reduce((n, b) => n + b.commits.length, 0),
    files: new Set(chosen.flatMap((b) => b.files.map((f) => f.path))).size,
    added: chosen.reduce((n, b) => n + b.added, 0),
    removed: chosen.reduce((n, b) => n + b.removed, 0),
  });
  const base = $derived(view?.base ?? project.baseBranch);
  const canShip = $derived(!!view && !view.blocker && !running && (chosen.length > 0 || (!!view.remote && view.unpushed.length > 0)));
  const actionLabel = $derived.by(() => {
    if (!view) return 'Merge & push';
    if (!chosen.length) return `Push ${view.unpushed.length} commit${view.unpushed.length === 1 ? '' : 's'}`;
    const cards = `${chosen.length} card${chosen.length === 1 ? '' : 's'}`;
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

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
</script>

<dialog
  bind:this={dlg}
  class="card m-auto max-h-[88dvh] w-[min(46rem,calc(100vw-2rem))] flex-col open:flex overflow-hidden p-0 text-ink backdrop:bg-black/40 backdrop:backdrop-blur-[2px]"
  aria-labelledby="ship-title"
  onclose={onclose}
  onclick={(e) => {
    if (e.target === dlg && !running) dlg.close();
  }}
  oncancel={(e) => {
    if (running) e.preventDefault();
  }}
>
  <header class="flex items-start gap-3 border-b border-line p-5">
    <span class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2"><Icon name="branch" /></span>
    <div class="min-w-0 flex-1">
      <h2 id="ship-title" class="font-semibold">Review changes · {project.name}</h2>
      <p class="mt-0.5 text-[13px] text-ink-2">
        {#if !view}Loading…
        {:else if view.remote}Merges the cards you pick into <code class="font-mono">{base}</code> (no merge commits), runs the tests and pushes to
          <code class="font-mono">{view.remote}</code>.
        {:else}This repo has no remote, so the cards you pick are merged into <code class="font-mono">{base}</code> only.{/if}
        {#if view?.startsFrom}<code class="font-mono">{base}</code> doesn't exist here yet, so it's created from <code class="font-mono">{view.startsFrom}</code>.{/if}
      </p>
    </div>
    <button class="text-ink-3 hover:text-ink disabled:opacity-40" onclick={() => dlg.close()} disabled={running} aria-label="Close"><Icon name="close" /></button>
  </header>

  <div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
    {#if loadError}
      <div class="flex items-start gap-2 text-sm"><span class="mt-0.5 text-critical"><Icon name="alert" size={15} /></span>{loadError}</div>
    {:else if view}
      {#if view.blocker && !running}
        <div class="flex items-start gap-2 rounded-xl border border-line bg-surface-2 p-3 text-sm">
          <span class="mt-0.5 text-serious"><Icon name="alert" size={15} /></span>{view.blocker}
        </div>
      {/if}

      {#if job}
        <div class="rounded-xl border border-line bg-surface-2 p-3 text-sm" aria-live="polite">
          {#if job.state === 'running'}
            <div class="flex items-center gap-2"><span class="h-2 w-2 animate-pulse rounded-full bg-ink"></span>{job.step}…</div>
          {:else}
            <div class="flex items-start gap-2 font-medium">
              {#if job.state === 'done'}<span class="mt-0.5 text-good"><Icon name="check" size={16} /></span>
              {:else}<span class="mt-0.5 text-critical"><Icon name="block" size={16} /></span>{/if}
              <span>
                {#if job.merged.length}{plural(job.merged.length, 'card')} merged into {base}{job.pushed ? ' and pushed' : ''}.
                {:else if job.pushed}Pushed {base}.
                {:else}Nothing was merged.{/if}
              </span>
            </div>
            {#if job.error}<p class="mt-1 pl-6 text-ink-2">{job.error}</p>{/if}
            {#each job.conflicts as c}
              <p class="mt-1 pl-6 text-ink-2"><code class="font-mono text-xs">{c.branch}</code> was skipped: {c.reason}. Its card stays where it is.</p>
            {/each}
          {/if}
        </div>
      {/if}

      {#if view.unpushed.length}
        <section>
          <h3 class="label">On {base}, not pushed yet</h3>
          <ul class="mt-2 space-y-1 text-[13px]">
            {#each view.unpushed as c}<li class="flex gap-2"><code class="font-mono text-ink-3">{c.sha}</code><span class="min-w-0 truncate">{c.subject}</span></li>{/each}
          </ul>
        </section>
      {/if}

      {#if view.branches.length}
        <section>
          <h3 class="label">Finished cards</h3>
          <ul class="mt-2 space-y-2">
            {#each view.branches as b (b.branch)}
              <li class="rounded-xl border border-line p-3 {selected.has(b.branch) ? '' : 'opacity-70'}">
                <label class="flex cursor-pointer items-start gap-3">
                  <input type="checkbox" class="mt-1 h-4 w-4 accent-[var(--accent)]" checked={selected.has(b.branch)} onchange={() => toggle(b.branch)} disabled={running} />
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span class="font-medium">{b.title}</span>
                      <LaneChip lane={b.lane} />
                      {#if b.testsPassed === true}<span class="inline-flex items-center gap-1 text-xs text-good-ink"><Icon name="check" size={13} />tests pass</span>
                      {:else if b.testsPassed === false}<span class="inline-flex items-center gap-1 text-xs text-critical"><Icon name="alert" size={13} />tests failed</span>{/if}
                    </div>
                    {#if b.summary}<p class="mt-0.5 text-[13px] text-ink-2">{b.summary}</p>{/if}
                    {#if b.wip}<p class="mt-0.5 text-xs text-serious">Includes work in progress from a blocked round.</p>{/if}
                  </div>
                  <span class="tabular shrink-0 text-xs text-ink-3"><span class="text-good-ink">+{b.added}</span> <span class="text-critical">−{b.removed}</span></span>
                </label>
                <ul class="mt-2 space-y-0.5 pl-7 text-[13px]">
                  {#each b.commits as c}<li class="flex gap-2"><code class="font-mono text-ink-3">{c.sha}</code><span class="min-w-0 truncate">{c.subject}</span></li>{/each}
                </ul>
                <details class="mt-1.5 pl-7 text-[13px]">
                  <summary class="cursor-pointer text-ink-3 hover:text-ink">{plural(b.files.length, 'file')} changed</summary>
                  <ul class="mt-1 space-y-0.5">
                    {#each b.files as f}
                      <li class="flex gap-3 font-mono text-xs">
                        <span class="min-w-0 flex-1 truncate" title={f.path}>{f.path}</span>
                        <span class="tabular shrink-0 text-ink-3">{f.added === null ? 'binary' : `+${f.added} −${f.removed}`}</span>
                      </li>
                    {/each}
                  </ul>
                </details>
              </li>
            {/each}
          </ul>
        </section>
      {:else if !view.unpushed.length}
        <div class="py-6 text-center text-sm text-ink-2">
          Nothing to review. Finished cards show up here once autopilot moves them to Testing{view.remote ? ', and anything on ' + base + ' that isn’t pushed yet shows up too' : ''}.
        </div>
      {/if}
    {/if}
  </div>

  <footer class="flex flex-wrap items-center gap-3 border-t border-line p-4">
    <p class="mr-auto text-[13px] text-ink-3">
      {#if chosen.length}{plural(chosen.length, 'card')} · {plural(totals.commits, 'commit')} · {plural(totals.files, 'file')} · +{totals.added} −{totals.removed}
      {:else}Not ready yet? The work stays on its branches until you push.{/if}
    </p>
    <div class="ml-auto flex gap-2">
      <button class="btn btn-ghost" onclick={() => dlg.close()} disabled={running}>Not yet</button>
      <button class="btn btn-primary" onclick={ship} disabled={!canShip}><Icon name="send" size={15} /> {actionLabel}</button>
    </div>
  </footer>
</dialog>
