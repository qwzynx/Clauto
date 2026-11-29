// How well each account's week is being used, for the desktop widget. Not an average: every added account
// gets its own reading, and the widget's verdict is the worst of them.
//
// A week is used well when it heads to land near its cap at the reset. Heading well short of it leaves plan
// unused (yellow), heading well past it runs out before the reset (red). Where the week is heading is the
// server's forecast (usage/forecast.ts: weekCourse and its states); this reads it into what the widget draws.
import { PROVIDER_INFO, PROVIDER_SHORT, type AppState, type Limits, type Provider } from '../../../../shared/types.ts';
import { limitsFor, nextPlanDay, planDay, weekCapToday, weekdayIndex, WEEKDAYS } from '../../../../shared/limits.ts';

const DAY = 86_400_000;
const WEEK = 7 * DAY;

export type Pace = 'under' | 'good' | 'over' | 'capped' | 'unknown';

export const PACE: Record<Pace, { label: string; short: string; glyph: string }> = {
  under: { label: 'Under-using', short: 'under', glyph: '↓' },
  good: { label: 'Using it well', short: 'good', glyph: '✓' },
  over: { label: 'Over-using', short: 'over', glyph: '↑' },
  capped: { label: 'At the cap', short: 'at cap', glyph: '!' },
  unknown: { label: 'No data yet', short: 'no data', glyph: '–' },
};

/** Worst first: the verdict is the first of these any account is in. */
const SEVERITY: Pace[] = ['capped', 'over', 'under', 'good'];

export interface DayView {
  /** The weekday's initial. */
  label: string;
  today: boolean;
  past: boolean;
  /** Heights in % of the day columns' scale: what the day used, and what it is expected to add. */
  usedH: number;
  aheadH: number;
}

export interface PaceView {
  p: Provider;
  name: string;
  abbr: string;
  state: Pace;
  /** % of the week used, expected by now, and heading for at the reset. */
  used: number | null;
  expected: number | null;
  projected: number | null;
  cap: number;
  /** On the bar, in % of the cap: what is used, where the tick is, and the pieces drawn. */
  fill: number;
  tick: number;
  pre: number;
  post: number;
  gap: number;
  resetsAt: number | null;
  /** The 5-hour window (Codex: its usage window): % used, when it resets, and autopilot's budget in it. */
  window: { used: number | null; resetsAt: number | null; budget: number };
  days: DayView[];
  /** The even share of the cap a day has, in % of the day columns' scale. */
  dayShare: number;
  /** One line on where the week is heading, and what autopilot does about it. */
  note: string;
  pacing: string;
}

const clamp = (n: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));
const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Where the week should be by now to end right at the cap: the cap shared out evenly over the week, or with
 * the weekly plan by day on, the days so far plus the part of today that has gone. Null without the reset.
 */
export function expectedNow(limits: Limits, resetsAt: number | null, now: number): number | null {
  if (resetsAt === null) return null;
  const gone = clamp((now - (resetsAt - WEEK)) / WEEK, 0, 1);
  if (!limits.weeklyRamp) return limits.weeklyCapPct * gone;
  const dayStart = nextPlanDay(new Date(now), resetsAt) - DAY;
  const before = planDay(new Date(now), resetsAt) === 0 ? 0 : weekCapToday(limits, new Date(dayStart - 1), resetsAt);
  const through = weekCapToday(limits, new Date(now), resetsAt);
  return before + (through - before) * clamp((now - dayStart) / DAY, 0, 1);
}

const weekday = (t: number) => new Date(t).toLocaleDateString([], { weekday: 'short' });
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const hoursText = (ms: number) => (ms >= 2 * DAY ? `${Math.round(ms / DAY)} days` : `${Math.max(1, Math.round(ms / 3_600_000))}h`);

export function paceOf(s: AppState, p: Provider, now: number): PaceView {
  const u = s.providerUsage[p];
  const limits = limitsFor(s.settings, p);
  const cap = Math.max(1, limits.weeklyCapPct);
  const fc = s.forecast?.[p];
  const used = u.week.usedPct;
  const resetsAt = u.week.resetsAt;
  const expected = used === null ? null : expectedNow(limits, resetsAt, now);
  const projected = fc?.week.projectedPct ?? null;

  let state: Pace = 'unknown';
  if (used !== null) {
    if (used >= cap) state = 'capped';
    else if (fc && fc.week.state !== 'unknown') state = fc.week.state === 'ahead' ? 'over' : fc.week.state === 'under' ? 'under' : 'good';
    else if (expected !== null && expected >= 5) {
      // No forecast to go by: where the week is against where it should be.
      const r = used / expected;
      state = r > 1.25 ? 'over' : r < 0.75 ? 'under' : 'good';
    }
  }

  const fill = used === null ? 0 : clamp((used / cap) * 100);
  const tick = expected === null ? fill : clamp((expected / cap) * 100);
  const known = state !== 'unknown';

  // The day columns: what each day used, and at the week's pace what today and the days left will add.
  const raw = fc?.week.days ?? [];
  const rate = fc?.week.ratePerDay ?? 0;
  const share = cap / 7;
  let days: DayView[] = [];
  let dayShare = 0;
  if (known && resetsAt !== null && raw.length === 7) {
    const start = resetsAt - WEEK;
    const today = Math.min(6, Math.max(0, Math.floor((now - start) / DAY)));
    const todayLeft = clamp((start + (today + 1) * DAY - now) / DAY, 0, 1);
    const cols = raw.map((v, i) => ({ used: v ?? 0, ahead: i < today ? 0 : i === today ? rate * todayLeft : rate }));
    // The tallest column fills the chart, and the even share sits at half of it or lower.
    const top = Math.max(share * 2, ...cols.map((c) => c.used + c.ahead));
    const first = weekdayIndex(new Date(start));
    days = cols.map((c, i) => ({
      label: WEEKDAYS[(first + i) % 7][0],
      today: i === today,
      past: i < today,
      usedH: round((c.used / top) * 100),
      aheadH: round((c.ahead / top) * 100),
    }));
    dayShare = round((share / top) * 100);
  }

  let note = '';
  const r = (n: number) => `${Math.round(n)}%`;
  if (state === 'capped') note = resetsAt ? `Used up until ${weekday(resetsAt)} ${clock(resetsAt)}.` : 'This week is used up.';
  else if (state === 'over') {
    const capAt = fc?.week.capAt ?? null;
    note = capAt && resetsAt ? `Reaches the cap ${weekday(capAt)} ${clock(capAt)}, ${hoursText(resetsAt - capAt)} before the reset.` : projected !== null ? `Heading for ${r(projected)} of the ${r(cap)} cap.` : 'Ahead of an even share of the week.';
  } else if (state === 'under') note = projected !== null ? `About ${r(Math.max(0, cap - projected))} of this week would go unused.` : 'Behind an even share of the week.';
  else if (state === 'good') note = projected !== null ? `Heading for ${r(projected)} by the reset${cap < 100 ? ` (cap ${r(cap)})` : ''}.` : 'In step with an even share of the week.';
  else if (s.providerErrors[p]) note = 'Check this account in Clauto.';
  else note = 'No readings yet.';

  const step = fc?.pace.step ?? 0;
  const pacing = s.settings.pacing && !s.settings.simpleMode && step !== 0 ? (step < 0 ? 'Autopilot is lowering effort a step' : 'Autopilot is raising effort a step') : '';

  return {
    p,
    name: PROVIDER_SHORT[p],
    abbr: PROVIDER_INFO[p].abbr,
    state,
    used,
    expected,
    projected,
    cap,
    fill,
    tick,
    pre: expected === null ? fill : Math.min(fill, tick),
    post: expected === null ? 0 : Math.max(0, fill - tick),
    gap: state === 'under' ? Math.max(0, tick - fill) : 0,
    resetsAt,
    window: { used: u.window.usedPct, resetsAt: u.window.resetsAt, budget: limits.windowBudgetPct },
    days,
    dayShare,
    note,
    pacing,
  };
}

export interface Verdict {
  state: Pace;
  /** For the folded widget: "good", "1 over". */
  short: string;
  /** For the open widget: "Claude over-using", "All used well". */
  text: string;
}

/** The worst state any account is in. Accounts without readings never count against the others. */
export function verdict(views: PaceView[]): Verdict {
  const worst = SEVERITY.find((st) => views.some((v) => v.state === st)) ?? 'unknown';
  const who = views.filter((v) => v.state === worst);
  if (worst === 'unknown') return { state: worst, short: PACE.unknown.short, text: PACE.unknown.label };
  if (views.length === 1) return { state: worst, short: PACE[worst].short, text: PACE[worst].label };
  if (worst === 'good') {
    const all = who.length === views.length;
    return { state: worst, short: PACE.good.short, text: all ? 'All used well' : `${who.length} used well` };
  }
  return {
    state: worst,
    short: `${who.length} ${PACE[worst].short}`,
    text: who.length === 1 ? `${who[0].name} ${PACE[worst].label.toLowerCase()}` : `${who.length} ${PACE[worst].label.toLowerCase()}`,
  };
}
