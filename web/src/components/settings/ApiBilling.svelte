<script lang="ts">
  import type { Provider } from '../../../../shared/types.ts';
  import Field from '../../ui/Field.svelte';

  // A provider's API billing: the key runs bill (saved at once, never part of the form) and the spending budgets that
  // count as 100% of its 5-hour window and of its week (part of the form).
  let {
    provider,
    hint,
    trusted,
    saving,
    windowUsd = $bindable(),
    weekUsd = $bindable(),
    windowError = '',
    weekError = '',
    onsave,
    onremove,
  }: {
    provider: Provider;
    /** How the saved key ends, 'env' for one from Clauto's environment, null for none (AppState's key hints). */
    hint: string | null;
    trusted: boolean;
    saving: boolean;
    windowUsd: number;
    weekUsd: number;
    windowError?: string;
    weekError?: string;
    /** Save a key; true once it is saved. */
    onsave: (key: string) => Promise<boolean>;
    onremove: () => void;
  } = $props();

  const KIND = {
    claude: { env: 'ANTHROPIC_API_KEY', console: 'the Anthropic Console', placeholder: 'sk-ant-…', cost: "Costs are Claude Code's list-price figures for each run." },
    codex: {
      env: 'CODEX_API_KEY or OPENAI_API_KEY',
      console: 'the OpenAI dashboard',
      placeholder: 'sk-…',
      cost: "Codex reports tokens, not dollars, so each run's cost is estimated at list prices; the OpenAI dashboard has the exact bill.",
    },
    antigravity: {
      env: 'GEMINI_API_KEY or GOOGLE_API_KEY',
      console: 'Google AI Studio',
      placeholder: 'AIza…',
      cost: "Antigravity reports tokens, not dollars, so each run's cost is estimated at list prices; Google Cloud Billing has the exact bill.",
    },
  } as const;
  const k = $derived(KIND[provider]);
  // The Claude fields keep the ids they always had; the settings page focuses them by id.
  const id = (name: string) => (provider === 'claude' ? name : `${provider}-${name}`);

  let key = $state('');
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (key.trim() && (await onsave(key))) key = '';
  }
</script>

<div>
  {#if trusted}
    <Field
      label="API key"
      for={id('api-key')}
      hint={hint === 'env'
        ? `Using ${k.env} from Clauto's environment. Enter a key to use another one.`
        : hint
          ? `Saved key ending ${hint}. Stored only in clauto.db on this computer.`
          : `No key yet. Create one in ${k.console}. It's stored only in clauto.db on this computer.`}
    >
      <form class="inline" onsubmit={save}>
        <input id={id('api-key')} class="input input-mono grow" type="password" autocomplete="off" placeholder={k.placeholder} bind:value={key} />
        <button class="btn btn-secondary" type="submit" disabled={!key.trim() || saving}>Save key</button>
        {#if hint && hint !== 'env'}<button class="btn btn-danger" type="button" onclick={onremove} disabled={saving}>Remove</button>{/if}
      </form>
    </Field>
  {:else}
    <p class="fl">API key</p>
    <p class="note mt-1">The key can only be changed from this computer or your tailnet.</p>
  {/if}
</div>
<div>
  <div class="pair">
    <Field label="Per 5-hour window" for={id('usd-window')} error={windowError}>
      <div class="input-group">
        <span class="input-adorn" aria-hidden="true">$</span>
        <input id={id('usd-window')} class="input tabular" type="number" inputmode="decimal" min="0.1" step="0.5" bind:value={windowUsd} />
      </div>
    </Field>
    <Field label="Per week" for={id('usd-week')} error={weekError}>
      <div class="input-group">
        <span class="input-adorn" aria-hidden="true">$</span>
        <input id={id('usd-week')} class="input tabular" type="number" inputmode="decimal" min="0.1" step="1" bind:value={weekUsd} />
      </div>
    </Field>
  </div>
  <p class="note mt-3">These count as 100%. Autopilot's budget and weekly cap are shares of them. {k.cost}</p>
</div>

<style>
  .inline {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .inline .grow {
    flex: 1 1 200px;
    min-width: 0;
  }
  .pair {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 12px 16px;
    max-width: 420px;
  }
  .fl {
    font-size: calc(13px * var(--fs, 1));
    line-height: calc(19px * var(--fs, 1));
    font-weight: 550;
    color: var(--ink-1);
  }
  .mt-1 {
    margin-top: 4px;
  }
  .mt-3 {
    margin-top: 12px;
  }
</style>
