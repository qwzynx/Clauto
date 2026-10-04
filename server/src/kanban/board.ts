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
  detectIndent,
  insertCardBottom,
  moveCard,
  removeCard,
  addMissingLanes,
  newBoardText,
  cardView,
  missingLanes,
  type Board,
  type CardItem,
  type Lane,
} from './parser.ts';
import type { BoardView, CardView } from '../../../shared/types.ts';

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

/** Does another card on the board carry `id`, other than ones queued behind `card` in its own lane? */
function sharesId(b: Board, lane: Lane, card: CardItem, id: string): boolean {
  const queue = cards(lane);
  return b.lanes.some((l) =>
    cards(l).some((c) => c !== card && cardId(c) === id && !(l === lane && queue.indexOf(c) > queue.indexOf(card))),
  );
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
      lanes: board.lanes.map((l) => ({ name: l.name, cards: cards(l).map(cardView) })),
      missingLanes: missingLanes(board),
    };
  }

  /** Apply `fn` to a fresh copy of the board and write it back. Returns fn's result. */
  mutate<T>(file: string, fn: (b: Board) => T): T {
    for (let attempt = 0; ; attempt++) {
      const { board, text, mtimeMs } = this.read(file);
      const result = fn(board);
      const next = serializeBoard(board);
      if (next === text) return result;
      if (statSync(file).mtimeMs !== mtimeMs && attempt < 3) continue;
      this.writeAtomic(file, next);
      return result;
    }
  }

  create(file: string) {
    this.guard.assert(file);
    if (existsSync(file)) throw new Error(`${file} already exists`);
    this.writeAtomic(file, newBoardText());
  }

  private writeAtomic(file: string, text: string) {
    // Syncthing ignores ".syncthing.*.tmp" files and Obsidian ignores dotfiles, so the temp file never syncs or shows up.
    const tmp = join(dirname(file), `.syncthing.${basename(file)}.${process.pid}.tmp`);
    try {
      writeFileSync(tmp, text, 'utf8');
      this.ownWrites.set(file, hash(text));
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
      const lane = findLane(b, laneName);
      const top = lane && cards(lane).find((c: CardItem) => cardView(c).title !== '');
      if (!top) return null;
      const id = cardId(top);
      if (!id || sharesId(b, lane, top, id)) setCardId(top, newCardId());
      return cardView(top) as CardView & { id: string };
    });
  }

  /**
   * The first `n` cards of a lane, in order, as they are: none gets a Clauto id here (their ids may be
   * missing or copied from another card). Only the card that is chosen gets one, with claim().
   */
  topCards(file: string, laneName: string, n: number): CardView[] {
    const lane = findLane(this.read(file).board, laneName);
    return lane ? cards(lane).map(cardView).filter((c) => c.title !== '').slice(0, n) : [];
  }

  /** Give the card at `index` of topCards() (checked by its title, in case the board changed since) its Clauto id, like topCard does. */
  claim(file: string, laneName: string, index: number, title: string): (CardView & { id: string }) | null {
    return this.mutate(file, (b) => {
      const lane = findLane(b, laneName);
      const card = lane && cards(lane).filter((c: CardItem) => cardView(c).title !== '')[index];
      if (!lane || !card || cardView(card).title !== title) return null;
      const id = cardId(card);
      if (!id || sharesId(b, lane, card, id)) setCardId(card, newCardId());
      return cardView(card) as CardView & { id: string };
    });
  }

  card(file: string, id: string): { lane: string; card: CardView } | null {
    const found = findCard(this.read(file).board, id);
    return found ? { lane: found.lane.name, card: cardView(found.card) } : null;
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
      removeCard(found.lane, found.card);
      return found.lane.name;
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
        const card: CardItem = { kind: 'card', lines: [`- [ ] ${it.title} %%clauto:${id}%%${cr}`] };
        for (const line of it.body.split('\n').filter((l) => l.trim())) card.lines.push(indent + line.trim() + cr);
        appendNote(b, card, it.note);
        insertCardBottom(lane, card);
        return id;
      });
    });
  }

  addMissingLanes(file: string) {
    this.mutate(file, (b) => addMissingLanes(b));
  }
}
