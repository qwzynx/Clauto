import spawn from 'cross-spawn';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnJsonLines } from '../claude/spawn.ts';
import { killTree } from '../platform.ts';
import { emptyTokens, OUTAGE_RE, RATE_LIMIT_RE, type RunOptions, type RunResult } from '../claude/types.ts';

export const codexBin = () => process.env.CLAUTO_CODEX_BIN ?? 'codex';

/**
 * Inherited keys and tokens must not change who pays: without `apiKey` Codex runs on its saved ChatGPT login,
 * with it on that API key alone (CODEX_API_KEY, which `codex exec` reads).
 */
export function codexEnv(apiKey?: string | null, extra?: Record<string, string>): NodeJS.ProcessEnv {
  const { OPENAI_API_KEY: _openai, CODEX_API_KEY: _codex, CODEX_ACCESS_TOKEN: _token, ...env } = { ...process.env, ...extra };
  if (apiKey) env.CODEX_API_KEY = apiKey;
  return env;
}

/** Codex structured outputs require every object property and disallow extra properties. */
export function strictSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(strictSchema);
  const out: any = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, strictSchema(v)]));
  if (out.type === 'object' && out.properties) {
    for (const key of Object.keys(out.properties)) {
      if (!(schema.required ?? []).includes(key)) out.properties[key] = { anyOf: [out.properties[key], { type: 'null' }] };
    }
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}

export function codexArgs(opts: RunOptions & { readOnly?: boolean; deniedPaths?: string[] }, schemaFile?: string, platform: NodeJS.Platform = process.platform): string[] {
  // A controlled profile preserves vault read denials, including on resumed sessions. Never bypass the sandbox.
  const fs: Record<string, string> = { ':root': 'read', ':workspace_roots': opts.readOnly ? 'read' : 'write' };
  for (const p of opts.deniedPaths ?? []) fs[p] = 'deny';
  const permissions = `{ extends = ${JSON.stringify(opts.readOnly ? ':read-only' : ':workspace')}, filesystem = { ${Object.entries(fs).map(([p, access]) => `${JSON.stringify(p)} = ${JSON.stringify(access)}`).join(', ')} }, network = { enabled = false } }`;
  const args = ['exec'];
  if (opts.resumeId) args.push('resume');
  args.push('--json', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--strict-config',
    '-c', `forced_login_method=${opts.apiKey ? '"api"' : '"chatgpt"'}`, '-c', 'approval_policy="never"',
    '-c', 'default_permissions="clauto"', '-c', `permissions.clauto=${permissions}`,
    '-c', `model_reasoning_effort=${JSON.stringify(opts.effort === 'max' ? 'xhigh' : opts.effort)}`);
  // --ignore-user-config also drops the user's Windows sandbox selection. The
  // restricted-token fallback cannot enforce our vault read denials. Prefer MXC
  // where available and use the elevated backend otherwise; never drop denials.
  if (platform === 'win32') args.push('-c', 'features.prefer_mxc=true', '-c', 'windows.sandbox="elevated"');
  if (opts.model && opts.model !== 'default') args.push('--model', opts.model);
  if (schemaFile) args.push('--output-schema', schemaFile);
  if (opts.resumeId) args.push(opts.resumeId);
  args.push('-');
  return args;
}

export async function runCodex(opts: RunOptions & { readOnly?: boolean; deniedPaths?: string[] }): Promise<RunResult> {
  const res: RunResult = { ok: false, text: '', structured: null, sessionId: opts.resumeId ?? null, tokens: emptyTokens(), costUnits: 0, models: {}, rate: null, ctxTokens: null, denials: [], rateLimited: false, unavailable: false, error: null, killed: false };
  const emit = opts.onEvent ?? (() => {});
  let completed = false;
  const temp = opts.jsonSchema ? mkdtempSync(join(tmpdir(), 'clauto-codex-')) : null;
  try {
    const schemaFile = temp ? join(temp, 'schema.json') : undefined;
    if (schemaFile) writeFileSync(schemaFile, JSON.stringify(strictSchema(opts.jsonSchema)));
    const out = await spawnJsonLines({
      bin: codexBin(), args: codexArgs(opts, schemaFile), cwd: opts.cwd, env: codexEnv(opts.apiKey, opts.env), signal: opts.signal,
      stdin: opts.prompt + (opts.append ? `\n\nClauto instructions:\n${opts.append}` : ''),
      onJson: (d: any) => {
        if (d.type === 'thread.started' && typeof d.thread_id === 'string') {
          res.sessionId = d.thread_id;
          emit({ kind: 'session', id: d.thread_id });
        }
        if (d.type === 'item.completed' && d.item?.type === 'agent_message') {
          res.text = d.item.text ?? '';
          emit({ kind: 'text', text: res.text });
        } else if (d.type === 'item.started' || d.type === 'item.completed') {
          const i = d.item ?? {};
          if (i.type === 'command_execution' || i.type === 'file_change' || i.type === 'mcp_tool_call') {
            emit({ kind: 'tool', text: `${i.type}: ${i.command ?? i.tool ?? JSON.stringify(i.changes ?? [])}` });
          }
        }
        if (d.type === 'turn.completed') {
          completed = true;
          const u = d.usage ?? {};
          res.tokens = { input: Math.max(0, (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0)), cacheRead: u.cached_input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWrite: 0, thinking: u.reasoning_output_tokens ?? 0 };
        }
        if (d.type === 'turn.failed') res.error = String(d.error?.message ?? 'Codex turn failed');
        // Error events can describe recoverable reconnects; only a failed turn/exit determines failure.
        if (d.type === 'error') emit({ kind: 'info', text: String(d.message ?? d.error?.message ?? 'Codex reconnecting') });
      },
    });
    res.killed = out.killed;
    res.ok = completed && out.code === 0 && !res.killed && !res.error && !out.timedOut;
    if (!res.ok) {
      res.error = out.timedOut ?? (res.killed ? 'stopped' : res.error || out.stderrTail || out.nonJson.join('\n') || `codex exited with code ${out.code}`);
      res.rateLimited = !res.killed && RATE_LIMIT_RE.test(res.error);
      // A sandbox that cannot start is a provider/environment failure, not a
      // failed card. Let autopilot park and retry without spending card retries.
      res.unavailable = !res.killed && !res.rateLimited && (OUTAGE_RE.test(res.error) || /ENOENT|command not found|not recognized|failed to prepare (?:fs sandbox|windows sandbox wrapper)|windows unelevated restricted-token sandbox cannot enforce deny-read restrictions/i.test(res.error));
    }
    if (opts.jsonSchema && res.ok) {
      try { res.structured = JSON.parse(res.text); }
      catch { res.ok = false; res.error = 'Codex returned invalid structured output'; }
    }
    return res;
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}

/** Whether the Codex CLI is installed and answers (`codex --version`). Reads nothing from any account. */
export function codexInstalled(timeoutMs = 10_000): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(codexBin(), ['--version'], { env: codexEnv(), stdio: 'ignore', windowsHide: true });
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
