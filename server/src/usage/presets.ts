import type { Choice, Effort, ManualOverride, PresetId, Rung, Settings } from '../../../shared/types.ts';

export const PRESET_DIAL: Record<PresetId, number> = { low: 0.15, balanced: 0.5, max: 0.9 };

export function presetOf(dial: number): PresetId {
  return dial < 0.34 ? 'low' : dial < 0.67 ? 'balanced' : 'max';
}

const HEAVY =
  /\b(refactor|architect\w*|redesign|migrat\w*|rewrite|implement\w*|build|entire|whole|across|end-to-end|integrat\w*|optimi[sz]\w*|performance|security|debug\w*|race condition|concurren\w*|from scratch|feature)\b/gi;
const LIGHT = /\b(typo|rename|explain|what is|what's|summari[sz]e|quick|small|one-line|comment|format|lint|tweak|bump)\b/gi;
const FILE_REF = /\b[\w./-]+\.(ts|tsx|js|jsx|mjs|py|rs|go|svelte|vue|java|kt|c|cpp|h|md|json|css|html|sql|toml|yaml|yml)\b/g;

/** 0 (trivial) .. 1 (large multi-file task), from the prompt text alone. */
export function complexity(prompt: string): number {
  const tokens = Math.max(1, prompt.length / 4);
  const lenScore = Math.min(1, Math.log10(tokens) / 3.5);
  const heavy = Math.min(0.4, (prompt.match(HEAVY)?.length ?? 0) * 0.12);
  const light = Math.min(0.3, (prompt.match(LIGHT)?.length ?? 0) * 0.12);
  const bullets = Math.min(0.2, (prompt.match(/^\s*([-*]|\d+\.)\s+/gm)?.length ?? 0) * 0.03);
  const files = Math.min(0.2, new Set(prompt.match(FILE_REF) ?? []).size * 0.04);
  const score = 0.1 + 0.35 * lenScore + heavy - light + bullets + files;
  return Math.round(Math.min(1, Math.max(0, score)) * 100) / 100;
}

/**
 * Pick a rung on the cost ladder. The dial sets the centre and a
 * band of ±25% of the ladder; prompt complexity moves the pick within the band.
 */
export function pickRung(ladder: Rung[], dial: number, cx: number): Rung {
  const n = ladder.length;
  if (n === 0) throw new Error('empty model ladder');
  const span = n - 1;
  const base = dial * span;
  const lo = Math.max(0, Math.floor(base - 0.25 * span));
  const hi = Math.min(span, Math.ceil(base + 0.25 * span));
  const idx = Math.round(base + (cx - 0.5) * 0.5 * span);
  return ladder[Math.min(hi, Math.max(lo, idx))];
}

/**
 * Autopilot's Auto setting (the middle of a project's dial): the card's complexity picks
 * from the whole ladder, so small cards get cheap runs and big ones get strong runs. Where
 * the knob sits inside the Auto region only nudges the pick up or down.
 */
export function autoRung(ladder: Rung[], dial: number, cx: number): Rung {
  const n = ladder.length;
  if (n === 0) throw new Error('empty model ladder');
  const idx = Math.round((cx + dial - PRESET_DIAL.balanced) * (n - 1));
  return ladder[Math.min(n - 1, Math.max(0, idx))];
}

/** Whether a project's dial sits on Auto, where autopilot sizes each card up itself. */
export const isAuto = (dial: number) => presetOf(dial) === 'balanced';

export interface Tag {
  model: string;
  effort?: Effort;
}

const TAG = /[ \t]*(?<!\S)#([\w-]+(?:\.[\w-]+)*)(?:[ \t]+(low|medium|high|xhigh|max))?(?![\w-])/gi;

/** Finds a "#model [effort]" tag such as "#opus max" and removes it from the text. Only models on the ladder count, so "#123" stays. */
export function parseTag(text: string, ladder: Rung[]): { tag: Tag | null; text: string } {
  for (const m of text.matchAll(TAG)) {
    const rung = ladder.find((r) => r.model.toLowerCase() === m[1].toLowerCase());
    if (!rung) continue;
    const effort = m[2]?.toLowerCase() as Effort | undefined;
    const rest = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim();
    return { tag: { model: rung.model, ...(effort && { effort }) }, text: rest };
  }
  return { tag: null, text };
}

/** A tag names the model; without an effort, the dial and complexity pick among that model's rungs. */
export function tagOverride(ladder: Rung[], tag: Tag, dial: number, cx: number, auto = false): ManualOverride {
  const rungs = ladder.filter((r) => r.model === tag.model);
  return { model: tag.model, effort: tag.effort ?? (auto ? autoRung : pickRung)(rungs, dial, cx).effort };
}

/** `auto` is for autopilot runs on a project whose dial sits on Auto (see autoRung). */
export function choose(settings: Settings, dial: number, prompt: string, manual: ManualOverride = {}, auto = false): Choice {
  const cx = complexity(prompt);
  const rung = (auto ? autoRung : pickRung)(settings.ladder, dial, cx);
  const preset = presetOf(dial);
  return {
    model: manual.model || rung.model,
    effort: manual.effort ?? rung.effort,
    appendNote: preset === 'low' ? settings.economyNote : '',
    complexity: cx,
    preset,
  };
}
