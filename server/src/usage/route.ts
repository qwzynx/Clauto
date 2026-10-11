import { EFFORTS, type AutopilotEffort, type Choice, type Effort, type ManualOverride, type Provider, type Rung, type RungRange } from '../../../shared/types.ts';
import { CODEX_EFFORTS } from '../providers.ts';
import { escalationCap, lean, LEAN, rangeOf, relCost, stepUp } from './lean.ts';
import { autoFloor, isAuto, presetOf, rungIndex, tagOverride, type Tag } from './presets.ts';

/** Where a pick came from: a card's tag, the project's pinned model or effort, or the project's dial (on Auto, or set to Low or Max). */
export type Src = 'tag' | 'pin' | 'auto' | 'dial';

export interface RouteIn {
  provider: Provider;
  ladder: Rung[];
  economyNote: string;
  /** The project's dial, its pinned model and effort, and the card's tag. */
  dial: number;
  pin: { model?: string; effort?: Effort };
  tag: Tag | null;
  /** The card's size (see sizeCard) and the few words that explain it. */
  cx: number;
  sizeWhy: string;
  /** Autopilot's effort setting. */
  stop: AutopilotEffort;
  /** What recent cards of this size taught, in rungs (see Calibrator); never moves a tag or a pin. */
  offset?: { k: number; why: string } | null;
  /** The card's last round failed or was sent back: this one starts a rung above what it ran on. */
  floor?: { rung: Rung; why: string } | null;
  /** How far ahead or behind the week is (see pace); never moves a tag or a pin. */
  pace?: { step: -1 | 0 | 1; why: string } | null;
  /** The reviewer in a paired card, on the other provider: it sits a rung below the implementer would, and only the effort of a tag or pin carries over (the model is the implementer's). */
  role?: 'work' | 'review';
  /** The weakest and strongest autopilot may pick on its own (Settings.range); a tag or a pin runs as written. */
  range?: RungRange | null;
}

export interface RouteOut {
  choice: Choice;
  src: Src;
  /** What the dial or the project picked for the card before autopilot's effort leaned it. */
  autoBase: Rung;
  /** The most a retry may escalate to (see stepUp). */
  cap: number;
  /** One line on how the pick was made, for the card note and the status. */
  why: string;
}

const LABEL: Record<AutopilotEffort, string> = { fastest: 'Fastest', fast: 'Fast', auto: 'Auto', thorough: 'Thorough', max: 'Max' };
const MAX_WHY = 200;

/**
 * What a card runs on: its size picks a rung on the project's ladder (or a pin or a tag names one), what
 * recent cards of that size taught moves it up or down, a card that failed its last round starts above
 * what it ran on, and autopilot's effort and the week's pace lean it from there. A tag or a pin stays
 * as written (autopilot's effort still turns its effort, never its model, and a tag that names its
 * effort runs exactly as written); learning, a failed round and pacing never touch them.
 */
export function route(i: RouteIn): RouteOut {
  const review = i.role === 'review';
  const auto = isAuto(i.dial);
  const efforts = i.provider === 'codex' ? CODEX_EFFORTS : EFFORTS;
  const n = i.ladder.length;
  const manual: ManualOverride = i.tag
    ? review ? { effort: i.tag.effort } : tagOverride(i.ladder, i.tag, i.dial, i.cx, auto)
    : review ? { effort: i.pin.effort } : { model: i.pin.model || undefined, effort: i.pin.effort };
  const fixed = !!(manual.model || manual.effort);
  const src: Src = fixed ? (i.tag ? 'tag' : 'pin') : auto ? 'auto' : 'dial';
  const explicit = !!i.tag?.effort;

  const at = rungIndex(n, i.dial, i.cx, auto, autoFloor(i.ladder));
  const learned = !fixed && !review ? i.offset?.k ?? 0 : 0;
  // The dial's band may stretch a rung either way; Auto has no band but the ladder.
  let idx = Math.min(auto ? n - 1 : Math.min(n - 1, at.hi + 1), Math.max(auto ? 0 : Math.max(0, at.lo - 1), at.idx + learned));
  // What the offset really moved, which the ends of the ladder or the band may limit.
  const k = idx - at.idx;
  if (review) idx = Math.max(0, idx - 1);
  const rung = i.ladder[idx];
  let base: Rung = { model: manual.model || rung.model, effort: manual.effort ?? rung.effort };

  const range = rangeOf(i.ladder, fixed ? null : i.range, efforts);
  let floored = false;
  if (i.floor && !fixed && !review) {
    const up = stepUp(i.ladder, i.floor.rung, Infinity, false, efforts, range.allow);
    if (relCost(up) > relCost(base)) {
      base = up;
      floored = true;
    }
  }

  const keepModel = src === 'tag' || src === 'pin';
  const step = fixed ? 0 : i.pace?.step ?? 0;
  const leanedTo = explicit ? base : lean(i.ladder, base, i.stop, keepModel, step, efforts);
  // The range has the last word on what autopilot picks itself.
  const picked = range.clamp(leanedTo);
  const ranged = picked !== leanedTo;
  const leaned = !explicit && i.stop !== 'auto';
  const down = LEAN[i.stop] < 1;
  const preset = leaned ? (down ? 'low' : 'max') : presetOf(i.dial);
  const choice: Choice = {
    provider: i.provider,
    model: picked.model,
    effort: picked.effort,
    appendNote: leaned ? (down ? i.economyNote : '') : preset === 'low' ? i.economyNote : '',
    complexity: i.cx,
    preset,
  };

  const why = [
    `${picked.model}/${picked.effort}`,
    review ? 'review' : '',
    src === 'tag' ? `tag ${i.tag!.model}${i.tag!.effort ? ` ${i.tag!.effort}` : ''}` : src === 'pin' ? `pinned ${[i.pin.model, i.pin.effort].filter(Boolean).join('/')}` : '',
    `size ${i.cx.toFixed(2).replace(/^0/, '')} (${i.sizeWhy})`,
    k ? `${k > 0 ? '+' : ''}${k} rung${Math.abs(k) > 1 ? 's' : ''}: ${i.offset?.why ?? ''}` : '',
    floored ? `↑ above last round (${i.floor!.why})` : '',
    leaned && (leanedTo.model !== base.model || leanedTo.effort !== base.effort)
      ? `${LABEL[i.stop]}: ${leanedTo.model !== base.model ? 'model' : 'effort'} ${relCost(leanedTo) < relCost(base) ? '↓' : '↑'}`
      : '',
    ranged ? `range ${picked === range.min ? '≥' : '≤'} ${picked.model}/${picked.effort}` : '',
    !fixed && i.pace ? i.pace.why : '',
  ].filter(Boolean).join(' · ');

  return {
    choice,
    src,
    autoBase: base,
    cap: explicit ? relCost(picked) : Math.max(relCost(picked), escalationCap(base, i.stop)),
    why: why.length > MAX_WHY ? `${why.slice(0, MAX_WHY - 1)}…` : why,
  };
}
