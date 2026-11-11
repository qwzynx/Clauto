import type { ModelOptions, Provider } from '../../../shared/types.ts';
import { api } from './api.ts';
import { app } from './store.svelte.ts';

/**
 * One shared, cached read of the model lists, so the prompt window, Settings and the project form do not each fetch
 * them. `names` is what /models answers (plain ids, for pickers that only need those); `options` is /models/options
 * (ids with labels, for Settings). Both are read once per provider and kept until `loadModels(p, true)`; they are
 * read again on their own when the providers added in Settings change.
 */
export const models = $state({
  names: { claude: null, codex: null, antigravity: null } as Record<Provider, string[] | null>,
  options: { claude: null, codex: null, antigravity: null } as Record<Provider, ModelOptions | null>,
  loading: { claude: false, codex: false, antigravity: false } as Record<Provider, boolean>,
});

const inflight = new Map<string, Promise<unknown>>();

/** Share one request between callers that ask at the same time. */
function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  let p = inflight.get(key) as Promise<T> | undefined;
  if (!p) {
    p = run().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

/** A provider's model ids; resolves to what is cached when it is already known. `force` asks the server again. */
export async function loadNames(p: Provider, force = false): Promise<string[]> {
  const have = models.names[p];
  if (have && !force) return have;
  try {
    const list = await once(`n:${p}`, () => api.get<string[]>(`/models?provider=${p}`));
    models.names[p] = list;
    return list;
  } catch {
    return have ?? [];
  }
}

/**
 * A provider's models with their labels. Codex and Antigravity are asked for their lists, which takes a few seconds;
 * `force` asks them again now. A failed read keeps the models already shown and carries the error.
 */
export async function loadModels(p: Provider, force = false): Promise<ModelOptions> {
  const have = models.options[p];
  if (have && !force && !have.error) return have;
  models.loading[p] = true;
  try {
    const res = await once(`o:${p}${force ? ':f' : ''}`, () => api.get<ModelOptions>(`/models/options?provider=${p}${force ? '&refresh=1' : ''}`));
    models.options[p] = res;
    return res;
  } catch (e) {
    const failed = { models: have?.models ?? [], error: e instanceof Error ? e.message : 'Request failed' };
    models.options[p] = failed;
    return failed;
  } finally {
    models.loading[p] = false;
  }
}

/** The ids to offer for a provider: the cached /models list ([] until it has answered; call loadNames to start it). */
export function modelsFor(p: Provider): string[] {
  return models.names[p] ?? [];
}

// A provider added or removed in Settings can change what the lists hold: drop what was cached for the ones in use.
let lastKey = '';
$effect.root(() => {
  $effect(() => {
    const key = (app.state?.settings.providers ?? []).join(',');
    if (lastKey && key !== lastKey) {
      for (const p of ['claude', 'codex', 'antigravity'] as Provider[]) {
        models.names[p] = null;
        models.options[p] = null;
      }
    }
    lastKey = key;
  });
});
