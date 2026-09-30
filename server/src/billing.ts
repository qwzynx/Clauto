import type { Db } from './db.ts';

/** The stored API key, or ANTHROPIC_API_KEY from Clauto's own environment. */
export function apiKey(db: Db): string | null {
  return db.getMeta<string | null>('apiKey', null) || process.env.ANTHROPIC_API_KEY || null;
}

export function setApiKey(db: Db, key: string | null) {
  db.setMeta('apiKey', key?.trim() || null);
}

/** Enough to recognise the key in the UI; the key itself never leaves the server. */
export function apiKeyHint(db: Db): string | null {
  const stored = db.getMeta<string | null>('apiKey', null);
  if (stored) return `…${stored.slice(-4)}`;
  return process.env.ANTHROPIC_API_KEY ? 'env' : null;
}
