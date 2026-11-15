<script lang="ts">
  import { providerEfforts, PROVIDER_SHORT, type Effort, type ModelOptions, type Provider, type Rung } from '../../../../shared/types.ts';
  import Icon from '../Icon.svelte';
  import Popover from '../../ui/Popover.svelte';
  import Spinner from '../../ui/Spinner.svelte';
  import RungPicker from '../settings/RungPicker.svelte';
  import { api } from '../../lib/api.ts';
  import { cardPending, pickForCard } from '../../lib/actions.ts';
  import { tooltip } from '../../lib/tooltip.ts';

  // Run the rest of a card on another model or effort of its provider: the run in progress is stopped and the same
  // chat goes on with the new pick. `taskId` names a card that waits; without it, the card in hand.
  let { provider, pick, taskId = undefined, title }: { provider: Provider; pick: string | undefined; taskId?: number; title: string } = $props();

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();
  let rung = $state<Rung>({ model: '', effort: 'medium' });
  let models = $state<Partial<Record<Provider, ModelOptions>>>({});
  const efforts = $derived(providerEfforts(provider));
  const now = $derived((pick ?? '').split('/'));
  const changed = $derived(!!rung.model.trim() && (rung.model !== now[0] || rung.effort !== now[1]));

  async function show() {
    const effort = (efforts as readonly string[]).includes(now[1]) ? (now[1] as Effort) : efforts[Math.min(1, efforts.length - 1)];
    rung = { model: now[0] ?? '', effort };
    open = true;
    if (models[provider]) return;
    try {
      models[provider] = await api.get<ModelOptions>(`/models/options?provider=${provider}`);
    } catch (e) {
      models[provider] = { models: [], error: (e as Error).message };
    }
  }

  async function apply() {
    if (await pickForCard(rung.model.trim(), rung.effort, taskId)) open = false;
  }
</script>

<button
  bind:this={trigger}
  type="button"
  class="btn btn-secondary btn-icon"
  aria-haspopup="dialog"
  aria-expanded={open}
  aria-label="Change the model or effort for {title}"
  use:tooltip={'Change the model or effort for the rest of this card'}
  onclick={() => (open ? (open = false) : void show())}
>
  <Icon name="sliders" size={15} />
</button>
<Popover bind:open anchor={trigger} placement="top-end" width={340} sheetOnPhone title="Run the rest on" label="Model and effort for the rest of {title}">
  <div class="ms">
    <p class="hint">The step in progress stops and the same chat carries on with this, on {PROVIDER_SHORT[provider]}. Nothing it did is lost.</p>
    <RungPicker bind:rung id="ms-{taskId ?? 'cur'}" options={models[provider]?.models ?? []} {efforts} label="the rest of {title}" disabled={cardPending.act} />
    {#if models[provider]?.error}<p class="hint">Couldn't load the model list. Choose “Other model…” to enter a name.</p>{/if}
    <div class="row">
      <button type="button" class="btn btn-ghost btn-sm" onclick={() => (open = false)}>Cancel</button>
      <button type="button" class="btn btn-primary btn-sm" onclick={apply} disabled={!changed || cardPending.act} aria-busy={cardPending.act || undefined}>
        {#if cardPending.act}<Spinner size={14} />{/if}Switch
      </button>
    </div>
  </div>
</Popover>

<style>
  .ms {
    display: grid;
    gap: 14px;
    padding: 14px;
  }
  .hint {
    font-size: calc(12.5px * var(--fs, 1));
    line-height: calc(18px * var(--fs, 1));
    color: var(--ink-2);
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
