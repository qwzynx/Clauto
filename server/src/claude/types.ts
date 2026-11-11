export interface RateInfo {
  status: string;
  /** 0..100 */
  windowPct: number | null;
  windowResetsAt: number | null;
  weekPct: number | null;
  weekResetsAt: number | null;
}

export type RunEvent =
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
  /** 'auto' lets Claude's safety check approve actions outside allowedTools; 'dontAsk' (default) denies them. */
  permissionMode?: 'auto' | 'dontAsk';
  /** Permission deny rules, e.g. "Read(//home/me/Vault/**)". They win over any allowed tool. */
  deny?: string[];
  jsonSchema?: object;
  resumeId?: string | null;
  /** Extra environment for the CLI (a project's `env`). Keys Clauto sets itself for billing still win. */
  env?: Record<string, string>;
  /** Bill this Anthropic API key. Without one the run uses the logged-in subscription, even if ANTHROPIC_API_KEY is set. */
  apiKey?: string | null;
  signal?: AbortSignal;
  onEvent?: (e: RunEvent) => void;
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
  /** Cost units per model id (the main model plus any subagents or helpers on other models). */
  models: Record<string, number>;
  rate: RateInfo | null;
  /** How large the chat was at the end of the run, in tokens (the input of its last model call); null when the CLI didn't say. */
  ctxTokens: number | null;
  denials: string[];
  rateLimited: boolean;
  /** Claude could not be reached or answered with a server error: an outage, not a problem with the task. */
  unavailable: boolean;
  error: string | null;
  killed: boolean;
}

export function emptyTokens(): Tokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 };
}

export const RATE_LIMIT_RE = /rate.?limit|usage limit|quota|RESOURCE_EXHAUSTED|\b429\b|limit reached|exhausted/i;

/** Server errors and connection failures, as Claude Code reports them once its own retries are used up. */
export const OUTAGE_RE =
  /overloaded|API Error: (5\d\d|Connection error|Request timed out)|internal server error|service unavailable|bad gateway|gateway time-?out|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up/i;
