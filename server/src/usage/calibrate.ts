import { createHash } from 'node:crypto';
import type { Db } from '../db.ts';
import type { Provider, Rung, Settings } from '../../../shared/types.ts';
import { providerSettings } from '../providers.ts';

/**
 * How a finished task turned out, for learning whether cards of its size were given enough:
 * F blocked after failing twice, R sent back by the user (reworked or discarded), f passed only after a retry,
 * c clean and cheaper than estimated, . clean, - says nothing about the pick (a question, a stop, a permission).
 */
export type Mark = 'F' | 'R' | 'f' | 'c' | '.' | '-';
type Counted = Exclude<Mark, '-'>;

/** How far each mark moves a size's offset, in rungs: positive means cards of that size needed more. */
const STEP: Record<Counted, number> = { F: 0.5, R: 0.75, f: 0.25, c: -0.2, '.': -0.08 };
const OFFSET_LIMIT = 2.5;
/** What was learned fades: offsets and sample counts halve this often. */
const HALF_LIFE_MS = 21 * 86_400_000;
/** Fewer samples than this teach nothing yet. */
const MIN_SAMPLES = 3;
const RECENT = 8;
/** The most the offset moves a pick, and, on a dial that isn't Auto, the band it may stretch to. */
const APPLIED_LIMIT = 2;
const TERMINAL = ['testing', 'done', 'blocked', 'merged', 'discarded', 'abandoned'];

type BandName = 'low' | 'mid' | 'high';
const bandOf = (cx: number): BandName => (cx < 0.3 ? 'low' : cx < 0.6 ? 'mid' : 'high');

interface Band {
  off: number;
  n: number;
  at: number;
  recent: { id: number; m: Counted }[];
}

/** Per project, kept in meta `sizing:<project>`; a changed ladder means the rungs mean something else, so it starts over. */
interface State {
  lh: string;
  bands: Partial<Record<BandName, Band>>;
}

interface Row {
  id: number;
  project_id: number;
  card_id: string;
  provider: Provider;
  state: string;
  size: number | null;
  pick_src: string | null;
  stop: string | null;
  estimate: string | null;
  outcome: string | null;
  run_errors: number;
  test_fails: number;
  completion_retries: number;
  review_retries: number;
}

const ladderHash = (ladder: Rung[]) => createHash('sha1').update(ladder.map((r) => `${r.model}/${r.effort}`).join(',')).digest('hex').slice(0, 10);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Learns, per project and size of card, whether what autopilot picked was too little or more than needed,
 * from how each finished task turned out, and moves later picks of that size by whole rungs. Only picks
 * the dial or Auto made count (a tag or a pin was the user's call), and one failure at a setting that
 * spends less, or one success at a setting that spends more, counts for half.
 */
export class Calibrator {
  private db: Db;
  private settings: () => Settings;
  private now: () => number;

  constructor(db: Db, settings: () => Settings, now: () => number = Date.now) {
    this.db = db;
    this.settings = settings;
    this.now = now;
  }

  private key = (projectId: number) => `sizing:${projectId}`;

  private load(projectId: number): State | null {
    return this.db.getMeta<State | null>(this.key(projectId), null);
  }

  /** A band as it stands now: its offset and sample count have faded since it last changed. */
  private faded(b: Band): Band {
    const f = 0.5 ** (Math.max(0, this.now() - b.at) / HALF_LIFE_MS);
    return { ...b, off: b.off * f, n: b.n * f, at: this.now() };
  }

  /** How many rungs to move a card of this size on `ladder`, and why (the recent cards of its size, in a few words). */
  offset(projectId: number, cx: number, ladder: Rung[]): { k: number; why: string } {
    const none = { k: 0, why: '' };
    if (!this.settings().calibrate) return none;
    const st = this.load(projectId);
    const name = bandOf(cx);
    const raw = st?.lh === ladderHash(ladder) ? st.bands[name] : undefined;
    if (!raw) return none;
    const b = this.faded(raw);
    if (b.n < MIN_SAMPLES) return none;
    // Rounded first, so five clean cards at -0.2 are -1 and not -0.9999999.
    const k = Math.trunc(Math.round(clamp(b.off, -APPLIED_LIMIT, APPLIED_LIMIT) * 1e6) / 1e6);
    if (!k) return none;
    const total = b.recent.length;
    const needed = b.recent.filter((r) => r.m === 'F' || r.m === 'R' || r.m === 'f').length;
    return { k, why: k > 0 ? `${needed} of last ${total} ${name} cards needed a fix` : `${total - needed} of last ${total} ${name} cards ran clean` };
  }

  /** The weight of one mark: a failure under a setting that spends less, or a success under one that spends more, says half as much about the pick. */
  private weight(m: Counted, stop: string | null): number {
    const failure = m === 'F' || m === 'R' || m === 'f';
    return (failure && (stop === 'fast' || stop === 'fastest')) || (!failure && (stop === 'thorough' || stop === 'max')) ? 0.5 : 1;
  }

  private markFor(t: Row): Mark {
    if (t.size === null || (t.pick_src !== 'auto' && t.pick_src !== 'dial')) return '-';
    if (t.state === 'blocked') return t.run_errors >= 2 || t.test_fails >= 2 ? 'F' : '-';
    if (t.state === 'abandoned') return '-';
    if (t.run_errors + t.test_fails + t.completion_retries + t.review_retries > 0) return 'f';
    let mid = 0;
    try {
      mid = t.estimate ? JSON.parse(t.estimate).units?.mid ?? 0 : 0;
    } catch {
      // an unreadable estimate only means it can't be compared
    }
    const spent = (this.db.sql.prepare('SELECT SUM(cost_units) AS c FROM runs WHERE task_id = ?').get(t.id) as { c: number | null }).c ?? 0;
    return mid > 0 && spent > 0 && spent <= 0.7 * mid ? 'c' : '.';
  }

  /** A task has ended: mark how it turned out, once. Safe to call again. */
  settle(taskId: number) {
    const t = this.db.sql.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as unknown as Row | undefined;
    if (!t || t.outcome !== null || !TERMINAL.includes(t.state)) return;
    const mark = this.markFor(t);
    this.db.sql.prepare('UPDATE tasks SET outcome = ? WHERE id = ?').run(mark, t.id);
    if (mark !== '-') this.apply(t, mark);
  }

  /** Add (or, with `from`, swap in) a mark in the task's size band. A ladder that changed since means the rungs aren't comparable, so nothing is learned. */
  private apply(t: Row, mark: Counted, from?: Counted) {
    const lh = ladderHash(providerSettings(this.settings(), t.provider).ladder);
    let st = this.load(t.project_id);
    if (!st || st.lh !== lh) {
      // A card that was settled under the old ladder can't be swapped on the new one.
      if (from) return;
      st = { lh, bands: {} };
    }
    const name = bandOf(t.size ?? 0);
    const old = st.bands[name];
    const b = old ? this.faded(old) : { off: 0, n: 0, at: this.now(), recent: [] };
    if (from) {
      b.off -= STEP[from] * this.weight(from, t.stop);
      b.recent = b.recent.map((r) => (r.id === t.id ? { id: t.id, m: mark } : r));
    } else {
      b.n += 1;
      b.recent = [...b.recent, { id: t.id, m: mark }].slice(-RECENT);
    }
    b.off = clamp(b.off + STEP[mark] * this.weight(mark, t.stop), -OFFSET_LIMIT, OFFSET_LIMIT);
    st.bands[name] = b;
    this.db.setMeta(this.key(t.project_id), st);
  }

  /** The user sent a finished card back (out of Testing or Done to This week or the Backlog, or discarded it in Review & push): its last task was not good enough. */
  rework(projectId: number, cardId: string) {
    const find = () =>
      this.db.sql.prepare('SELECT * FROM tasks WHERE project_id = ? AND card_id = ? ORDER BY round DESC LIMIT 1').get(projectId, cardId) as unknown as Row | undefined;
    let t = find();
    if (!t) return;
    if (t.outcome === null) {
      this.settle(t.id);
      t = find();
    }
    if (!t || (t.outcome !== 'c' && t.outcome !== '.' && t.outcome !== 'f')) return;
    const was = t.outcome as Counted;
    this.db.sql.prepare("UPDATE tasks SET outcome = 'R' WHERE id = ?").run(t.id);
    this.apply(t, 'R', was);
  }

  /** At boot: tasks that ended while Clauto wasn't looking (a crash between the end and the mark) get theirs. */
  catchUp() {
    const rows = this.db.sql
      .prepare(`SELECT id FROM tasks WHERE outcome IS NULL AND state IN (${TERMINAL.map(() => '?').join(',')}) ORDER BY id`)
      .all(...TERMINAL) as { id: number }[];
    for (const r of rows) this.settle(r.id);
  }
}
