import type { Provider, RunOptions, RunResult } from './types.ts';
import { emptyTokens, RATE_LIMIT_RE } from './types.ts';
import { spawnJsonLines, runCapture } from './spawn.ts';

const bin = () => process.env.CLAUTO_AGY_BIN ?? 'agy';

/** Rough list prices (USD per million tokens: input, output) so agy runs land in the same units as Claude's. */
const PRICES: [RegExp, number, number][] = [
  [/opus/, 5, 25],
  [/sonnet/, 3, 15],
  [/pro/, 2, 12],
  [/flash/, 0.3, 2.5],
  [/gpt-oss/, 0.1, 0.5],
];

export function agyCostUnits(model: string, t: { input: number; output: number; thinking: number; cacheRead: number }): number {
  const [, pin, pout] = PRICES.find(([re]) => re.test(model)) ?? [null, 1, 5];
  return ((t.input - t.cacheRead) * pin + t.cacheRead * pin * 0.1 + (t.output + t.thinking) * pout) / 1e6;
}

let modelCache: { at: number; list: string[] } | null = null;

export const antigravity: Provider = {
  id: 'antigravity',

  async models() {
    if (modelCache && Date.now() - modelCache.at < 3600_000) return modelCache.list;
    try {
      const out = await runCapture(bin(), ['models']);
      const list = out
        .split('\n')
        .map((l) => l.split('\t')[0].trim())
        .filter((l) => /^[a-z0-9][\w.-]+$/.test(l));
      if (list.length) modelCache = { at: Date.now(), list };
      return list;
    } catch {
      return modelCache?.list ?? [];
    }
  },

  async run(opts: RunOptions): Promise<RunResult> {
    const args = ['--output-format', 'stream-json', '--model', opts.model, '--mode', 'accept-edits'];
    if (['low', 'medium', 'high', 'max'].includes(opts.effort)) args.push('--effort', opts.effort);
    if (opts.jsonSchema) args.push('--json-schema', JSON.stringify(opts.jsonSchema));
    if (opts.resumeId) args.push('--conversation', opts.resumeId);
    // agy has no separate system-prompt flag, so extra instructions are appended after the untouched prompt.
    const prompt = opts.append ? `${opts.prompt}\n\n---\n${opts.append}` : opts.prompt;
    args.push('-p', prompt);

    const res: RunResult = {
      ok: false,
      text: '',
      structured: null,
      sessionId: null,
      tokens: emptyTokens(),
      costUnits: 0,
      rate: null,
      denials: [],
      rateLimited: false,
      error: null,
      killed: false,
    };
    const emit = opts.onEvent ?? (() => {});
    let sawResult = false;

    const out = await spawnJsonLines({
      bin: bin(),
      args,
      cwd: opts.cwd,
      signal: opts.signal,
      onJson: (d: Record<string, any>) => {
        const convo = d.conversation_id ?? d.step_update?.conversation_id ?? d.result?.conversation_id;
        if (convo && !res.sessionId) {
          res.sessionId = convo;
          emit({ kind: 'session', id: convo });
        }
        if (d.event === 'init') emit({ kind: 'info', text: `model ${d.init?.model ?? opts.model}` });
        if (d.event === 'step_update') {
          const s = d.step_update ?? {};
          if (s.step_type === 'agent_response' && s.text_delta) emit({ kind: 'text', text: s.text_delta });
          if (s.step_type === 'tool' && s.state === 'ACTIVE') {
            const p = s.tool_info?.parameters ?? {};
            const arg = p.CommandLine ?? p.AbsolutePath ?? p.TargetFile ?? p.Query ?? '';
            emit({ kind: 'tool', text: arg ? `${s.tool_name}(${String(arg).slice(0, 160)})` : s.tool_name });
          }
          if (s.state === 'ERROR' && s.tool_info?.error?.message) {
            emit({ kind: 'info', text: String(s.tool_info.error.message).split('\n')[0] });
          }
        }
        if (d.event === 'result') {
          sawResult = true;
          const r = d.result ?? {};
          res.text = String(r.response ?? '').trim();
          res.structured = r.structured_output ?? null;
          const u = r.usage ?? {};
          res.tokens = {
            input: u.input_tokens ?? 0,
            output: u.output_tokens ?? 0,
            cacheRead: u.cache_read_tokens ?? 0,
            cacheWrite: 0,
            thinking: u.thinking_tokens ?? 0,
          };
          res.costUnits = agyCostUnits(opts.model, res.tokens);
          res.denials = (r.denied_actions ?? []).map((x: any) => `${x.display_name ?? x.action}`);
          res.ok = r.status === 'SUCCESS';
          if (!res.ok) {
            res.error = String(r.error ?? r.status ?? 'error');
            if (RATE_LIMIT_RE.test(res.error)) res.rateLimited = true;
          }
        }
      },
    });

    res.killed = out.killed;
    if (!sawResult) {
      res.ok = false;
      res.error = out.killed ? 'stopped' : out.stderrTail || out.nonJson.join('\n') || `agy exited with code ${out.code}`;
      if (RATE_LIMIT_RE.test(res.error)) res.rateLimited = true;
    } else if (res.denials.length && out.stderrTail) {
      res.error = out.stderrTail.split('\n')[0];
    }
    return res;
  },
};
