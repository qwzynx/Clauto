import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { CODEX_EFFORTS, EFFORTS, PROVIDERS, PROVIDER_SHORT, type Choice, type Estimate, type ManualOverride, type Provider, type Rung, type Settings } from '../../shared/types.ts';
import { limitsFor } from '../../shared/limits.ts';
import { choose, isAntigravityModel, isClaudeModel, parseTag } from './usage/presets.ts';
import { claudeBin, runClaude } from './claude/claude.ts';
import { codexBin, runCodex } from './codex/codex.ts';
import { antigravityBin, runAntigravity } from './antigravity/antigravity.ts';
import { which } from './platform.ts';
import type { RunOptions, RunResult } from './claude/types.ts';

export { CODEX_EFFORTS };

/**
 * What the server needs to run a provider. Each one Clauto knows (see PROVIDER_INFO) has an adapter here;
 * docs/providers.md describes what a new one (Kimi, a local model) brings with it.
 */
export interface ProviderAdapter {
  /** The CLI it runs: a name on PATH or a full path. */
  bin: () => string;
  /** One run of that CLI, its output turned into Clauto's events and result. */
  run: (opts: RunOptions & { readOnly?: boolean; deniedPaths?: string[] }) => Promise<RunResult>;
  /** Who issues the API keys its API billing takes, and whether a pasted key looks like one of theirs. */
  keyVendor: string;
  keyLooksRight: (key: string) => boolean;
}
export const ADAPTERS: Record<Provider, ProviderAdapter> = {
  claude: { bin: claudeBin, run: runClaude, keyVendor: 'Anthropic', keyLooksRight: (k) => /^sk-ant-[\w-]{10,}$/.test(k) },
  codex: { bin: codexBin, run: runCodex, keyVendor: 'OpenAI', keyLooksRight: (k) => /^sk-[\w-]{20,}$/.test(k) && !k.startsWith('sk-ant-') },
  antigravity: { bin: antigravityBin, run: runAntigravity, keyVendor: 'Google Gemini', keyLooksRight: (k) => /^AIza[\w-]{20,}$/.test(k) },
};

/** Whether a provider's CLI is on this computer. Says nothing about its login. */
export function installed(p: Provider): boolean {
  const bin = ADAPTERS[p].bin();
  return isAbsolute(bin) ? existsSync(bin) : !!which(bin);
}

export const isProvider = (v: unknown): v is Provider => typeof v === 'string' && (PROVIDERS as string[]).includes(v);
/** Whether you added a provider in Settings; one you didn't is never checked, shown or run. */
export const added = (s: Pick<Settings, 'providers'>, p: Provider) => s.providers.includes(p);
/** Why a run can't use a provider you didn't add, for errors and autopilot's reasons. */
export const notAdded = (p: Provider) => `${PROVIDER_SHORT[p]} isn't added. Add it in Settings → Providers & billing.`;
/**
 * The meta key of a provider's own state: Claude's has the bare name it had before there were other
 * providers ("usage", "providerDown"), the others' end in their id ("usage:codex", "usage:antigravity").
 */
export const metaKey = (base: string, p: Provider) => (p === 'claude' ? base : `${base}:${p}`);

/** The provider a pair's lead hands its card to for review. */
export const otherProvider = (p: Provider, providers: readonly Provider[] = PROVIDERS): Provider =>
  providers.find((x) => x !== p) ?? (p === 'claude' ? 'codex' : 'claude');
/** Codex's ladder before one is set: a model (the CLI's default unless named) at each of its efforts. */
export const codexLadderOf = (model = 'default'): Rung[] => CODEX_EFFORTS.map((effort) => ({ model, effort }));
/** Antigravity's ladder before one is set: a model (the CLI's default unless named) at each of its efforts. */
export const antigravityLadderOf = (model = 'default'): Rung[] => EFFORTS.map((effort) => ({ model, effort }));
/** The settings as one provider sees them: its own ladder, autopilot's range on it, Icebox ideas model and limits in place of Claude's or the shared ones. */
export function providerSettings(s: Settings, p: Provider): Settings {
  if (p === 'claude') return s;
  if (p === 'antigravity') {
    return {
      ...s,
      ladder: s.antigravityLadder ?? antigravityLadderOf(),
      range: s.antigravityRange ?? { min: null, max: null },
      ideas: s.antigravityIdeas ?? { model: 'default', effort: 'low' },
      ...limitsFor(s, p),
    };
  }
  return { ...s, ladder: s.codexLadder, range: s.codexRange, ideas: s.codexIdeas, ...limitsFor(s, p) };
}
export function providerChoice(s: Settings, provider: Provider, dial: number, prompt: string, manual?: ManualOverride): Choice {
  return { ...choose(providerSettings(s, provider), dial, prompt, manual), provider };
}
/** Which provider runs a model: Codex/Antigravity for one on its ladder (or a Gemini/GPT-OSS model on Antigravity), Claude for one on Claude's or any Claude model name, null for none. */
export function modelProvider(s: Settings, model: string): Provider | null {
  const m = model.toLowerCase();
  if (m === 'default') return null;
  if (s.codexLadder.some((r) => r.model.toLowerCase() === m)) return 'codex';
  if ((s.antigravityLadder ?? []).some((r) => r.model.toLowerCase() === m) || isAntigravityModel(model)) return 'antigravity';
  if (s.ladder.some((r) => r.model.toLowerCase() === m) || isClaudeModel(model)) return 'claude';
  return null;
}
/** The provider a card's "#model" tag names, if it has one (see parseTag). */
export function tagProvider(s: Settings, text: string): Provider | null {
  const codex = parseTag(text, s.codexLadder).tag;
  if (codex && modelProvider(s, codex.model) === 'codex') return 'codex';
  const agy = parseTag(text, s.antigravityLadder ?? antigravityLadderOf()).tag;
  if (agy && modelProvider(s, agy.model) === 'antigravity') return 'antigravity';
  const claude = parseTag(text, s.ladder).tag;
  return claude && modelProvider(s, claude.model) === 'claude' ? 'claude' : null;
}
/** Codex and Antigravity report tokens and account quotas, not a dollar cost, so until Clauto has learned what their runs cost in quota there is no per-run estimate. */
export function unknownEstimate(): Estimate {
  return { units: { lo: 0, mid: 0, hi: 0 }, window: null, week: null, basis: 'prior', samples: 0, calibrated: false };
}
