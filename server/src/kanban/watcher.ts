import { watch, readFileSync, existsSync, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Db } from '../db.ts';
import type { BoardStore } from './board.ts';
import { hash } from './board.ts';
import { parseBoard, snapshot } from './parser.ts';
import type { PathGuard } from '../paths.ts';
import { resolveBoardFile } from '../paths.ts';
import type { Project } from '../../../shared/types.ts';

type Snap = Record<string, { lane: string; title: string; id: string | null }>;

export interface UserMove {
  projectId: number;
  cardId: string | null;
  title: string;
  from: string | null;
  to: string;
}

/**
 * Watches board files and records moves made by the user (in Obsidian, on
 * another synced device, or by hand). Changes Clauto wrote itself are skipped.
 * Snapshots are persisted, so moves made while Clauto was down show up too.
 */
export class BoardWatcher {
  private watchers: FSWatcher[] = [];
  private timers = new Map<string, NodeJS.Timeout>();
  private db: Db;
  private store: BoardStore;
  private guard: PathGuard;
  private onMove: (m: UserMove) => void;

  constructor(db: Db, store: BoardStore, guard: PathGuard, onMove: (m: UserMove) => void) {
    this.db = db;
    this.store = store;
    this.guard = guard;
    this.onMove = onMove;
  }

  sync(projects: Project[]) {
    for (const w of this.watchers) w.close();
    this.watchers = [];
    for (const p of projects) {
      let file: string | null = null;
      try {
        file = p.kanbanPath ? resolveBoardFile(p.kanbanPath, this.guard) : null;
      } catch {
        file = null;
      }
      if (!file || !existsSync(file)) continue;
      const f = file;
      this.check(p.id, f);
      // Watch the directory: editors and Syncthing replace files by rename, which drops a file watch.
      try {
        const w = watch(dirname(f), (_evt, name) => {
          if (name && name.toString() !== basename(f)) return;
          clearTimeout(this.timers.get(f));
          this.timers.set(f, setTimeout(() => this.check(p.id, f), 400));
        });
        this.watchers.push(w);
      } catch {
        // Directory vanished; the next sync will retry.
      }
    }
  }

  /** Record the current state as known, without emitting events (after our own writes). */
  acknowledge(projectId: number, file: string) {
    try {
      const text = readFileSync(file, 'utf8');
      this.db.setMeta(`snap:${projectId}:${file}`, Object.fromEntries(snapshot(parseBoard(text))));
    } catch {
      // ignore: file may be mid-rename
    }
  }

  private check(projectId: number, file: string) {
    let text: string;
    try {
      this.guard.assert(file);
      text = readFileSync(file, 'utf8');
    } catch {
      return;
    }
    const key = `snap:${projectId}:${file}`;
    const prev = this.db.getMeta<Snap | null>(key, null);
    const next = Object.fromEntries(snapshot(parseBoard(text)));
    this.db.setMeta(key, next);
    if (!prev || this.store.ownWrites.get(file) === hash(text)) return;
    for (const [k, card] of Object.entries(next)) {
      const before = prev[k];
      if (before && before.lane === card.lane) continue;
      // A card that just gained an id is the same card, not a new one.
      const renamed = !before && card.id ? prev[`t:${card.title}`] : undefined;
      if (renamed && renamed.lane === card.lane) continue;
      this.onMove({ projectId, cardId: card.id, title: card.title, from: (before ?? renamed)?.lane ?? null, to: card.lane });
    }
  }

  close() {
    for (const w of this.watchers) w.close();
    for (const t of this.timers.values()) clearTimeout(t);
  }
}
