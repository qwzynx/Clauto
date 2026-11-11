import { readFileSync, writeFileSync, renameSync, statSync, existsSync, unlinkSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { sleepSync } from '../platform.ts';
import type { PathGuard } from '../paths.ts';
import {
  parseBoard,
  serializeBoard,
  findLane,
  cards,
  cardId,
  setCardId,
  findCard,
  appendNote,
  appendBody,
  editCardText,
  titleProblem,
  detectIndent,
  insertCardBottom,
  insertCardTop,
  isCompleteLane,
  moveCard,
  movePlain,
  ownLane,
  queueLane,
  setChecked,
  removeCard,
  addMissingLanes,
  collectDone,
  newBoardText,
  newListText,
  newCard,
  cardView,
  cardLane,
  cardSection,
  laneCards,
  laneKey,
  missingLanes,
  QUEUE,
  type Board,
  type CardItem,
  type Lane,
} from './parser.ts';
import { LANES, type BoardView, type CardView } from '../../../shared/types.ts';

/** The longest a card title may be. */
export const MAX_CARD_TITLE = 500;

export function hash(text: string) {
  return createHash('sha1').update(text).digest('hex');
}

export function newCardId() {
  return randomBytes(4).toString('hex').slice(0, 6);
}

/** Errors a file shows while something else (antivirus, a sync client, Obsidian) briefly holds it. */
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_BACKOFF_MS = [50, 150, 400];

/** Rename over a file that may be held for a moment (mostly Windows): retry a few times, then give up with the error. */
export function renameRetry(from: string, to: string, rename: (a: string, b: string) => void = renameSync) {
  for (let i = 0; ; i++) {
    try {
      return rename(from, to);
    } catch (e) {
      if (i >= RENAME_BACKOFF_MS.length || !LOCKED.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      sleepSync(RENAME_BACKOFF_MS[i]);
    }
  }
}

/** Does another card on the board carry `id`, other than ones queued behind `card` in `queue`? */
function sharesId(b: Board, queue: CardItem[], card: CardItem, id: string): boolean {
  const at = queue.indexOf(card);
  return b.lanes.some((l) => cards(l).some((c) => c !== card && cardId(c) === id && !(queue.indexOf(c) > at)));
}

/** A card as the UI and tasks see it: on a plain list, with the section it belongs to. */
function viewOf(b: Board, lane: Lane, card: CardItem): CardView {
  const section = cardSection(b, lane, card);
  return section ? { ...cardView(card), section } : cardView(card);
}

function viewIn(b: Board, card: CardItem): CardView {
  const lane = b.lanes.find((l) => l.items.includes(card));
  return lane ? viewOf(b, lane, card) : cardView(card);
}

/** A card the person picked on the board: its lane and place there as view() showed them, and its title to check that it is still there. */
export interface CardRef {
  lane: string;
  index: number;
  title: string;
}

/** The board changed since it was shown, so a card picked on it is no longer where it was. */
export class BoardChangedError extends Error {
  constructor() {
    super('The board changed since it was shown (autopilot or another editor). It has been reloaded: try again.');
  }
}

type Placed = { lane: Lane; card: CardItem };

/**
 * The lanes as the board shows them, each with its cards and the section each is in. On a board, its lanes.
 * A plain list as the standard lanes: This week always, the others when the file has them or a card is in them.
 */
function shownLanes(b: Board): { name: string; cards: Placed[] }[] {
  if (!b.plain) return b.lanes.map((l) => ({ name: l.name, cards: cards(l).map((card) => ({ lane: l, card })) }));
  const by = new Map<string, Placed[]>(LANES.map((n) => [laneKey(n), []]));
  for (const lane of b.lanes) for (const card of cards(lane)) by.get(laneKey(cardLane(b, lane, card)))?.push({ lane, card });
  return LANES.filter((n) => n === 'This week' || findLane(b, n) || by.get(laneKey(n))!.length).map((n) => ({ name: n, cards: by.get(laneKey(n))! }));
}

/** Lane `name` as shown. A plain list's own lanes it hasn't got yet (Doing, Blocked…) are added when a card goes there. */
function laneFor(b: Board, lanes: { name: string; cards: Placed[] }[], name: string): { name: string; cards: Placed[] } {
  const shown = lanes.find((l) => laneKey(l.name) === laneKey(name));
  if (shown) return shown;
  const standard = b.plain && LANES.find((n) => laneKey(n) === laneKey(name));
  if (standard) return { name: standard, cards: [] };
  throw new Error(`lane "${name}" not found on board`);
}

function locate(b: Board, ref: CardRef): Placed {
  const hit = shownLanes(b).find((l) => laneKey(l.name) === laneKey(ref.lane))?.cards[ref.index];
  if (!hit || cardView(hit.card).title !== ref.title) throw new BoardChangedError();
  return hit;
}

/** Move the card `ref` points at inside `b` (see BoardStore.moveCardTo). */
function moveWithin(b: Board, ref: CardRef, toLane: string, index?: number): { from: string; to: string } {
  const hit = locate(b, ref);
  const lanes = shownLanes(b);
  const from = lanes.find((l) => laneKey(l.name) === laneKey(ref.lane))!;
  const target = laneFor(b, lanes, toLane);
  const others = target.cards.filter((c) => c.card !== hit.card);
  if (from !== target) {
    if (b.plain) {
      // An id, so the section it leaves is remembered and a move back returns it there.
      if (!cardId(hit.card)) setCardId(hit.card, newCardId());
      movePlain(b, hit.lane, hit.card, target.name);
    } else {
      const lane = findLane(b, target.name)!;
      removeCard(hit.lane, hit.card);
      setChecked(hit.card, isCompleteLane(lane));
      insertCardTop(lane, hit.card);
    }
  }
  if (index === undefined) return { from: from.name, to: target.name };
  // Then into its place among the lane's cards (on a plain list, that may be another section of it).
  const at = Math.max(0, Math.min(Math.floor(index), others.length));
  const anchor = others[at] ?? others.at(-1);
  if (anchor) {
    const now = b.lanes.find((l) => l.items.includes(hit.card))!;
    removeCard(now, hit.card);
    anchor.lane.items.splice(anchor.lane.items.indexOf(anchor.card) + (others[at] ? 0 : 1), 0, hit.card);
  }
  return { from: from.name, to: target.name };
}

/**
 * Reads and edits board files directly (Obsidian doesn't need to be open).
 * Every edit re-reads the file, applies the change and writes atomically; if
 * the file changed underneath us in the meantime the edit is re-applied.
 */
export class BoardStore {
  private guard: PathGuard;
  /** Hash of the last content we wrote per file, so the watcher can ignore our own writes. */
  readonly ownWrites = new Map<string, string>();

  constructor(guard: PathGuard) {
    this.guard = guard;
  }

  read(file: string): { board: Board; text: string; mtimeMs: number } {
    this.guard.assert(file);
    const text = readFileSync(file, 'utf8');
    return { board: parseBoard(text), text, mtimeMs: statSync(file).mtimeMs };
  }

  view(file: string): BoardView {
    const { board } = this.read(file);
    return {
      path: file,
      format: board.plain ? 'list' : 'kanban',
      lanes: shownLanes(board).map((l) => ({ name: l.name, cards: l.cards.map((c) => (board.plain ? viewOf(board, c.lane, c.card) : cardView(c.card))) })),
      missingLanes: missingLanes(board),
    };
  }

  /** Apply `fn` to a fresh copy of the board and write it back. Returns fn's result. */
  mutate<T>(file: string, fn: (b: Board) => T, own = true): T {
    for (let attempt = 0; ; attempt++) {
      const { board, text, mtimeMs } = this.read(file);
      const result = fn(board);
      const next = serializeBoard(board);
      if (next === text) return result;
      if (statSync(file).mtimeMs !== mtimeMs && attempt < 3) continue;
      this.writeAtomic(file, next, own);
      return result;
    }
  }

  /** A new board file: an Obsidian Kanban board, or a plain Markdown list without the plugin's front matter and settings. */
  create(file: string, format: 'kanban' | 'list' = 'kanban') {
    this.guard.assert(file);
    if (existsSync(file)) throw new Error(`${file} already exists`);
    this.writeAtomic(file, format === 'list' ? newListText() : newBoardText());
  }

  /**
   * Write text the person typed or dropped in, as a whole file. Not one of our own writes: the watcher records the
   * cards it moved, as it does for an edit made in Obsidian.
   */
  replace(file: string, text: string) {
    this.guard.assert(file);
    this.writeAtomic(file, text, false);
  }

  private writeAtomic(file: string, text: string, own = true) {
    // Syncthing ignores ".syncthing.*.tmp" files and Obsidian ignores dotfiles, so the temp file never syncs or shows up.
    const tmp = join(dirname(file), `.syncthing.${basename(file)}.${process.pid}.tmp`);
    try {
      writeFileSync(tmp, text, 'utf8');
      if (own) this.ownWrites.set(file, hash(text));
      else this.ownWrites.delete(file);
      renameRetry(tmp, file);
    } catch (e) {
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {
        // a leftover dotfile is harmless; the real error is the one to report
      }
      throw e;
    }
  }

  // --- higher-level operations used by autopilot ---

  /**
   * Top card of a lane, giving it a Clauto id if it has none. A copy-pasted card carries its
   * original's id, and then moves, notes and branches would land on the wrong card, so it gets a fresh one.
   */
  topCard(file: string, laneName: string): (CardView & { id: string }) | null {
    return this.mutate(file, (b) => {
      const queue = laneCards(b, laneName);
      const top = queue.find((c: CardItem) => cardView(c).title !== '');
      if (!top) return null;
      const id = cardId(top);
      if (!id || sharesId(b, queue, top, id)) setCardId(top, newCardId());
      return viewIn(b, top) as CardView & { id: string };
    });
  }

  /**
   * The first `n` cards of a lane, in order, as they are: none gets a Clauto id here (their ids may be
   * missing or copied from another card). Only the card that is chosen gets one, with claim().
   */
  topCards(file: string, laneName: string, n: number): CardView[] {
    const b = this.read(file).board;
    return laneCards(b, laneName).map((c) => viewIn(b, c)).filter((c) => c.title !== '').slice(0, n);
  }

  /** Give the card at `index` of topCards() (checked by its title, in case the board changed since) its Clauto id, like topCard does. */
  claim(file: string, laneName: string, index: number, title: string): (CardView & { id: string }) | null {
    return this.mutate(file, (b) => {
      const queue = laneCards(b, laneName);
      const card = queue.filter((c: CardItem) => cardView(c).title !== '')[index];
      if (!card || cardView(card).title !== title) return null;
      const id = cardId(card);
      if (!id || sharesId(b, queue, card, id)) setCardId(card, newCardId());
      return viewIn(b, card) as CardView & { id: string };
    });
  }

  card(file: string, id: string): { lane: string; card: CardView } | null {
    const b = this.read(file).board;
    const found = findCard(b, id);
    return found ? { lane: cardLane(b, found.lane, found.card), card: viewOf(b, found.lane, found.card) } : null;
  }

  move(file: string, id: string, toLane: string, note?: string): { from: string; to: string } {
    return this.mutate(file, (b) => {
      const res = moveCard(b, id, toLane);
      if (note) appendNote(b, findCard(b, id)!.card, note);
      return res;
    });
  }

  note(file: string, id: string, note: string) {
    this.mutate(file, (b) => {
      const found = findCard(b, id);
      if (found) appendNote(b, found.card, note);
    });
  }

  /** Take a card off the board. Returns the lane it was in, or null if it was already gone. */
  remove(file: string, id: string): string | null {
    return this.mutate(file, (b) => {
      const found = findCard(b, id);
      if (!found) return null;
      const lane = cardLane(b, found.lane, found.card);
      removeCard(found.lane, found.card);
      return lane;
    });
  }

  /** Add new cards at the bottom of a lane, each with a Clauto id, a body and a note line. Returns their ids. */
  addCards(file: string, laneName: string, items: { title: string; body: string; note: string }[]): string[] {
    return this.mutate(file, (b) => {
      const lane = findLane(b, laneName);
      if (!lane) throw new Error(`lane "${laneName}" not found on board`);
      const cr = b.crlf ? '\r' : '';
      const indent = detectIndent(b);
      return items.map((it) => {
        const id = newCardId();
        const card = newCard(b, it.title, id);
        for (const line of it.body.split('\n').filter((l) => l.trim())) card.lines.push(indent + line.trim() + cr);
        appendNote(b, card, it.note);
        insertCardBottom(lane, card);
        return id;
      });
    });
  }

  // --- edits the person makes on the board in the app ---
  // Written like an edit made in Obsidian, not as one of Clauto's own: the watcher records the cards they moved.

  /** Add a card with `title` at the bottom of lane `laneName` (a lane as view() shows it). */
  addCard(file: string, laneName: string, title: string): CardView {
    return this.mutate(
      file,
      (b) => {
        const shown = laneFor(b, shownLanes(b), laneName);
        const card = newCard(b, title, newCardId());
        const last = shown.cards.at(-1);
        if (last) {
          // After the lane's last card, in whichever section of a plain list that card is.
          last.lane.items.splice(last.lane.items.indexOf(last.card) + 1, 0, card);
        } else {
          const lane = b.plain ? (laneKey(shown.name) === laneKey(QUEUE) ? queueLane(b, null) : ownLane(b, shown.name)) : findLane(b, shown.name)!;
          insertCardBottom(lane, card);
        }
        if (b.plain ? laneKey(shown.name) === 'done' : isCompleteLane(findLane(b, shown.name)!)) setChecked(card, true);
        return viewIn(b, card);
      },
      false,
    );
  }

  /** Take the card `ref` points at off the board. Returns it as it was. */
  deleteCard(file: string, ref: CardRef): CardView {
    return this.mutate(
      file,
      (b) => {
        const hit = locate(b, ref);
        const view = viewIn(b, hit.card);
        removeCard(hit.lane, hit.card);
        return view;
      },
      false,
    );
  }

  /**
   * Move the card `ref` points at to lane `toLane`, before the card now at `index` there (counted without the
   * card itself), or to the bottom when `index` is past the end. Moving within a lane reorders it. Without an
   * index it goes where autopilot's moves put a card: the top of the lane, or on a plain list back to its section.
   */
  moveCardTo(file: string, ref: CardRef, toLane: string, index?: number): { from: string; to: string } {
    return this.mutate(file, (b) => moveWithin(b, ref, toLane, index), false);
  }

  /** Change the title and body of the card `ref` points at. `body` is what CardView.body shows; its checkbox, id and history stay. */
  editCard(file: string, ref: CardRef, next: { title: string; body: string }): CardView {
    const title = next.title.replace(/\s+/g, ' ').trim();
    const bad = titleProblem(title) ?? (title.length > MAX_CARD_TITLE ? `A card title can be ${MAX_CARD_TITLE} characters at most` : null);
    if (bad) throw new Error(bad);
    return this.mutate(
      file,
      (b) => {
        const hit = locate(b, ref);
        editCardText(b, hit.card, title, next.body);
        return viewIn(b, hit.card);
      },
      false,
    );
  }

  /**
   * Answer a card that asked for input: the answer goes after the card's history (the AI reads what follows a
   * "Needs input" note as the reply) and the card to the top of This week.
   */
  answerCard(file: string, ref: CardRef, answer: string): { from: string; to: string } {
    if (!answer.trim()) throw new Error('An answer cannot be empty');
    return this.mutate(
      file,
      (b) => {
        appendBody(b, locate(b, ref).card, answer);
        return moveWithin(b, ref, QUEUE, 0);
      },
      false,
    );
  }

  addMissingLanes(file: string) {
    this.mutate(file, (b) => addMissingLanes(b));
  }

  /** On a plain list, move the tasks already ticked off into its Done section. Returns how many moved. */
  collectDone(file: string): number {
    return this.mutate(file, (b) => collectDone(b));
  }
}
