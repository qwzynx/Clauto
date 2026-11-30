<script lang="ts">
  import { PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
  import { BOX_SPECS, MAX_BOXES, canAdd, type BoxKind, type BoxOpts, type CockpitBox } from '../../../../shared/cockpit.ts';
  import Dialog from '../../ui/Dialog.svelte';
  import Select from '../../ui/Select.svelte';
  import Icon from '../Icon.svelte';
  import { BOX_INFO, ORDER, defaultOpts } from './boxes.ts';
  import { providers, simple } from '../../lib/store.svelte.ts';

  // Every kind of box, grouped, each with what it shows and the size it starts at. One that can be on the Cockpit once
  // says so when it is; one that shows an account or a project has its pick beside it, and can be added once per pick.
  let { open = $bindable(false), s, boxes, onadd }: { open: boolean; s: AppState; boxes: CockpitBox[]; onadd: (kind: BoxKind, opts?: BoxOpts) => void } = $props();

  const GROUPS = ['Cockpit', 'Projects', 'Insights'] as const;
  const kinds = $derived(ORDER.filter((k) => !(BOX_SPECS[k].autopilot && simple())));
  // The pick per kind, starting at the first account or project not on the Cockpit yet.
  let picks = $state<Partial<Record<BoxKind, BoxOpts>>>({});
  const first = (k: BoxKind): BoxOpts | undefined => {
    const base = defaultOpts(k, s, providers()[0] ?? 'claude');
    if (!base) return undefined;
    if (base.provider) {
      const free = providers().find((p) => canAdd(boxes, k, { ...base, provider: p }));
      if (free) base.provider = free;
    }
    if (base.projectId !== undefined) {
      const free = s.projects.find((p) => canAdd(boxes, k, { ...base, projectId: p.id }));
      if (free) base.projectId = free.id;
    }
    return base;
  };
  const pickOf = (k: BoxKind) => picks[k] ?? first(k);
  const full = $derived(boxes.length >= MAX_BOXES);

  function add(k: BoxKind) {
    onadd(k, pickOf(k));
    open = false;
  }
</script>

<Dialog bind:open title="Add a box" description={full ? `The Cockpit holds ${MAX_BOXES} boxes at most: remove one to add another.` : 'It goes in the first space it fits; drag it where you want it after.'} size="md">
  <div class="groups">
    {#each GROUPS as g (g)}
      {@const list = kinds.filter((k) => BOX_INFO[k].group === g)}
      {#if list.length}
        <section aria-labelledby="add-{g}">
          <h3 id="add-{g}" class="gh">{g}</h3>
          <ul>
            {#each list as k (k)}
              {@const info = BOX_INFO[k]}
              {@const spec = BOX_SPECS[k]}
              {@const pick = pickOf(k)}
              {@const ok = canAdd(boxes, k, pick)}
              {@const noProject = spec.opts?.includes('projectId') && !s.projects.length}
              <li class="it">
                <span class="ic" aria-hidden="true"><Icon name={info.icon} size={17} /></span>
                <div class="tx">
                  <div class="tt">{info.title}<span class="sz tabular" title="{spec.w} columns wide, {spec.h} rows tall to start">{spec.w} × {spec.h}</span></div>
                  <p class="ds">{info.description}</p>
                </div>
                <div class="act">
                  {#if spec.opts?.includes('provider') && providers().length > 1}
                    <Select label="{info.title}: account" size="sm" inline value={pick?.provider ?? providers()[0]} options={providers().map((p) => ({ value: p, label: PROVIDER_SHORT[p], disabled: !canAdd(boxes, k, { ...pick, provider: p }) }))} onchange={(v) => (picks[k] = { ...pick, provider: v as Provider })} />
                  {/if}
                  {#if spec.opts?.includes('projectId') && s.projects.length}
                    <Select label="{info.title}: project" size="sm" inline value={pick?.projectId ?? s.projects[0].id} options={s.projects.map((p) => ({ value: p.id, label: p.name, disabled: !canAdd(boxes, k, { ...pick, projectId: p.id }) }))} onchange={(v) => (picks[k] = { ...pick, projectId: Number(v) })} />
                  {/if}
                  {#if noProject}
                    <span class="on">No projects yet</span>
                  {:else if !ok && !full}
                    <span class="on"><Icon name="check" size={13} />On the Cockpit</span>
                  {:else}
                    <button type="button" class="btn btn-secondary btn-sm" disabled={!ok} aria-label="Add {info.title}" onclick={() => add(k)}><Icon name="plus" size={14} />Add</button>
                  {/if}
                </div>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
    {/each}
  </div>
</Dialog>

<style>
  .groups {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .gh {
    margin-bottom: 6px;
    font-size: calc(11px * var(--fs, 1));
    font-weight: 650;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  ul {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .it {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 10px 0;
    border-top: 1px solid var(--line-subtle);
  }
  .it:first-child {
    border-top: 0;
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: var(--surface-2);
    color: var(--ink-2);
  }
  .tx {
    flex: 1 1 220px;
    min-width: 0;
  }
  .tt {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: calc(13.5px * var(--fs, 1));
    font-weight: 600;
  }
  .sz {
    font-size: calc(11.5px * var(--fs, 1));
    font-weight: 500;
    color: var(--ink-3);
  }
  .ds {
    margin-top: 2px;
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-3);
  }
  .act {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
  }
  .on {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: calc(12.5px * var(--fs, 1));
    color: var(--ink-3);
    white-space: nowrap;
  }
</style>
