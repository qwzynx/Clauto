<script lang="ts">
  import { PROVIDER_SHORT, type AppState, type Provider } from '../../../../shared/types.ts';
  import { BOX_SPECS, type BoxOpts, type CockpitBox } from '../../../../shared/cockpit.ts';
  import Dialog from '../../ui/Dialog.svelte';
  import Select from '../../ui/Select.svelte';
  import Segmented from '../Segmented.svelte';
  import { boxName } from './boxes.ts';
  import { providers } from '../../lib/store.svelte.ts';

  // What a box shows, for the kinds that can show more than one thing: which account, which project, which period,
  // window or week. Each choice applies at once.
  let { open, box, s, onchange, onclose }: { open: boolean; anchor?: HTMLElement | null; box: CockpitBox; s: AppState; onchange: (o: BoxOpts) => void; onclose: () => void } = $props();

  const want = $derived(BOX_SPECS[box.kind].opts ?? []);
  const set = (o: Partial<BoxOpts>) => onchange({ ...box.opts, ...o });
  const provider = $derived<Provider>(box.opts?.provider ?? providers()[0] ?? 'claude');
</script>

<Dialog open={open} title="What it shows" description={boxName(box, s)} size="sm" {onclose}>
  <div class="opts">
    {#if want.includes('provider')}
      <div class="row">
        <span class="lbl" id="bo-acc">Account</span>
        {#if providers().length > 1}
          <Select label="Account" size="sm" inline value={provider} options={providers().map((p) => ({ value: p, label: PROVIDER_SHORT[p] }))} onchange={(v) => set({ provider: v as Provider })} />
        {:else}
          <span class="only">{PROVIDER_SHORT[provider]}, your only account</span>
        {/if}
      </div>
    {/if}
    {#if want.includes('projectId')}
      <div class="row">
        <span class="lbl">Project</span>
        {#if s.projects.length}
          <Select label="Project" size="sm" inline value={box.opts?.projectId ?? s.projects[0].id} options={s.projects.map((p) => ({ value: p.id, label: p.name }))} onchange={(v) => set({ projectId: Number(v) })} />
        {:else}
          <span class="only">No projects yet</span>
        {/if}
      </div>
    {/if}
    {#if want.includes('period')}
      <div class="row">
        <span class="lbl">Period</span>
        <Segmented size="sm" label="Period" options={[['day', '24 hours'], ['week', '7 days']] as const} value={box.opts?.period ?? 'week'} onchange={(v) => set({ period: v })} />
      </div>
    {/if}
    {#if want.includes('measure')}
      <div class="row">
        <span class="lbl">Measure</span>
        <Segmented size="sm" label="Measure" options={[['window', '5-hour window'], ['week', 'Week']] as const} value={box.opts?.measure ?? 'window'} onchange={(v) => set({ measure: v })} />
      </div>
    {/if}
  </div>
  {#snippet footer()}
    <button type="button" class="btn btn-primary" onclick={onclose}>Done</button>
  {/snippet}
</Dialog>

<style>
  .opts {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
  }
  .lbl {
    font-size: calc(13px * var(--fs, 1));
    font-weight: 550;
  }
  .only {
    font-size: calc(13px * var(--fs, 1));
    color: var(--ink-3);
  }
</style>
