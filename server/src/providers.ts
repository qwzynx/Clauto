import { CODEX_EFFORTS, type Choice, type Estimate, type ManualOverride, type Provider, type Rung, type Settings } from '../../shared/types.ts';
import { limitsFor } from '../../shared/limits.ts';
import { choose, isClaudeModel, parseTag } from './usage/presets.ts';

export { CODEX_EFFORTS };
export const otherProvider = (p: Provider): Provider => p === 'claude' ? 'codex' : 'claude';
/** Codex's ladder before one is set: a model (the CLI's default unless named) at each of its efforts. */
export const codexLadderOf = (model = 'default'): Rung[] => CODEX_EFFORTS.map((effort) => ({ model, effort }));
/** The settings as one provider sees them: its own ladder, Icebox ideas model and limits in place of Claude's or the shared ones. */
export function providerSettings(s: Settings, p: Provider): Settings {
  return p === 'claude' ? s : { ...s, ladder: s.codexLadder, ideas: s.codexIdeas, ...limitsFor(s, p) };
}
export function providerChoice(s: Settings, provider: Provider, dial: number, prompt: string, manual?: ManualOverride): Choice {
  return { ...choose(providerSettings(s, provider), dial, prompt, manual), provider };
}
/** Which provider runs a model: Codex for one on its ladder, Claude for one on Claude's or any Claude model name, null for neither. */
export function modelProvider(s: Settings, model: string): Provider | null {
  const m = model.toLowerCase();
  if (s.codexLadder.some((r) => r.model.toLowerCase() === m)) return 'codex';
  if (s.ladder.some((r) => r.model.toLowerCase() === m) || isClaudeModel(model)) return 'claude';
  return null;
}
/** The provider a card's "#model" tag names, if it has one (see parseTag): Codex for a model on its ladder, else Claude. */
export function tagProvider(s: Settings, text: string): Provider | null {
  const codex = parseTag(text, s.codexLadder).tag;
  if (codex && modelProvider(s, codex.model) === 'codex') return 'codex';
  return parseTag(text, s.ladder).tag ? 'claude' : null;
}
/** Codex reports tokens and account quotas, not a dollar cost, so until Clauto has learned what its runs cost in quota there is no per-run estimate. */
export function unknownEstimate(): Estimate {
  return { units: { lo: 0, mid: 0, hi: 0 }, window: null, week: null, basis: 'prior', samples: 0, calibrated: false };
}
