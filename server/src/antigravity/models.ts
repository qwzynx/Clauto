import spawn from 'cross-spawn';
import type { ModelOption, ModelOptions } from '../../../shared/types.ts';
import { killTree } from '../platform.ts';
import { antigravityBin, antigravityEnv, baseAntigravityModel } from './antigravity.ts';

const DESCRIPTIONS: Record<string, string> = {
  'gemini-3.8-flash': 'Fast, lightweight Gemini model for everyday tasks.',
  'gemini-4-argon': 'Balanced flagship Gemini model for coding and reasoning.',
  'claude-sonnet-5-5': 'Anthropic Sonnet 5.5 via Antigravity.',
  'claude-opus-5-5': 'Anthropic Opus 5.5 via Antigravity for deep reasoning.',
  'gpt-oss-120b': 'Open-weight 120B model via Antigravity.',
};

const WORD_LABELS: Record<string, string> = {
  gemini: 'Gemini',
  claude: 'Claude',
  gpt: 'GPT',
  oss: 'OSS',
  argon: 'Argon',
  flash: 'Flash',
  pro: 'Pro',
  ultra: 'Ultra',
  sonnet: 'Sonnet',
  opus: 'Opus',
  haiku: 'Haiku',
};

/** Turns a base model id like `gemini-4-argon` or `claude-sonnet-5-5` into a human-friendly label. */
export function formatAntigravityModelLabel(id: string): string {
  const normalized = id.replace(/-(sonnet|opus|haiku)-(\d+)-(\d+)$/i, '-$1-$2.$3');
  const parts = normalized.split('-').map((p) => {
    const low = p.toLowerCase();
    if (WORD_LABELS[low]) return WORD_LABELS[low];
    if (/^\d+b$/i.test(p)) return p.toUpperCase();
    if (/^\d+(\.\d+)?$/.test(p)) return p;
    return p.charAt(0).toUpperCase() + p.slice(1);
  });
  return parts.join(' ').replace(/\bGPT OSS\b/, 'GPT-OSS');
}

/**
 * Parses `agy models` stdout into deduplicated base model families, with `default` first
 * (labeled with the CLI's default model when marked `(default)`).
 */
export function parseAntigravityModels(stdout: string): ModelOption[] {
  const seen = new Map<string, ModelOption>();
  let defaultLabel: string | null = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^available models:?$/i.test(line)) continue;
    const isDefault = /\(default\)/i.test(line);
    const cleaned = line.replace(/\(default\)/gi, '').trim();
    const match = cleaned.match(/^([a-z0-9][\w.-]*)(?:\s+—\s+|\s+-\s+)?(.*)$/i);
    if (!match) continue;
    const rawId = match[1];
    const extraDesc = match[2]?.trim() || undefined;
    const baseId = baseAntigravityModel(rawId);
    if (!baseId || baseId === 'default') continue;
    const label = formatAntigravityModelLabel(baseId);
    if (isDefault && !defaultLabel) defaultLabel = label;
    if (!seen.has(baseId)) {
      const desc = extraDesc || DESCRIPTIONS[baseId];
      seen.set(baseId, { id: baseId, label, ...(desc ? { description: desc } : {}) });
    }
  }

  return [
    {
      id: 'default',
      label: defaultLabel ? `Default (${defaultLabel})` : 'Default',
      description: "The Antigravity CLI's own default model",
    },
    ...seen.values(),
  ];
}

/** Reads the account's available models from `agy models`. Read-only, nothing billed. */
export async function fetchAntigravityModels(timeoutMs = 15_000): Promise<ModelOptions> {
  return new Promise((resolve) => {
    const child = spawn(antigravityBin(), ['models'], {
      env: antigravityEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let settled = false;
    let stdout = '';
    let stderr = '';
    const done = (result: ModelOptions) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killTree(child);
      resolve(result);
    };
    const timer = setTimeout(() => {
      done({ models: [{ id: 'default', label: 'Default' }], error: 'Antigravity took too long to list its models.' });
    }, timeoutMs);

    child.on('error', (err: NodeJS.ErrnoException) => {
      done({
        models: [{ id: 'default', label: 'Default' }],
        error:
          err.code === 'ENOENT'
            ? 'Antigravity CLI (agy) is not installed.'
            : `Antigravity could not list its models: ${err.message}`,
      });
    });
    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf8');
    });
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });
    child.on('close', (code) => {
      const models = parseAntigravityModels(stdout);
      if (code === 0 && models.length > 1) {
        done({ models, error: null });
      } else {
        done({
          models: [{ id: 'default', label: 'Default' }],
          error: stderr.trim() || 'Antigravity listed no models for this account.',
        });
      }
    });
  });
}
