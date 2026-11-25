// The 5-hour window schedule (Settings → 5-hour windows): the goals you set for a provider's clock, and the chain of
// windows that meets them.
//
// A window starts with the first message after the last one ended and always lasts 5 hours, so Clauto can hold a
// start back (by not sending its message yet) but never end a window early. Every goal is "at T, have L minutes of a
// window left": L = 300 is a new window at T, less is a window that started before T. Between two goals the windows
// that fit are lined up to end on the later one, so the time left over comes first: a window you start in it only
// runs early, and every goal still holds. Only a stretch too short for a whole window before a goal is risky (a
// window started there would run past the goal), and that is what autopilot waits through and the composer warns of.
//
// Everything here is pure and works in local time, so the server (which starts the windows) and the web UI (which
// draws them) always agree.
import type { Provider, Settings, UsageState, WindowGoal, WindowSchedule } from './types.ts';
import { weekdayIndex } from './limits.ts';

const MIN = 60_000;
const DAY_MS = 86_400_000;
export const WINDOW_MIN = 300;
export const WINDOW_MS = WINDOW_MIN * MIN;
/** A goal's window that starts this late (Clauto was off, or the window before it reset a few minutes after the goal) still counts as the goal's. */
export const LATE_MS = 15 * MIN;
/**
 * How early Clauto may send a scheduled message. A window that starts early ends early, so it never runs into the
 * next goal, while one a minute late can; usage is read once a minute.
 */
export const EARLY_MS = 90_000;
/** 4:57 or more left with nothing used: a window that hasn't started counting down (see WindowKicker). */
const FULL_SLACK_MS = 3 * MIN;
/** How far ahead the chain is planned: a week and a day, so every weekday's goals are in it. */
export const HORIZON_MS = 8 * DAY_MS;
export const MAX_GOALS = 12;
export const MAX_DAYS = 60;
export const STEP_MIN = 15;

/** One goal on one date: when its window starts, and the moment the goal is about. */
export interface Anchor {
  start: number;
  at: number;
  goal: WindowGoal;
}

export interface PlannedWindow {
  start: number;
  end: number;
  /** 'current': running now. 'goal': a goal's own window. 'lineup': one that fits between goals, lined up to end on the next. */
  kind: 'current' | 'goal' | 'lineup';
  anchor: Anchor | null;
  /** A goal's window that starts a little after its time (see LATE_MS). */
  late?: boolean;
}

/** Time no window is planned for. */
export interface Gap {
  from: number;
  to: number;
  /** A window started in it would run past `protects`. */
  risky: boolean;
  protects: Anchor | null;
}

/** A goal that can't be met: a window runs past its start, the one running now ('current') or another goal's ('goal'). */
export interface Missed {
  anchor: Anchor;
  by: 'current' | 'goal';
  /** When the window in its way ends. */
  until: number;
}

export interface Chain {
  windows: PlannedWindow[];
  gaps: Gap[];
  missed: Missed[];
}

// ── time of day ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** "08:30" → 510. */
export function toMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (((h || 0) % 24) * 60 + ((m || 0) % 60) + 1440) % 1440;
}

/** 510 → "08:30", any number of minutes taken around the clock. */
export function hhmm(min: number): string {
  const v = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
}

/** Local midnight of the day `ts` is in. */
export function dayStart(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Local midnight `n` days on: calendar days, so a day that changes the clocks is 23 or 25 hours long. */
export function addDays(day0: number, n: number): number {
  const d = new Date(day0);
  d.setDate(d.getDate() + n);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Local date, YYYY-MM-DD. */
export function dateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "2 h 30 min", "3 h", "45 min". */
export function leftText(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "New window at 18:00", "3 h left at 08:00". */
export function goalText(g: Pick<WindowGoal, 'at' | 'leftMin'>): string {
  return g.leftMin >= WINDOW_MIN ? `New window at ${g.at}` : `${leftText(g.leftMin)} left at ${g.at}`;
}

const DAY_ABBR = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "Every day", "Mon–Fri", "Sat, Sun", "Mon, Wed–Fri". */
export function daysText(days: readonly number[]): string {
  const set = [...new Set(days)].filter((d) => d >= 0 && d < 7).sort((a, b) => a - b);
  if (set.length === 7) return 'Every day';
  if (!set.length) return 'No days';
  const runs: string[] = [];
  for (let i = 0; i < set.length; ) {
    let j = i;
    while (j + 1 < set.length && set[j + 1] === set[j] + 1) j++;
    runs.push(j - i >= 2 ? `${DAY_ABBR[set[i]]}–${DAY_ABBR[set[j]]}` : set.slice(i, j + 1).map((d) => DAY_ABBR[d]).join(', '));
    i = j + 1;
  }
  return runs.join(', ');
}

// ── which schedule, and where the clock stands ──────────────────────────────────────────────────────────────────────

/** The schedule a provider keeps to: Claude's (the top-level one) for every account unless each has its own. */
export function scheduleFor(
  s: Pick<Settings, 'windowStart' | 'perProviderWindowStart' | 'codexWindowStart' | 'antigravityWindowStart'>,
  p: Provider,
): WindowSchedule {
  if (!s.perProviderWindowStart || p === 'claude') return s.windowStart;
  return p === 'codex' ? s.codexWindowStart : s.antigravityWindowStart;
}

/**
 * A reading that shows no window counting down: no reset at all, a reset that has passed, or nothing used with a
 * whole window to go (some providers show an unused window as 4:59 from now). For a few minutes a window that has
 * really just started looks the same; the server also asks whether anything ran just now (see WindowKicker).
 */
export function windowIdle(st: Pick<UsageState, 'window'>, now: number): boolean {
  const w = st.window;
  return w.resetsAt === null || w.resetsAt <= now || (w.usedPct === 0 && w.resetsAt - now >= WINDOW_MS - FULL_SLACK_MS);
}

/** When the window running now ends, or null with none running. */
export const windowEndsAt = (st: Pick<UsageState, 'window'>, now: number): number | null => (windowIdle(st, now) ? null : st.window.resetsAt);

// ── the chain ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The goals of one date: its own when it has some (or none, skipped), else its weekday's. */
export function goalsOn(s: Pick<WindowSchedule, 'goals' | 'days'>, day0: number): WindowGoal[] {
  const own = s.days.find((d) => d.date === dateKey(day0));
  if (own) return own.goals ?? [];
  const wd = weekdayIndex(new Date(day0));
  return s.goals.filter((g) => g.days.includes(wd));
}

/** The moment a goal is about on the date starting at `day0`. */
export function goalAt(g: Pick<WindowGoal, 'at'>, day0: number): number {
  const d = new Date(day0);
  d.setHours(0, toMin(g.at), 0, 0);
  return d.getTime();
}

/** When a goal's window must start on that date: `leftMin` short of a whole window before its time, possibly the day before. */
export const goalStart = (g: Pick<WindowGoal, 'at' | 'leftMin'>, day0: number): number => goalAt(g, day0) - (WINDOW_MIN - g.leftMin) * MIN;

/** Every goal's window start from `from` to `to`, in order. Two goals about one window ("3 h left at 8:00", "1 h left at 10:00") are one. */
export function anchors(s: Pick<WindowSchedule, 'goals' | 'days'>, from: number, to: number): Anchor[] {
  const out: Anchor[] = [];
  // A goal's window can start the day before its date, so the day after `to` is looked at too.
  for (let day = addDays(dayStart(from), -1); day <= to + DAY_MS; day = addDays(day, 1)) {
    for (const goal of goalsOn(s, day)) {
      const at = goalAt(goal, day);
      const start = at - (WINDOW_MIN - goal.leftMin) * MIN;
      if (start >= from && start <= to) out.push({ start, at, goal });
    }
  }
  out.sort((a, b) => a.start - b.start || b.goal.leftMin - a.goal.leftMin);
  return out.filter((a, i) => i === 0 || a.start - out[i - 1].start >= MIN);
}

/**
 * The windows from now on that meet the schedule's goals, the time between them, and the goals that can't be met.
 * `endsAt` is when the window running now ends (null with none running): planning always starts from where the
 * clock really stands, so a window your own prompt started, or one a provider rounded, never puts the plan out of step.
 */
export function planChain(s: Pick<WindowSchedule, 'goals' | 'days'>, now: number, endsAt: number | null, horizon = HORIZON_MS): Chain {
  const windows: PlannedWindow[] = [];
  const gaps: Gap[] = [];
  const missed: Missed[] = [];
  const running = endsAt !== null && endsAt > now;
  let cursor = running ? endsAt : now;
  let by: Missed['by'] = 'current';
  // Whether the clock is off the planned times: it stands where a running window, now, or a late start left it, not at
  // the end of a goal's window that started on time. Then a goal may start up to LATE_MS late if that keeps a whole
  // window before it, so a few minutes' delay is carried along the windows to the next spare time instead of losing one.
  let offGrid = true;
  const current: PlannedWindow | null = running ? { start: endsAt - WINDOW_MS, end: endsAt, kind: 'current', anchor: null } : null;
  if (current) windows.push(current);
  const list = anchors(s, now - WINDOW_MS, now + horizon);
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.start < cursor) {
      // The running window is this goal's: it started at (about) the goal's time.
      if (current && !current.anchor && Math.abs(current.start - a.start) <= LATE_MS) {
        current.anchor = a;
        continue;
      }
      // A little late: start it as soon as the clock is free, as long as the next goal can still start (on time, or a
      // little late itself) after it.
      const next = list[i + 1];
      if (cursor - a.start <= LATE_MS && (!next || next.start + LATE_MS >= cursor + WINDOW_MS)) {
        windows.push({ start: cursor, end: cursor + WINDOW_MS, kind: 'goal', anchor: a, late: true });
        cursor += WINDOW_MS;
        by = 'goal';
        offGrid = true;
        continue;
      }
      // A goal still ahead that a window runs past; one already behind is history.
      if (a.start >= now) missed.push({ anchor: a, by: running && by === 'current' ? 'current' : 'goal', until: cursor });
      continue;
    }
    const n = Math.floor((a.start - cursor) / WINDOW_MS);
    // Off the planned times, one more window fits if the goal may start a few minutes late: windows end to end from
    // now on, and the goal right after them.
    const more = offGrid ? Math.floor((a.start + LATE_MS - cursor) / WINDOW_MS) : n;
    if (more > n) {
      for (let k = 0; k < more; k++) windows.push({ start: cursor + k * WINDOW_MS, end: cursor + (k + 1) * WINDOW_MS, kind: 'lineup', anchor: null });
      cursor += more * WINDOW_MS;
      windows.push({ start: cursor, end: cursor + WINDOW_MS, kind: 'goal', anchor: a, late: true });
      cursor += WINDOW_MS;
      by = 'goal';
      continue;
    }
    const slackEnd = a.start - n * WINDOW_MS;
    if (slackEnd - cursor >= MIN) gaps.push({ from: cursor, to: slackEnd, risky: n === 0, protects: n === 0 ? a : null });
    for (let k = n; k >= 1; k--) windows.push({ start: a.start - k * WINDOW_MS, end: a.start - (k - 1) * WINDOW_MS, kind: 'lineup', anchor: null });
    windows.push({ start: a.start, end: a.start + WINDOW_MS, kind: 'goal', anchor: a });
    cursor = a.start + WINDOW_MS;
    by = 'goal';
    offGrid = false;
  }
  const end = now + horizon;
  if (end - cursor >= MIN) gaps.push({ from: cursor, to: end, risky: false, protects: null });
  return { windows, gaps, missed };
}

/** The next window the schedule starts: what Clauto sends its message for, at `start` (or now, when that has passed). */
export function nextStart(s: WindowSchedule, now: number, endsAt: number | null): PlannedWindow | null {
  if (s.mode !== 'schedule') return null;
  return planChain(s, now, endsAt).windows.find((w) => w.kind !== 'current') ?? null;
}

/**
 * The goal a window started now would run past: with no window running, in a stretch too short for a whole window
 * before a goal. Null when starting one now is fine (a window is running, or the stretch ahead holds a whole window).
 */
export function pushesGoal(s: WindowSchedule, now: number, endsAt: number | null): { anchor: Anchor; until: number } | null {
  if (s.mode !== 'schedule' || (endsAt !== null && endsAt > now)) return null;
  const g = planChain(s, now, null).gaps.find((x) => x.from <= now && now < x.to);
  return g?.risky && g.protects ? { anchor: g.protects, until: now + WINDOW_MS } : null;
}

// ── problems and fixes ──────────────────────────────────────────────────────────────────────────────────────────────

/** Something about the schedule itself that keeps a goal from holding, as it would play out with nothing else running. */
export interface Problem {
  /** 'risky': the time before the goal can't hold a whole window. 'blocked': the goal before it runs past it. */
  kind: 'risky' | 'blocked';
  /** The goal at stake, and the goal whose window comes before it. */
  anchor: Anchor;
  before: Anchor | null;
  /** The stretch at stake: the risky time, or the overlap. */
  from: number;
  to: number;
}

/** The problems of the days from `from` to `to`, planned as if the clock were free a couple of days before. */
export function problems(s: Pick<WindowSchedule, 'goals' | 'days'>, from: number, to: number): Problem[] {
  const start = addDays(dayStart(from), -2);
  const c = planChain(s, start, null, to - start);
  const goalEnding = (t: number) => c.windows.find((w) => w.kind === 'goal' && w.end === t)?.anchor ?? null;
  const out: Problem[] = [];
  for (const g of c.gaps) {
    if (!g.risky || !g.protects || g.protects.start < from || g.protects.start >= to) continue;
    const before = goalEnding(g.from);
    if (before) out.push({ kind: 'risky', anchor: g.protects, before, from: g.from, to: g.to });
  }
  for (const m of c.missed) {
    if (m.anchor.start < from || m.anchor.start >= to) continue;
    out.push({ kind: 'blocked', anchor: m.anchor, before: goalEnding(m.until), from: m.anchor.start, to: m.until });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** A goal moved by `min` minutes: a new window's time moves; a time-left goal keeps its time and changes what is left, if it can. */
export function shiftGoal(g: WindowGoal, min: number): WindowGoal {
  if (g.leftMin < WINDOW_MIN) {
    const left = g.leftMin + min;
    if (left >= STEP_MIN && left < WINDOW_MIN) return { ...g, leftMin: left };
  }
  const at = toMin(g.at) + min;
  const dayShift = Math.floor(at / 1440);
  return { ...g, at: hhmm(at), days: dayShift ? g.days.map((d) => (((d + dayShift) % 7) + 7) % 7) : g.days };
}

export interface Fix {
  /** The goal changed, as it would be. */
  goal: WindowGoal;
  was: WindowGoal;
  /** Minutes its window moves, earlier (negative) or later. */
  shiftMin: number;
  /** Problems left in the week with it. */
  left: number;
}

const withGoal = (s: WindowSchedule, g: WindowGoal): WindowSchedule => ({ ...s, goals: s.goals.map((x) => (x.id === g.id ? g : x)) });

/**
 * Ways to clear a problem: moving one of its two goals until the time between them is a whole number of windows
 * (the stretch then holds windows end to end), or until they no longer overlap. Each is planned again over the week
 * starting at `weekFrom`; only those that leave fewer problems are kept, smallest move first, at most three.
 */
export function suggestFixes(s: WindowSchedule, p: Problem, weekFrom: number): Fix[] {
  if (!p.before) return [];
  const weekTo = addDays(weekFrom, 7);
  const count = (x: WindowSchedule) => problems(x, weekFrom, weekTo).length;
  const now = count(s);
  const d = Math.round((p.anchor.start - p.before.start) / MIN);
  const later = p.anchor.goal;
  const earlier = p.before.goal;
  const moves: [WindowGoal, number][] =
    p.kind === 'risky'
      ? [
          [later, 2 * WINDOW_MIN - d],
          [earlier, -(2 * WINDOW_MIN - d)],
          [later, -(d - WINDOW_MIN)],
          [earlier, d - WINDOW_MIN],
        ]
      : [
          [later, WINDOW_MIN - d],
          [earlier, -(WINDOW_MIN - d)],
        ];
  const seen = new Set<string>();
  const out: Fix[] = [];
  for (const [g, min] of moves) {
    if (!min || g.id === undefined) continue;
    const goal = shiftGoal(g, min);
    const key = `${goal.id} ${goal.at} ${goal.leftMin}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const left = count(withGoal(s, goal));
    if (left < now) out.push({ goal, was: g, shiftMin: min, left });
  }
  out.sort((a, b) => a.left - b.left || Math.abs(a.shiftMin) - Math.abs(b.shiftMin));
  // Only moves about as small as the smallest: a 4-hour move next to a 1-hour one is no real choice.
  const first = out[0] ? Math.abs(out[0].shiftMin) : 0;
  return out.filter((f, i) => i === 0 || Math.abs(f.shiftMin) <= Math.max(2 * first, 60)).slice(0, 3);
}

// ── plan my day ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface HoursBlock {
  from: string;
  to: string;
}

export interface DayPlan {
  /** The windows chosen, as minutes after midnight (a start can be late in the day and run past midnight). */
  windows: { start: number; overlap: number }[];
  /** The goals that make them, for the days chosen. */
  goals: Pick<WindowGoal, 'at' | 'leftMin'>[];
  /** Windows that touch your hours, with the plan and without one (each starting at your first message after the last). */
  count: number;
  baseline: number;
}

const SLOTS = 1440 / STEP_MIN;
const WIN_SLOTS = WINDOW_MIN / STEP_MIN;

/** Which 15-minute slots of the day the blocks cover; a block can run past midnight (22:00–02:00), one from a time to itself is the whole day. */
function activeSlots(blocks: readonly HoursBlock[]): boolean[] {
  const on = new Array<boolean>(SLOTS).fill(false);
  for (const b of blocks) {
    const f = Math.round(toMin(b.from) / STEP_MIN) % SLOTS;
    const t = Math.round(toMin(b.to) / STEP_MIN) % SLOTS;
    if (f === t) on.fill(true);
    else for (let i = f; i !== t; i = (i + 1) % SLOTS) on[i] = true;
  }
  return on;
}

/** Windows that touch your hours with no plan: each one starts at the first moment you're there after the last one ended. */
function baselineCount(on: readonly boolean[], minSlots: number): number {
  if (!on.some(Boolean)) return 0;
  if (on.every(Boolean)) return Math.floor(SLOTS / WIN_SLOTS);
  // The day starts where the longest time away ends.
  let best = 0;
  let bestEnd = 0;
  for (let i = 0; i < SLOTS; i++) {
    if (on[i]) continue;
    let j = i;
    while (!on[j % SLOTS] && j - i < SLOTS) j++;
    if (j - i > best) {
      best = j - i;
      bestEnd = j % SLOTS;
    }
  }
  let count = 0;
  for (let t = bestEnd; t < bestEnd + SLOTS; ) {
    let o = 0;
    for (let k = 0; k < WIN_SLOTS && t + k < bestEnd + SLOTS; k++) if (on[(t + k) % SLOTS]) o++;
    if (o >= minSlots) count++;
    t += WIN_SLOTS;
    while (t < bestEnd + SLOTS && !on[t % SLOTS]) t++;
  }
  return count;
}

/**
 * The windows that get you the most out of your hours: as many separate windows touching them as fit (each with at
 * least `minOverlapMin` of your time in it), then the fairest split (the smallest share as big as it can be), then
 * the most of your time covered, then the fewest goals. A window's quota doesn't depend on how long you spend in it,
 * so a window that started before you arrive and resets during your day is one more. `locked`: minutes after midnight
 * where a window must start (goals you keep).
 */
export function planMyDay(blocks: readonly HoursBlock[], minOverlapMin: number, locked: readonly number[] = []): DayPlan {
  const on = activeSlots(blocks);
  const minSlots = Math.max(1, Math.ceil(minOverlapMin / STEP_MIN));
  const ov = Array.from({ length: SLOTS }, (_, s) => {
    let c = 0;
    for (let k = 0; k < WIN_SLOTS; k++) if (on[(s + k) % SLOTS]) c++;
    return c;
  });
  const lockedSlots = [...new Set(locked.map((m) => Math.round(m / STEP_MIN) % SLOTS))];
  const useful = (s: number) => ov[s] >= minSlots || lockedSlots.includes(s);
  const baseline = baselineCount(on, minSlots);

  const best: { starts: number[]; key: number[] } = { starts: [], key: [] };
  const better = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] === undefined || a[i] > b[i];
    return false;
  };
  const stack: number[] = [];
  const consider = () => {
    for (const l of lockedSlots) if (!stack.includes(l)) return;
    const k = stack.length;
    let min = Infinity;
    let total = 0;
    let runs = 0;
    for (let i = 0; i < k; i++) {
      const o = ov[stack[i]];
      if (o < min) min = o;
      total += o;
      if ((i + 1 < k ? stack[i + 1] : stack[0] + SLOTS) - stack[i] !== WIN_SLOTS) runs++;
    }
    const key = [k, min, total, -runs];
    if (better(key, best.key)) {
      best.starts = [...stack];
      best.key = key;
    }
  };
  // Starts in order, the first being the earliest of the day; the last must end before the first comes round again.
  const extend = (last: number) => {
    consider();
    for (let s = last + WIN_SLOTS; s < SLOTS && s + WIN_SLOTS <= stack[0] + SLOTS; s++) {
      if (!useful(s)) continue;
      stack.push(s);
      extend(s);
      stack.pop();
    }
  };
  for (let s1 = 0; s1 < SLOTS; s1++) {
    if (!useful(s1)) continue;
    stack.push(s1);
    extend(s1);
    stack.pop();
  }
  const chosen = best.starts;
  // The goals: the last window of each run of windows end to end, since the ones before it are lined up to it. Said
  // as time left when you arrive if the window starts before one of your blocks does, else as a new window.
  const goals = chosen.filter((s, i) => (i + 1 < chosen.length ? chosen[i + 1] : chosen[0] + SLOTS) - s !== WIN_SLOTS).map((s) => goalFor(s, blocks));
  return {
    windows: chosen.map((s) => ({ start: s * STEP_MIN, overlap: ov[s] * STEP_MIN })),
    goals,
    count: chosen.length,
    baseline,
  };
}

/** A window starting `slot` as a goal: time left at the start of a block it runs into, or a new window. */
function goalFor(slot: number, blocks: readonly HoursBlock[]): Pick<WindowGoal, 'at' | 'leftMin'> {
  const start = slot * STEP_MIN;
  for (const b of blocks) {
    const from = toMin(b.from);
    const into = (from - start + 1440) % 1440;
    if (into > 0 && into < WINDOW_MIN) return { at: hhmm(from), leftMin: WINDOW_MIN - into };
  }
  return { at: hhmm(start), leftMin: WINDOW_MIN };
}
