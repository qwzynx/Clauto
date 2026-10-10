import { closeSync, existsSync, openSync, readSync, realpathSync, statSync, readdirSync } from 'node:fs';
import { resolve, sep, join, dirname } from 'node:path';
import type { Project } from '../../shared/types.ts';

/**
 * Every file Clauto itself reads or writes goes through this guard. Only the
 * directories and kanban files configured in project settings are allowed.
 * The one exception is notes a card links to, which kanban/links.ts reads
 * (read-only, only inside the board's vault) to put in the task prompt.
 */
export class PathGuard {
  private roots: string[] = [];

  constructor(projects: Project[] = [], extra: string[] = []) {
    this.update(projects, extra);
  }

  update(projects: Project[], extra: string[] = []) {
    const roots = new Set<string>(extra.map((p) => canonical(p)));
    for (const p of projects) {
      if (p.dir) roots.add(canonical(p.dir));
      if (p.kanbanPath) roots.add(canonical(p.kanbanPath));
    }
    this.roots = [...roots];
  }

  allows(path: string): boolean {
    const target = fold(canonical(path));
    return this.roots.map(fold).some((root) => target === root || target.startsWith(root.endsWith(sep) ? root : root + sep));
  }

  assert(path: string): string {
    if (!this.allows(path)) throw new Error(`Clauto is not allowed to access ${path} (not inside a configured project or kanban path)`);
    return path;
  }
}

// Windows paths are case-insensitive (C:\ vs c:\).
const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

/** Resolve symlinks where possible so a link can't point the guard outside a root. */
export function canonical(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    // Not created yet: canonicalise the nearest existing parent.
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(canonical(parent), abs.slice(parent.length + 1));
  }
}

export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The first bytes of a file: enough for front matter, without loading a vault's big notes. */
function head(file: string, bytes = 400): string {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    return buf.toString('utf8', 0, readSync(fd, buf, 0, bytes, 0));
  } finally {
    closeSync(fd);
  }
}

/** The board found in each folder: the app state asks for it on every push, and a rescan reads every note's head. */
const found = new Map<string, string>();

/** A folder without a Kanban board may hold a plain task list under one of these names, picked in this order. */
const LIST_NAMES = ['todo.md', 'tasks.md', 'roadmap.md', 'backlog.md'];

/** A kanban path may be the board file (an Obsidian board or a plain Markdown list) or a folder holding it. */
export function resolveBoardFile(kanbanPath: string, guard: PathGuard): string | null {
  guard.assert(kanbanPath);
  if (!isDir(kanbanPath)) return kanbanPath.endsWith('.md') ? kanbanPath : null;
  const cached = found.get(kanbanPath);
  if (cached && existsSync(cached)) return cached;
  found.delete(kanbanPath);
  const files = readdirSync(kanbanPath)
    .filter((f) => f.endsWith('.md'))
    .sort();
  for (const f of files) {
    const full = join(kanbanPath, f);
    try {
      if (!/^---[\s\S]*?kanban-plugin:\s*\w+[\s\S]*?---/m.test(head(full))) continue;
    } catch {
      continue; // unreadable or removed since the listing
    }
    found.set(kanbanPath, full);
    return full;
  }
  const list = LIST_NAMES.map((n) => files.find((f) => f.toLowerCase() === n)).find(Boolean);
  if (!list) return null;
  found.set(kanbanPath, join(kanbanPath, list));
  return join(kanbanPath, list);
}
