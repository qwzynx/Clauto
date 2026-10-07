import type { ModelOption, ModelOptions } from '../../../shared/types.ts';
import { appServerCall } from './appServer.ts';

/** The models in Codex's own list (model/list), hidden ones left out; `fallback` names the one it runs by default. */
export function parseCodexModels(result: any): { models: ModelOption[]; fallback: string | null } {
  const data: any[] = Array.isArray(result?.data) ? result.data : [];
  const listed = data.filter((m) => m && !m.hidden && typeof (m.model ?? m.id) === 'string' && (m.model ?? m.id).trim());
  const models = listed.map((m): ModelOption => {
    const id = String(m.model ?? m.id).trim();
    return { id, label: typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id, ...(typeof m.description === 'string' && m.description ? { description: m.description } : {}) };
  });
  const def = listed.find((m) => m.isDefault === true);
  return { models, fallback: def ? models[listed.indexOf(def)].label : null };
}

/**
 * The models Codex offers this account, as its CLI lists them, after "default": whatever the CLI runs when no model
 * is named. Read-only, nothing billed. Without the CLI, or signed out, the list is just "default" and why.
 */
export async function fetchCodexModels(): Promise<ModelOptions> {
  const r = await appServerCall('model/list', { limit: 200 });
  if ('failure' in r) {
    const f = r.failure;
    const error =
      f.kind === 'timeout' ? 'Codex took too long to list its models.'
      : f.kind === 'missing' ? 'Codex CLI is not installed.'
      : f.kind === 'closed' ? 'Codex stopped before listing its models. Run codex login and try again.'
      : f.message || 'Codex could not list its models.';
    return { models: [{ id: 'default', label: 'Default' }], error };
  }
  const { models, fallback } = parseCodexModels(r.result);
  return {
    models: [{ id: 'default', label: fallback ? `Default (${fallback})` : 'Default', description: "The Codex CLI's own default model" }, ...models.filter((m) => m.id !== 'default')],
    error: models.length ? null : 'Codex listed no models for this account.',
  };
}
