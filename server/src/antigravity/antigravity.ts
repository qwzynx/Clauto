import spawn from 'cross-spawn';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Effort } from '../../../shared/types.ts';
import { EFFORTS } from '../../../shared/types.ts';
import { spawnJsonLines } from '../claude/spawn.ts';
import { emptyTokens, OUTAGE_RE, RATE_LIMIT_RE, type RunOptions, type RunResult } from '../claude/types.ts';
import { killTree } from '../platform.ts';

const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/i;

/** Strips a trailing effort tier suffix (e.g. `gemini-4-argon-medium` → `gemini-4-argon`) so `--effort` controls the tier. */
export function baseAntigravityModel(model: string): string {
  return model.replace(EFFORT_SUFFIX, '');
}

/** Resolves the Antigravity CLI binary (`agy`), honoring `CLAUTO_ANTIGRAVITY_BIN` / `CLAUTO_AGY_BIN` and standard install paths. */
export function antigravityBin(): string {
  const env = process.env.CLAUTO_ANTIGRAVITY_BIN ?? process.env.CLAUTO_AGY_BIN;
  if (env) return env;
  const candidates = [
    join(homedir(), '.gemini', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy'),
    ...(process.platform === 'win32' && process.env.LOCALAPPDATA
      ? [join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')]
      : []),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return 'agy';
}

/**
 * Child-process environment for Antigravity (`agy`).
 * On subscription billing (`!apiKey`), ambient `GEMINI_API_KEY` and `GOOGLE_API_KEY` are removed so the CLI
 * uses the signed-in Google account. On API billing, `GEMINI_API_KEY` is set to the chosen key.
 * Auto-update is off: on Windows its background updater runs `agy --version` in a visible console, so every
 * check from Clauto's hidden server flashed a terminal window. `agy update` still updates by hand.
 */
export function antigravityEnv(apiKey?: string | null, extra?: Record<string, string>): NodeJS.ProcessEnv {
  const { GEMINI_API_KEY: _gemini, GOOGLE_API_KEY: _google, ...env } = { ...process.env, ...extra };
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  if (apiKey) env.GEMINI_API_KEY = apiKey;
  return env;
}

export function antigravityArgs(opts: RunOptions & { readOnly?: boolean; deniedPaths?: string[] }): string[] {
  const effort: Effort = EFFORTS.includes(opts.effort as Effort) ? (opts.effort as Effort) : 'high';
  const args = [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
    '--mode',
    opts.readOnly ? 'plan' : 'auto',
    '--effort',
    effort,
  ];
  if (opts.model && opts.model !== 'default') args.push('--model', baseAntigravityModel(opts.model));
  if (opts.jsonSchema) args.push('--json-schema', JSON.stringify(opts.jsonSchema));
  if (opts.resumeId) args.push('--conversation', opts.resumeId);
  args.push('-p', '');
  return args;
}

function buildPrompt(opts: RunOptions & { readOnly?: boolean; deniedPaths?: string[] }): string {
  const rules: string[] = [];
  if (opts.append?.trim()) rules.push(opts.append.trim());
  if (opts.deniedPaths?.length) {
    rules.push(
      `Do not read, list, search, or modify any path under: ${opts.deniedPaths.join(', ')}. Any linked notes you need are already included above.`,
    );
  }
  rules.push('Never run `git push` or push commits to any remote.');
  return `${opts.prompt}\n\nClauto instructions:\n${rules.join('\n\n')}`;
}

function describeTool(call?: { name?: string; args?: Record<string, unknown> }): string {
  if (!call?.name) return 'tool';
  const a = call.args ?? {};
  const cmd = a.CommandLine ?? a.command ?? a.cmd;
  if (typeof cmd === 'string' && cmd) return `${call.name}: ${cmd.slice(0, 120)}`;
  const path = a.Path ?? a.TargetFile ?? a.SearchPath ?? a.DirectoryPath ?? a.path ?? a.file_path;
  if (typeof path === 'string' && path) return `${call.name}: ${path}`;
  const query = a.Query ?? a.Pattern ?? a.query;
  if (typeof query === 'string' && query) return `${call.name}: ${query.slice(0, 80)}`;
  return call.name;
}

function parseStructured(text: string): Record<string, unknown> | null {
  const t = text.trim();
  if (!t) return null;
  for (const candidate of [t, t.match(/\{[\s\S]*\}/)?.[0]]) {
    if (!candidate) continue;
    try {
      const v = JSON.parse(candidate);
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      /* try next */
    }
  }
  return null;
}

/**
 * One line of agy's stream-json output in the flat shape the parser reads. agy 1.5 wraps each event,
 * `{"event":"result","result":{…}}` with the conversation id next to it, where earlier versions wrote
 * `{"type":"result",…}`; both are read.
 */
export function flatEvent(line: any): any {
  if (!line || typeof line !== 'object' || typeof line.event !== 'string') return line;
  const inner = line[line.event];
  const { event, [event]: _inner, ...rest } = line;
  return { ...rest, ...(inner && typeof inner === 'object' && !Array.isArray(inner) ? inner : {}), type: event };
}

export async function runAntigravity(opts: RunOptions & { readOnly?: boolean; deniedPaths?: string[] }): Promise<RunResult> {
  const res: RunResult = {
    ok: false,
    text: '',
    structured: null,
    sessionId: opts.resumeId ?? null,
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
  let completed = false;
  const fullPrompt = buildPrompt(opts);

  const out = await spawnJsonLines({
    bin: antigravityBin(),
    args: antigravityArgs(opts),
    cwd: opts.cwd,
    env: antigravityEnv(opts.apiKey, opts.env),
    signal: opts.signal,
    stdin: JSON.stringify({ event: 'user', message: { text: fullPrompt, content: fullPrompt } }) + '\n',
    onJson: (line: any) => {
      const d = flatEvent(line);
      if (d.type === 'init') {
        const cid =
          typeof d.conversation_id === 'string' && d.conversation_id
            ? d.conversation_id
            : typeof d.session_id === 'string' && d.session_id
              ? d.session_id
              : null;
        if (cid) {
          res.sessionId = cid;
          emit({ kind: 'session', id: cid });
        }
        if (typeof d.model === 'string' && d.model) emit({ kind: 'info', text: `model ${d.model}` });
      } else if (d.type === 'step_update') {
        const delta = d.delta?.text_delta ?? d.text_delta;
        const call = d.step?.tool_call ?? d.tool_call;
        if (d.step_type === 'agent_response' && typeof delta === 'string' && delta) {
          res.text += delta;
          emit({ kind: 'text', text: delta });
        } else if (d.step_type === 'tool' && String(d.status ?? d.state).toUpperCase() === 'ACTIVE' && call) {
          emit({ kind: 'tool', text: describeTool(call) });
        }
      } else if (d.type === 'result') {
        completed = true;
        const cid = typeof d.conversation_id === 'string' && d.conversation_id ? d.conversation_id : null;
        if (cid && !res.sessionId) {
          res.sessionId = cid;
          emit({ kind: 'session', id: cid });
        }
        if (typeof d.response === 'string' && d.response) {
          if (!res.text) emit({ kind: 'text', text: d.response });
          res.text = d.response;
        }
        if (d.structured_output && typeof d.structured_output === 'object' && !Array.isArray(d.structured_output)) {
          res.structured = d.structured_output as Record<string, unknown>;
        }
        const u = d.usage ?? {};
        res.tokens = {
          input: Number(u.input_tokens ?? 0),
          output: Number(u.output_tokens ?? 0),
          cacheRead: Number(u.cache_read_tokens ?? 0),
          cacheWrite: Number(u.cache_write_tokens ?? 0),
          thinking: Number(u.thinking_tokens ?? 0),
        };
        if (String(d.status).toLowerCase() === 'error' || d.error) {
          res.error = String(
            typeof d.error === 'string' ? d.error : d.error?.message ?? d.response ?? 'Antigravity run failed',
          );
        }
      }
    },
  });

  res.killed = out.killed;
  res.ok = completed && out.code === 0 && !res.killed && !res.error && !out.timedOut;
  if (opts.jsonSchema && res.ok && !res.structured) {
    res.structured = parseStructured(res.text);
    if (!res.structured) {
      res.ok = false;
      res.error = 'Antigravity returned invalid structured output';
    }
  }
  if (!res.ok) {
    res.error = out.timedOut ?? (res.killed
      ? 'stopped'
      : res.error || out.stderrTail || out.nonJson.join('\n') || `agy exited with code ${out.code}`);
    res.rateLimited =
      !res.killed && (RATE_LIMIT_RE.test(res.error) || /resource[ _-]?exhausted|quota.*exceeded/i.test(res.error));
    res.unavailable =
      !res.killed &&
      !res.rateLimited &&
      (OUTAGE_RE.test(res.error) ||
        /ENOENT|command not found|not recognized|not logged in|sign in|login required|unauthenticated/i.test(res.error));
    if (res.unavailable && res.tokens.input === 0) res.sessionId = null;
  }
  return res;
}

/** Whether the Antigravity CLI is installed and answers (`agy --version`). Reads nothing from any account. */
export function antigravityInstalled(timeoutMs = 10_000): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(antigravityBin(), ['--version'], {
      env: antigravityEnv(),
      stdio: 'ignore',
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      killTree(child);
      resolve(false);
    }, timeoutMs);
    child.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}
