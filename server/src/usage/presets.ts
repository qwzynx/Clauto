import type { Choice, Effort, ManualOverride, PresetId, Rung, Settings } from '../../../shared/types.ts';
import { sizeCard } from './sizing.ts';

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

/** 0 (a typo) .. 1 (a big change), for a kanban card's own text (see sizeCard). */
export const cardComplexity = (card: string) => sizeCard(card).cx;

/**
 * How far up the ladder (from its first non-Haiku rung, 0, to its top, 1) Auto puts a card of each size:
 * a typo, a rename or a test stays at the bottom, a fix or a plain feature sits in the middle, a feature
 * or a change that reaches into several parts of the code climbs to the upper rungs, and only the
 * biggest cards reach the top. Points in between are joined by straight lines.
 */
const AUTO_CURVE: [number, number][] = [
  [0, 0],
  [0.2, 0],
  [0.5, 0.6],
  [1, 0.94],
];

function autoCurve(cx: number): number {
  const x = Math.min(1, Math.max(0, cx));
  for (let i = 1; i < AUTO_CURVE.length; i++) {
    const [x0, y0] = AUTO_CURVE[i - 1];
    const [x1, y1] = AUTO_CURVE[i];
    if (x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  }
  return AUTO_CURVE.at(-1)![1];
}

/** The first rung Auto starts from: Haiku is cheap but weak at a whole coding task, so Auto only gets there by leaning down. */
export const autoFloor = (ladder: Rung[]) => Math.max(0, ladder.findIndex((r) => family(r.model) !== 'haiku'));

/**
 * Where on the cost ladder (cheapest first) a run sits, and the band the dial allows around it.
 * On Auto (`auto`: a project's dial in the middle) the card's size alone places it, from `floor` (the
 * first rung Auto uses, see autoFloor) for a rename up to the strongest rung for the biggest change
 * (see AUTO_CURVE); where the knob sits inside the Auto region only nudges the pick. Otherwise the dial
 * sets the centre of a band of ±25% of the ladder and the size moves the pick within it.
 */
export function rungIndex(n: number, dial: number, cx: number, auto = false, floor = 0): { idx: number; lo: number; hi: number } {
  if (n === 0) throw new Error('empty model ladder');
  const span = n - 1;
  if (auto) {
    const from = Math.min(span, Math.max(0, floor));
    const at = from + autoCurve(cx) * (span - from) + (dial - PRESET_DIAL.balanced) * span;
    return { idx: Math.min(span, Math.max(0, Math.round(at))), lo: 0, hi: span };
  }
  const base = dial * span;
  const lo = Math.max(0, Math.floor(base - 0.25 * span));
  const hi = Math.min(span, Math.ceil(base + 0.25 * span));
  return { idx: Math.min(hi, Math.max(lo, Math.round(base + (cx - 0.5) * 0.5 * span))), lo, hi };
}

/** Pick a rung on the cost ladder: the dial sets the centre and a band of ±25% of the ladder; the card's size moves the pick within the band. */
export function pickRung(ladder: Rung[], dial: number, cx: number): Rung {
  return ladder[rungIndex(ladder.length, dial, cx).idx];
}

/** Autopilot's Auto setting (the middle of a project's dial) picks what does the card best (see rungIndex); autopilot's effort setting then leans it per card (see lean). */
export function autoRung(ladder: Rung[], dial: number, cx: number): Rung {
  return ladder[rungIndex(ladder.length, dial, cx, true, autoFloor(ladder)).idx];
}

/** Whether a project's dial sits on Auto, where autopilot sizes each card up itself. */
export const isAuto = (dial: number) => presetOf(dial) === 'balanced';

export interface Tag {
  model: string;
  effort?: Effort;
}

const EFFORT = 'low|medium|high|xhigh|max';
// "#opus max", "#opus/max", "#opus:max", "#opus-max", "#opus_max", "#{opus max}", "#{{opus max}}", or just "#opus".
const TAG = new RegExp(
  `[ \\t]*(?<!\\S)#(\\{\\{?)?[ \\t]*([\\w-]+(?:\\.[\\w-]+)*(?:\\[1m\\])?)(?:(?:[ \\t]+|[/:])(${EFFORT}))?[ \\t]*(\\}\\}?)?(?![\\w-])`,
  'gi',
);
const TRAILING_EFFORT = new RegExp(`^(.+)[-_](${EFFORT})$`, 'i');
/** Any Claude model the CLI takes: an alias ("opus") or a full id ("claude-opus-5-5"), optionally with "[1m]". */
const CLAUDE_MODEL = /^(?:claude-[\w.-]+|(?:haiku|sonnet|opus|opusplan|fable|mythos)(?:-[\w.-]+)?)(?:\[1m\])?$/i;
export const isClaudeModel = (name: string) => CLAUDE_MODEL.test(name);
/** Any native Antigravity model family ("gemini-4-argon", "gemini-3.8-flash", "gpt-oss-120b"). */
const ANTIGRAVITY_MODEL = /^(?:gemini-[\w.-]+|gpt-oss-[\w.-]+)$/i;
export const isAntigravityModel = (name: string) => ANTIGRAVITY_MODEL.test(name);

/**
 * Finds a "#model [effort]" tag such as "#opus max" and removes it from the text. A model on the
 * ladder, any Claude model, or any Antigravity model counts, so "#123" and "#bug" stay. The ladder's spelling wins.
 */
export function parseTag(text: string, ladder: Rung[]): { tag: Tag | null; text: string } {
  for (const m of text.matchAll(TAG)) {
    if ((m[1] ?? '').length !== (m[4] ?? '').length) continue;
    let name = m[2];
    let effort = m[3]?.toLowerCase() as Effort | undefined;
    const glued = !effort && !onLadder(ladder, name) ? TRAILING_EFFORT.exec(name) : null;
    if (glued) {
      name = glued[1];
      effort = glued[2].toLowerCase() as Effort;
    }
    const model =
      onLadder(ladder, name)?.model ??
      (CLAUDE_MODEL.test(name) || ANTIGRAVITY_MODEL.test(name) ? name.toLowerCase() : null);
    if (!model) continue;
    const rest = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim();
    return { tag: { model, ...(effort && { effort }) }, text: rest };
  }
  return { tag: null, text };
}

function onLadder(ladder: Rung[], model: string): Rung | undefined {
  return ladder.find((r) => r.model.toLowerCase() === model.toLowerCase());
}

/**
 * A tag names the model, and that model always runs. Without an effort, the dial and complexity
 * pick among that model's rungs (or its family's, or the whole ladder's when it has none).
 */
export function tagOverride(ladder: Rung[], tag: Tag, dial: number, cx: number, auto = false): ManualOverride {
  if (tag.effort) return { model: tag.model, effort: tag.effort };
  const fam = family(tag.model);
  const own = ladder.filter((r) => r.model === tag.model);
  const kin = ladder.filter((r) => family(r.model) === fam);
  const rungs = own.length ? own : kin.length ? kin : ladder;
  return { model: tag.model, effort: (auto ? autoRung : pickRung)(rungs, dial, cx).effort };
}

/** Model family, so "sonnet" and "claude-sonnet-5" (or "gemini-3.8-flash" and "gemini-4-argon") share what was learned. */
export function family(model: string): string {
  const m = model.toLowerCase();
  return m.match(/haiku|sonnet|opus|fable|mythos|flash|argon|gpt-oss/)?.[0] ?? m;
}

/** `auto` is for autopilot runs on a project whose dial sits on Auto (see autoRung); autopilot passes `cx` from cardComplexity. */
export function choose(settings: Settings, dial: number, prompt: string, manual: ManualOverride = {}, auto = false, cx = complexity(prompt)): Choice {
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
