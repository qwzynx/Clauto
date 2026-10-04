<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { Project } from '../../../shared/types.ts';
  import { api } from '../lib/api.ts';
  import { app, toast } from '../lib/store.svelte.ts';
  import { setProjectEnabled } from '../lib/actions.ts';
  import { media } from '../lib/media.svelte.ts';
  import Icon from '../components/Icon.svelte';
  import ShipDialog from '../components/ShipDialog.svelte';
  import ProjectRow from '../components/projects/ProjectRow.svelte';
  import UndoBar from '../components/projects/UndoBar.svelte';
  import PageHeader from '../ui/PageHeader.svelte';
  import Panel from '../ui/Panel.svelte';
  import EmptyState from '../ui/EmptyState.svelte';

  let list = $state<Project[]>([]);
  // An optimistic order (ids) that the server has not shown back yet. State pushes that arrive meanwhile still
  // refresh each row's data, but must not put the old order back under the person's hand.
  let wanted: number[] | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const server = app.state?.projects ?? [];
    untrack(() => {
      if (wanted) {
        const byId = new Map(server.map((p) => [p.id, p]));
        const sameSet = wanted.length === server.length && wanted.every((id) => byId.has(id));
        if (!sameSet) wanted = null; // a project was added or removed: the server's list is the truth
        else if (!server.every((p, i) => p.id === wanted![i])) {
          list = wanted.map((id) => byId.get(id)!);
          return;
        } else wanted = null; // the server now agrees
      }
      list = [...server];
    });
  });
  $effect(() => () => clearTimeout(settleTimer));
  function settle(ok: boolean) {
    clearTimeout(settleTimer);
    if (!ok) {
      wanted = null;
      list = [...(app.state?.projects ?? [])];
      return;
    }
    // The push carrying the new order normally arrives with (or just before) the response; don't wait on it forever.
    settleTimer = setTimeout(() => {
      wanted = null;
      list = [...(app.state?.projects ?? [])];
    }, 3000);
  }

  let reviewing = $state<Project | null>(null);
  let announce = $state('');
  let undo = $state<{ p: Project; on: boolean } | null>(null);
  let rev = $state<Record<number, number>>({});

  const board = (id: number) => app.state?.boards.find((b) => b.projectId === id);

  // ---- reorder: optimistic, rolled back when the server refuses ----
  let orderSeq = 0;
  async function saveOrder(next: Project[], moved: Project) {
    const mine = ++orderSeq;
    const focused = document.activeElement as HTMLElement | null;
    list = next;
    wanted = next.map((p) => p.id);
    clearTimeout(settleTimer);
    // Moving a row's DOM node drops focus; put it back so Alt+↑/↓ can be repeated.
    tick().then(() => focused?.isConnected && document.activeElement !== focused && focused.focus({ preventScroll: true }));
    announce = `${moved.name} moved to position ${next.findIndex((p) => p.id === moved.id) + 1} of ${next.length}`;
    try {
      await api.post('/projects/reorder', { ids: next.map((p) => p.id) });
      if (mine === orderSeq) settle(true);
    } catch (e) {
      // Back to what the server has (a later move that is still pending carries the whole order itself).
      if (mine === orderSeq) settle(false);
      announce = `Could not move ${moved.name}; the order is unchanged`;
      toast('error', 'Could not reorder', (e as Error).message);
    }
  }
  function moveBy(i: number, d: number) {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    saveOrder(next, list[i]);
  }

  // Drag (fine pointers): only from the grip, so text stays selectable.
  let armed = $state<number | null>(null);
  let dragIndex = $state<number | null>(null);
  let overIndex = $state<number | null>(null);
  function drop() {
    const from = dragIndex;
    const to = overIndex;
    dragIndex = overIndex = armed = null;
    if (from === null || to === null || from === to) return;
    const next = [...list];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    saveOrder(next, item);
  }
  const dropMark = (i: number): 'above' | 'below' | 'self' | null => {
    if (dragIndex === null) return null;
    if (i === dragIndex) return 'self';
    if (i !== overIndex) return null;
    return dragIndex > i ? 'above' : 'below';
  };

  async function toggle(p: Project, on: boolean) {
    const ok = await setProjectEnabled(p, on);
    if (ok) undo = { p, on };
    else rev[p.id] = (rev[p.id] ?? 0) + 1; // snap the switch back
  }
  async function undoToggle() {
    if (!undo) return;
    const { p, on } = undo;
    undo = null;
    const ok = await setProjectEnabled(p, !on);
    rev[p.id] = (rev[p.id] ?? 0) + 1;
    if (!ok) return;
  }
</script>

<PageHeader title="Projects" subtitle={media.coarse ? 'Autopilot works through them top to bottom. Use the arrows to change priority.' : 'Autopilot works through them top to bottom. Drag to change priority.'}>
  {#snippet actions()}
    <a href="#/projects/new" class="btn btn-primary"><Icon name="plus" size={16} />Add project</a>
  {/snippet}
</PageHeader>

{#if !app.state}
  <Panel padding="none" label="Projects"><div class="p-6"></div></Panel>
{:else if !list.length}
  <Panel>
    <EmptyState icon="brand" title="No projects yet" description="A project is a git repository plus the Obsidian Kanban board Clauto should work from.">
      {#snippet action()}<a href="#/projects/new" class="btn btn-primary">Add your first project</a>{/snippet}
    </EmptyState>
  </Panel>
{:else}
  <Panel padding="none" label="Projects" class="rise">
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <ol class="plist" aria-label="Projects in priority order" ondragover={(e) => e.preventDefault()}>
      {#each list as p, i (p.id)}
        {#key rev[p.id] ?? 0}
          <ProjectRow
            {p}
            index={i}
            count={list.length}
            board={board(p.id)}
            drag={dropMark(i)}
            draggable={armed === i}
            onmove={(d) => moveBy(i, d)}
            onreview={() => (reviewing = p)}
            ontoggle={(on) => toggle(p, on)}
            ondragarm={(a) => (armed = a ? i : null)}
            ondragstart={(e) => {
              dragIndex = i;
              e.dataTransfer?.setData('text/plain', String(p.id));
              if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
            }}
            ondragenter={() => dragIndex !== null && (overIndex = i)}
            ondragend={drop}
          />
        {/key}
      {/each}
    </ol>
  </Panel>
{/if}

<p class="sr-only" role="status" aria-live="polite">{announce}</p>

{#if undo}
  <UndoBar message="{undo.p.name} {undo.on ? 'enabled' : 'paused'}" onundo={undoToggle} onclose={() => (undo = null)} />
{/if}

{#if reviewing}<ShipDialog project={reviewing} onclose={() => (reviewing = null)} />{/if}

<style>
  .plist {
    display: block;
  }
</style>
