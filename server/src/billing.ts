import type { Db } from './db.ts';
import type { Provider } from '../../shared/types.ts';

const META: Record<Provider, string> = { claude: 'apiKey', codex: 'codexApiKey', antigravity: 'antigravityApiKey' };

/** A key from Clauto's own environment: ANTHROPIC_API_KEY for Claude, CODEX_API_KEY/OPENAI_API_KEY for Codex, GEMINI_API_KEY/GOOGLE_API_KEY for Antigravity. */
const envKey = (provider: Provider) =>
  (provider === 'claude'
    ? process.env.ANTHROPIC_API_KEY
    : provider === 'codex'
      ? process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY
      : process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) || null;

/** The stored API key for a provider's account, or one from Clauto's own environment. */
export function apiKey(db: Db, provider: Provider = 'claude'): string | null {
  return db.getMeta<string | null>(META[provider], null) || envKey(provider);
}

export function setApiKey(db: Db, key: string | null, provider: Provider = 'claude') {
  db.setMeta(META[provider], key?.trim() || null);
}

/** Enough to recognise the key in the UI; the key itself never leaves the server. */
export function apiKeyHint(db: Db, provider: Provider = 'claude'): string | null {
  const stored = db.getMeta<string | null>(META[provider], null);
  if (stored) return `…${stored.slice(-4)}`;
  return envKey(provider) ? 'env' : null;
}

/** Whether a provider's runs bill an API key rather than the plan its CLI is logged in to. */
export const billsApi = (s: { billing: string; codexBilling: string; antigravityBilling?: string }, provider: Provider) =>
  (provider === 'codex' ? s.codexBilling : provider === 'antigravity' ? (s.antigravityBilling ?? 'subscription') : s.billing) === 'api';
