import type { RunOptions, RunResult, RateInfo } from './types.ts';
import type { ModelOption } from '../../../shared/types.ts';
import { emptyTokens, RATE_LIMIT_RE, OUTAGE_RE } from './types.ts';
import { spawnJsonLines } from './spawn.ts';

export const claudeBin = () => process.env.CLAUTO_CLAUDE_BIN ?? 'claude';

export function parseClaudeRate(info: Record<string, any>): RateInfo {
  const w = info.unifiedWindows ?? {};
  const pct = (u: unknown) => (typeof u === 'number' ? Math.round(u * 1000) / 10 : null);
  const ms = (s: unknown) => (typeof s === 'number' ? s * 1000 : null);
  const five = w.five_hour ?? (info.rateLimitType === 'five_hour' ? info : null);
  const seven = w.seven_day ?? (info.rateLimitType === 'seven_day' ? info : null);
  return {
    status: String(info.status ?? 'unknown'),
    windowPct: pct(five?.utilization),
    windowResetsAt: ms(five?.resetsAt),
    weekPct: pct(seven?.utilization),
    weekResetsAt: ms(seven?.resetsAt),
  };
}

export const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
/** The CLI's model aliases, to choose from a list: each runs the latest model of its family. */
export const MODEL_OPTIONS: ModelOption[] = MODELS.map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), description: `The latest ${id[0].toUpperCase() + id.slice(1)} model` }));

export async function runClaude(opts: RunOptions): Promise<RunResult> {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', opts.model, '--effort', opts.effort];
  args.push('--permission-mode', opts.permissionMode ?? 'dontAsk');
  // Commits and PRs are the user's: Claude never adds itself as co-author (both the old and the new setting).
  const settings: Record<string, unknown> = { includeCoAuthoredBy: false, attribution: { commit: '', pr: '' } };
  if (opts.deny?.length) settings.permissions = { deny: opts.deny };
  args.push('--settings', JSON.stringify(settings));
  if (opts.allowedTools?.length) args.push('--allowedTools', ...opts.allowedTools);
  if (opts.disallowedTools?.length) args.push('--disallowedTools', ...opts.disallowedTools);
  if (opts.append) args.push('--append-system-prompt', opts.append);
  if (opts.jsonSchema) args.push('--json-schema', JSON.stringify(opts.jsonSchema));
  if (opts.resumeId) args.push('--resume', opts.resumeId);

  const res: RunResult = {
    ok: false,
    text: '',
    structured: null,
    sessionId: null,
    tokens: emptyTokens(),
    costUnits: 0,
    models: {},
    rate: null,
    ctxTokens: null,
    denials: [],
    rateLimited: false,
    unavailable: false,
    error: null,
    killed: false,
  };
  const emit = opts.onEvent ?? (() => {});
  let sawResult = false;

  // Claude Code bills ANTHROPIC_API_KEY whenever it is set, so it is set only when API billing is chosen.
  const { ANTHROPIC_API_KEY: _inherited, ...env } = { ...process.env, ...opts.env };
  if (opts.apiKey) env.ANTHROPIC_API_KEY = opts.apiKey;

  const out = await spawnJsonLines({
    bin: claudeBin(),
    args,
    cwd: opts.cwd,
    env,
    // The prompt goes over stdin untouched, so no argument parsing or length limits can alter it.
    stdin: opts.prompt,
    signal: opts.signal,
    onJson: (d: Record<string, any>) => {
      if (d.session_id && !res.sessionId) {
        res.sessionId = d.session_id;
        emit({ kind: 'session', id: d.session_id });
      }
      switch (d.type) {
        case 'system':
          if (d.subtype === 'init') emit({ kind: 'info', text: `model ${d.model}` });
          break;
        case 'assistant': {
          // The chat's size is what the model read on its last call. A sub-agent's calls are a chat of their own.
          const u = d.message?.usage;
          if (!d.parent_tool_use_id && u) res.ctxTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          for (const c of d.message?.content ?? []) {
            if (c.type === 'text' && c.text) emit({ kind: 'text', text: c.text });
            if (c.type === 'tool_use') emit({ kind: 'tool', text: describeTool(c.name, c.input) });
          }
          break;
        }
        case 'rate_limit_event': {
          res.rate = parseClaudeRate(d.rate_limit_info ?? {});
          if (res.rate.status === 'rejected') res.rateLimited = true;
          emit({ kind: 'rate', info: res.rate });
          break;
        }
        case 'result': {
          sawResult = true;
          res.text = typeof d.result === 'string' ? d.result : '';
          res.structured = d.structured_output ?? null;
          res.costUnits = Number(d.total_cost_usd ?? 0);
          for (const [id, m] of Object.entries<any>(d.modelUsage ?? {})) {
            const cost = Number(m?.costUSD ?? 0);
            if (cost > 0) res.models[id] = cost;
          }
          const u = d.usage ?? {};
          res.tokens = {
            input: u.input_tokens ?? 0,
            output: u.output_tokens ?? 0,
            cacheRead: u.cache_read_input_tokens ?? 0,
            cacheWrite: u.cache_creation_input_tokens ?? 0,
            thinking: u.output_tokens_details?.thinking_tokens ?? 0,
          };
          res.denials = (d.permission_denials ?? []).map((x: any) => describeTool(x.tool_name, x.tool_input));
          res.ok = d.subtype === 'success' && !d.is_error;
          if (!res.ok) {
            res.error = res.text || String(d.subtype ?? 'error');
            if (d.api_error_status === 429 || RATE_LIMIT_RE.test(res.error)) res.rateLimited = true;
            else if (Number(d.api_error_status) >= 500 || OUTAGE_RE.test(res.error)) res.unavailable = true;
          }
          break;
        }
      }
    },
  });

  res.killed = out.killed;
  if (out.timedOut) {
    // The watchdog stopped it: a failed run, not a stop by the user.
    res.ok = false;
    res.error = out.timedOut;
  } else if (!sawResult) {
    res.ok = false;
    res.error = out.killed ? 'stopped' : out.stderrTail || out.nonJson.join('\n') || `claude exited with code ${out.code}`;
    if (RATE_LIMIT_RE.test(res.error)) res.rateLimited = true;
    // A missing `claude` binary would fail every card the same way, so it waits like an outage.
    else if (!out.killed && (OUTAGE_RE.test(res.error) || /\bENOENT\b|command not found/i.test(out.stderrTail))) res.unavailable = true;
  }
  return res;
}

export function describeTool(name: string, input: any): string {
  if (!input || typeof input !== 'object') return name;
  const arg = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? '';
  return arg ? `${name}(${String(arg).slice(0, 160)})` : name;
}
