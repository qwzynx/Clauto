import { execFile } from 'node:child_process';
import { relative, isAbsolute } from 'node:path';
import { canonical } from '../paths.ts';

export function git(cwd: string, args: string[], opts: { raw?: boolean } = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0;
      const out = stdout.toString();
      resolve({ code, out: opts.raw ? out : out.trim(), err: stderr.toString().trim() });
    });
  });
}

async function ok(cwd: string, args: string[], opts: { raw?: boolean } = {}): Promise<string> {
  const r = await git(cwd, args, opts);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.err || r.out}`);
  return r.out;
}

export async function isRepo(dir: string): Promise<boolean> {
  return (await git(dir, ['rev-parse', '--is-inside-work-tree'])).out === 'true';
}

/** Paths (relative to the repo) that Clauto edits itself and must never count as the AI's work. */
export function ownPaths(dir: string, files: (string | null)[]): string[] {
  const root = canonical(dir);
  return files
    .filter((f): f is string => !!f)
    .map((f) => relative(root, canonical(f)))
    .filter((r) => r && !r.startsWith('..') && !isAbsolute(r));
}

export async function dirtyFiles(dir: string, ignore: string[] = []): Promise<string[]> {
  // Raw output: porcelain lines start with a status column that may be a space.
  const out = await ok(dir, ['status', '--porcelain', '-z', '--untracked-files=all'], { raw: true });
  return out
    .split('\0')
    .filter(Boolean)
    .map((l) => l.slice(3))
    .filter((f) => f && !ignore.includes(f));
}

export async function currentBranch(dir: string): Promise<string> {
  return ok(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

export async function branchExists(dir: string, name: string): Promise<boolean> {
  return (await git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;
}

export async function resolveBase(dir: string, preferred: string): Promise<string> {
  if (preferred && (await branchExists(dir, preferred))) return preferred;
  for (const b of ['main', 'master']) if (await branchExists(dir, b)) return b;
  return currentBranch(dir);
}

export async function checkoutTaskBranch(dir: string, base: string, branch: string) {
  if (await branchExists(dir, branch)) {
    await ok(dir, ['checkout', branch]);
    return;
  }
  await ok(dir, ['checkout', base]);
  await ok(dir, ['checkout', '-b', branch]);
}

export async function checkout(dir: string, branch: string) {
  await ok(dir, ['checkout', branch]);
}

/** Commit everything except Clauto's own files. Returns the short sha, or null if there was nothing to commit. */
export async function commitAll(dir: string, message: string, exclude: string[]): Promise<string | null> {
  await ok(dir, ['add', '-A']);
  for (const f of exclude) await git(dir, ['reset', '-q', '--', f]);
  const staged = await git(dir, ['diff', '--cached', '--quiet']);
  if (staged.code === 0) return null;
  await ok(dir, ['commit', '-q', '-m', message]);
  return ok(dir, ['rev-parse', '--short', 'HEAD']);
}

export async function diffStat(dir: string, base: string): Promise<string> {
  const r = await git(dir, ['diff', '--shortstat', `${base}...HEAD`]);
  return r.out;
}

/** Only ever pushes the given clauto/* branch, never with --force. */
export async function pushBranch(dir: string, branch: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to push non-clauto branch ${branch}`);
  await ok(dir, ['push', '-u', 'origin', branch]);
}

export function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/%%.*?%%/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'task'
  );
}
