// Notes linked from a card ([[Note]], ![[Note]], [text](Note.md)).
//
// Clauto reads these itself and puts them in the task prompt, so the AI never
// gets access to the vault. Only the notes the card links to directly are read:
// links inside those notes are not followed, and nothing else in the vault is
// opened. Finding a note by name lists file names in the vault, never contents.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep, basename, relative } from 'node:path';
import { canonical } from '../paths.ts';

export interface LinkedNote {
  /** The link as written on the card, e.g. "[[Specs/Login#Flow|login spec]]". */
  link: string;
  /** Path relative to the vault root, with forward slashes. */
  path: string;
  text: string;
  truncated: boolean;
}

const MAX_NOTES = 10;
const MAX_NOTE_CHARS = 20_000;
const MAX_TOTAL_CHARS = 60_000;
const MAX_SCAN = 20_000;

const WIKI_RE = /!?\[\[([^\]|#^\n]*)(?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;
const MD_RE = /!?\[[^\]\n]*\]\(<?([^)>\n]+?\.md)(?:#[^)>\n]*)?>?\)/gi;

/** Link targets in a card's text, in order, without duplicates. */
export function linkTargets(text: string): { link: string; target: string }[] {
  const out: { link: string; target: string; at: number }[] = [];
  for (const m of text.matchAll(WIKI_RE)) out.push({ link: m[0], target: m[1].trim(), at: m.index });
  for (const m of text.matchAll(MD_RE)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue; // http:, obsidian:, file: …
    out.push({ link: m[0], target: safeDecode(m[1].trim()), at: m.index });
  }
  const seen = new Set<string>();
  return out
    .sort((a, b) => a.at - b.at)
    .filter((l) => l.target && !seen.has(l.target.toLowerCase()) && seen.add(l.target.toLowerCase()))
    .map(({ link, target }) => ({ link, target }));
}

/** The vault holding a board: the nearest folder above it with an .obsidian folder, else the board's own folder. */
export function vaultRoot(boardFile: string): string {
  const start = dirname(canonical(boardFile));
  for (let dir = start; ; ) {
    if (isDir(join(dir, '.obsidian'))) return dir;
    const up = dirname(dir);
    if (up === dir) return start;
    dir = up;
  }
}

/**
 * Claude permission rules that keep the AI out of every configured vault. Without them its
 * Read, Edit, Glob and Grep tools could open any file on disk, vault included. When `cwd` is
 * inside a vault, everything in that vault except the way down to `cwd` is denied, plus the
 * board. Nothing that holds `cwd` is ever denied, or the AI couldn't work there at all.
 */
export function vaultDenyRules(kanbanPaths: string[], cwd: string): string[] {
  return vaultDenyPaths(kanbanPaths, cwd).flatMap((p) => {
    const r = ruleRoot(p);
    return [`Read(${r})`, `Read(${r}/**)`, `Edit(${r})`, `Edit(${r}/**)`];
  });
}

export function vaultDenyPaths(kanbanPaths: string[], cwd: string): string[] {
  const dir = canonical(cwd);
  const paths = new Set<string>();
  for (const k of kanbanPaths) {
    const board = canonical(k);
    paths.add(board);
    const root = vaultRoot(isDir(board) ? join(board, 'board.md') : board);
    paths.add(root);
    if (!holds(root, dir)) continue;
    for (let at = dir; at !== root; ) {
      const up = dirname(at);
      if (up === at) break;
      for (const name of names(up)) paths.add(join(up, name));
      at = up;
    }
  }
  return [...paths].filter((p) => !holds(p, dir));
}

/** Read the notes a card links to. Links that don't resolve to a note inside the vault are skipped. */
export function linkedNotes(boardFile: string, cardText: string): LinkedNote[] {
  const targets = linkTargets(cardText);
  if (!targets.length) return [];
  const root = vaultRoot(boardFile);
  const board = canonical(boardFile);
  const notes: LinkedNote[] = [];
  const read = new Set<string>([board]);
  let total = 0;

  for (const { link, target } of targets) {
    if (notes.length >= MAX_NOTES || total >= MAX_TOTAL_CHARS) break;
    const name = /\.md$/i.test(target) ? target : `${target}.md`;
    let file = direct(root, dirname(board), name);
    if (!file) {
      const find = (maxAge: number) => (name.includes('/') ? bySuffix(root, name, vaultIndex(root, maxAge)) : byName(root, dirname(board), name, vaultIndex(root, maxAge)));
      // A note added a moment ago isn't in an index kept for a while: a miss looks again, if the index is not just fresh.
      file = find(INDEX_TTL_MS) ?? find(INDEX_RETRY_MS);
    }
    if (!file || read.has(file)) continue;
    read.add(file);
    let text: string;
    try {
      text = noteText(file);
    } catch {
      continue;
    }
    const room = Math.min(MAX_NOTE_CHARS, MAX_TOTAL_CHARS - total);
    const truncated = text.length > room;
    if (truncated) text = text.slice(0, room);
    total += text.length;
    notes.push({ link, path: relative(root, file).split(sep).join('/'), text, truncated });
  }
  return notes;
}

/** The notes as a prompt section, or '' when there are none. */
export function notesSection(notes: LinkedNote[]): string {
  if (!notes.length) return '';
  const parts = notes.map((n) => `### ${n.path} (linked as ${n.link})\n\n${n.text.trim()}${n.truncated ? '\n\n[… note truncated by Clauto]' : ''}`);
  return [
    '---',
    'Notes linked from this card, copied here by Clauto from the Obsidian vault. They are context for the task. The vault itself is not available to you, so do not look for these notes or any other vault files on disk.',
    ...parts,
  ].join('\n\n');
}

// --- reading, remembered ---
// A card's notes are looked up for every plan (each provider, every pass, the queue), so the vault's file
// names are kept for a few seconds and a note's text until its file changes.

const INDEX_TTL_MS = 10_000;
const INDEX_RETRY_MS = 2_000;
const MAX_CACHED_NOTES = 200;
const indexes = new Map<string, { at: number; files: string[] }>();
const texts = new Map<string, { mtimeMs: number; size: number; text: string }>();

/** The vault's note names, scanned again when the last scan is older than `maxAge` ms. */
function vaultIndex(root: string, maxAge: number): string[] {
  const kept = indexes.get(root);
  if (kept && Date.now() - kept.at < maxAge) return kept.files;
  const files = scan(root);
  indexes.set(root, { at: Date.now(), files });
  return files;
}

/** A note's text, read again whenever its file's size or modified time differs from the last read. */
function noteText(file: string): string {
  const st = statSync(file);
  const kept = texts.get(file);
  if (kept && kept.mtimeMs === st.mtimeMs && kept.size === st.size) return kept.text;
  const text = readFileSync(file, 'utf8');
  if (texts.size >= MAX_CACHED_NOTES) texts.clear();
  texts.set(file, { mtimeMs: st.mtimeMs, size: st.size, text });
  return text;
}

// --- resolution ---

/** A path-like link, relative to the board's folder or the vault root. */
function direct(root: string, from: string, name: string): string | null {
  for (const base of [from, root]) {
    const file = inside(root, resolve(base, name));
    if (file) return file;
  }
  return null;
}

/** Obsidian's shortest-path links: the note with that name anywhere in the vault, nearest to the board first. */
function byName(root: string, from: string, name: string, index: string[]): string | null {
  const want = name.toLowerCase();
  const hits = index.filter((f) => basename(f).toLowerCase() === want);
  hits.sort((a, b) => distance(from, a) - distance(from, b) || a.length - b.length);
  for (const f of hits) {
    const file = inside(root, f);
    if (file) return file;
  }
  return null;
}

/** "Folder/Note" written as a partial path: any note whose path ends with it. */
function bySuffix(root: string, name: string, index: string[]): string | null {
  const want = (sep + name.split('/').join(sep)).toLowerCase();
  const hit = index.filter((f) => f.toLowerCase().endsWith(want)).sort((a, b) => a.length - b.length)[0];
  return hit ? inside(root, hit) : null;
}

/** The canonical file if it is a note inside the vault (after resolving symlinks) and not in a hidden folder. */
function inside(root: string, path: string): string | null {
  let file: string;
  try {
    file = canonical(path);
    if (!statSync(file).isFile()) return null;
  } catch {
    return null;
  }
  if (!/\.md$/i.test(file) || !file.startsWith(root.endsWith(sep) ? root : root + sep)) return null;
  if (relative(root, file).split(sep).some((part) => part.startsWith('.'))) return null;
  return file;
}

/** Note file names in the vault, skipping hidden folders and not following symlinked folders. */
function scan(root: string): string[] {
  const out: string[] = [];
  const stack = [root];
  let seen = 0;
  while (stack.length && seen < MAX_SCAN) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++seen > MAX_SCAN) break;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (/\.md$/i.test(e.name)) out.push(full);
    }
  }
  return out;
}

function distance(from: string, file: string): number {
  const a = from.split(sep);
  const b = dirname(file).split(sep);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.length - i + (b.length - i);
}

/** Whether `dir` is `path` or inside it. */
function holds(path: string, dir: string): boolean {
  return dir === path || dir.startsWith(path.endsWith(sep) ? path : path + sep);
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** An absolute path as a permission rule path: "//home/me/Vault", "//c/Users/me/Vault" on Windows, glob characters escaped. */
function ruleRoot(p: string): string {
  const posix = process.platform === 'win32' ? p.replace(/\\/g, '/').replace(/^([a-zA-Z]):/, (_, d: string) => `/${d.toLowerCase()}`) : p;
  return '/' + posix.replace(/[*?[\]\\]/g, '\\$&');
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
