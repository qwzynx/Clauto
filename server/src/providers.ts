import type { Choice, Effort, Estimate, ManualOverride, Provider, Project, Settings } from '../../shared/types.ts';
import { choose } from './usage/presets.ts';

export const otherProvider = (p: Provider): Provider => p === 'claude' ? 'codex' : 'claude';
export const projectProvider = (p: Project): Provider => p.provider === 'both' ? p.leadProvider : p.provider ?? 'claude';
/** Codex's reasoning efforts; its CLI takes no "max". */
export const CODEX_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh'];
export function providerSettings(s: Settings, p: Provider): Settings {
  return p === 'claude' ? s : { ...s, ladder: CODEX_EFFORTS.map((effort) => ({ model: s.codexModel, effort })) };
}
export function providerChoice(s: Settings, provider: Provider, dial: number, prompt: string, manual?: ManualOverride): Choice {
  return { ...choose(providerSettings(s, provider), dial, prompt, manual), provider };
}
/** Codex reports tokens and account quotas, not a dollar cost, so until Clauto has learned what its runs cost in quota there is no per-run estimate. */
export function unknownEstimate(): Estimate {
  return { units: { lo: 0, mid: 0, hi: 0 }, window: null, week: null, basis: 'prior', samples: 0, calibrated: false };
}
