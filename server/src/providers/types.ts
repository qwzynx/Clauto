import type { ProviderId } from '../../../shared/types.ts';

export interface RateInfo {
  status: string;
  /** 0..100 */
  windowPct: number | null;
  windowResetsAt: number | null;
  weekPct: number | null;
  weekResetsAt: number | null;
}

export type ProviderEvent =
  | { kind: 'session'; id: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; text: string }
  | { kind: 'info'; text: string }
  | { kind: 'rate'; info: RateInfo };

export interface RunOptions {
  cwd: string;
  /** Sent exactly as the user wrote it. */
  prompt: string;
  /** Extra instructions appended after the prompt/system prompt. Never replaces anything. */
  append?: string;
  model: string;
  effort: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  jsonSchema?: object;
  resumeId?: string | null;
  signal?: AbortSignal;
  onEvent?: (e: ProviderEvent) => void;
}

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  thinking: number;
}

export interface RunResult {
  ok: boolean;
  text: string;
  structured: Record<string, unknown> | null;
  sessionId: string | null;
  tokens: Tokens;
  /** Cost-equivalent units (USD at list price) — comparable across models. */
  costUnits: number;
  rate: RateInfo | null;
  denials: string[];
  rateLimited: boolean;
  error: string | null;
  killed: boolean;
}

export interface Provider {
  id: ProviderId;
  run(opts: RunOptions): Promise<RunResult>;
  models(): Promise<string[]>;
}

export function emptyTokens(): Tokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 };
}

export const RATE_LIMIT_RE = /rate.?limit|usage limit|quota|RESOURCE_EXHAUSTED|\b429\b|limit reached|exhausted/i;
