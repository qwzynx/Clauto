import { execFile } from 'node:child_process';
import { relative, isAbsolute, resolve } from 'node:path';
import { existsSync } from 'node:fs';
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

/** Whether git knows who to commit as here, so a card isn't worked on only to fail at commit time. */
export async function hasIdentity(dir: string): Promise<boolean> {
  return (await git(dir, ['var', 'GIT_AUTHOR_IDENT'])).code === 0;
}

export const NO_IDENTITY =
  'git has no author name/email for this repo. Run `git config --global user.name "Your Name"` and `git config --global user.email you@example.com`';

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
  if (preferred) {
    if (preferred.startsWith('clauto/')) throw new Error('The base branch cannot be a clauto/* task branch.');
    if (await branchExists(dir, preferred)) return preferred;
    throw new Error(`Base branch ${preferred} does not exist locally. Check the project's base branch setting.`);
  }
  for (const b of ['main', 'master']) if (await branchExists(dir, b)) return b;
  throw new Error('No base branch found. Set the project\'s base branch to an existing local branch.');
}

/** Why `name` can't be a push branch, or null. Follows `git check-ref-format --branch`. */
export function branchNameProblem(name: string): string | null {
  if (!name) return null;
  if (name.startsWith('clauto/')) return 'clauto/* is where card branches live';
  if (
    name.startsWith('-') ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.endsWith('.') ||
    name.endsWith('.lock') ||
    name === '@' ||
    name.includes('..') ||
    name.includes('//') ||
    name.includes('@{') ||
    name.split('/').some((part) => part.startsWith('.')) ||
    /[\x00-\x20\x7f~^:?*[\\]/.test(name)
  ) {
    return 'not a valid git branch name';
  }
  return null;
}

/** Local and remote branch names, without Clauto's card branches. */
export async function branchNames(dir: string): Promise<string[]> {
  const local = (await git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'])).out.split('\n');
  const remote = (await git(dir, ['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/'])).out.split('\n');
  return [...new Set([...local, ...remote])].filter((b) => b && b !== 'HEAD' && !b.startsWith('clauto/')).sort();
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
  await ok(dir, ['commit', '-q', '-m', cleanMessage(message)]);
  return ok(dir, ['rev-parse', '--short', 'HEAD']);
}

export interface PlannedCommit {
  message: string;
  files: string[];
}

export const MAX_PLANNED_COMMITS = 4;

/**
 * Commit the working tree as the AI proposed: one commit per group of files, in order.
 * Whatever no group claimed goes into the last commit, so a plan never adds a stray
 * extra commit. Without a plan everything becomes one commit with `fallback`.
 * Returns the short shas, oldest first.
 */
export async function commitPlan(dir: string, plan: PlannedCommit[], fallback: string, trailer: string, exclude: string[]): Promise<string[]> {
  // Start from an empty index; only what each commit claims is staged.
  await ok(dir, ['reset', '-q']);
  const groups = plan.slice(0, MAX_PLANNED_COMMITS);
  const shas: string[] = [];
  const withTrailer = (m: string) => `${cleanMessage(m)}\n\n${trailer}`;
  for (let i = 0; i < groups.length; i++) {
    const dirty = await dirtyFiles(dir, exclude);
    if (!dirty.length) break;
    if (i === groups.length - 1) {
      const sha = await commitAll(dir, withTrailer(groups[i].message), exclude);
      if (sha) shas.push(sha);
      break;
    }
    const wanted = groups[i].files.map(normPath).filter(Boolean);
    const files = dirty.filter((d) => wanted.some((w) => d === w || d.startsWith(w.endsWith('/') ? w : `${w}/`)));
    if (!files.length) continue;
    for (let j = 0; j < files.length; j += 100) await ok(dir, ['--literal-pathspecs', 'add', '-A', '--', ...files.slice(j, j + 100)]);
    await ok(dir, ['commit', '-q', '-m', withTrailer(groups[i].message)]);
    shas.push(await ok(dir, ['rev-parse', '--short', 'HEAD']));
  }
  const rest = await commitAll(dir, withTrailer(fallback), exclude);
  if (rest) shas.push(rest);
  return shas;
}

function normPath(p: string): string {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

const AI_NAME = /claude|anthropic/i;
const isAttribution = (line: string) =>
  /^\s*co-authored-by:/i.test(line) || (AI_NAME.test(line) && /^\s*(🤖|generated\b|signed-off-by:)/i.test(line));

/**
 * Commits are the user's own work: drop any co-author or "generated with" lines
 * an AI may have written, and keep the subject to one short line.
 */
export function cleanMessage(message: string): string {
  const lines = message
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => !isAttribution(l));
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const [subject, ...body] = text.split('\n');
  const short = subject.length > 72 ? subject.slice(0, 72).replace(/\s+\S*$/, '') || subject.slice(0, 72) : subject;
  return [short, ...body].join('\n').trim() || 'Update';
}

/** Card title as a commit subject. */
export function subjectFrom(title: string): string {
  return title.replace(/%%.*?%%/g, '').replace(/\s+/g, ' ').trim() || 'Update';
}

const WIP_PREFIX = 'clauto(wip):';

export function wipMessage(title: string, reason: string): string {
  return `${WIP_PREFIX} ${subjectFrom(title)}\n\nBlocked: ${reason}`;
}

/**
 * Undo the work-in-progress commits a blocked round left at the tip of the branch
 * (keeping their changes in the working tree), so the finished card lands as clean
 * commits. Commits already on a remote are never rewritten.
 */
export async function unwindWip(dir: string, base: string): Promise<number> {
  let n = 0;
  for (;;) {
    const subject = (await git(dir, ['log', '-1', '--format=%s'])).out;
    if (!subject.startsWith(WIP_PREFIX)) return n;
    if ((await git(dir, ['merge-base', '--is-ancestor', 'HEAD', base])).code === 0) return n;
    if ((await git(dir, ['branch', '-r', '--contains', 'HEAD'])).out) return n;
    await ok(dir, ['reset', '-q', 'HEAD~1']);
    n++;
  }
}

export async function aheadCount(dir: string, base: string, ref: string): Promise<number> {
  return Number((await git(dir, ['rev-list', '--count', `${base}..${ref}`])).out) || 0;
}

/** Commits in `base..ref` that carry the card's `Card: <id>` trailer. */
export async function cardCommitCount(dir: string, base: string, ref: string, cardId: string): Promise<number> {
  return Number((await git(dir, ['rev-list', '--count', '--fixed-strings', `--grep=Card: ${cardId}`, `${base}..${ref}`])).out) || 0;
}

export async function deleteBranch(dir: string, branch: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to delete non-clauto branch ${branch}`);
  // -d, not -D: git refuses if the branch has work that isn't merged.
  await ok(dir, ['branch', '-q', '-d', branch]);
}

/** Delete a card branch with its unmerged work: the user threw that work away in the review. */
export async function discardBranch(dir: string, branch: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to delete non-clauto branch ${branch}`);
  await ok(dir, ['branch', '-q', '-D', branch]);
}

/** A remote branch already holds `sha`. */
export async function onRemote(dir: string, sha: string): Promise<boolean> {
  return !!(await git(dir, ['branch', '-r', '--contains', sha])).out;
}

/**
 * Take one commit out of a card branch by replaying the commits after it onto its parent.
 * Leaves the branch checked out. False, with the branch as it was, when they no longer apply without it.
 */
export async function dropCommit(dir: string, branch: string, sha: string): Promise<boolean> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to rewrite non-clauto branch ${branch}`);
  const r = await git(dir, ['rebase', '-q', '--onto', `${sha}^`, sha, branch]);
  if (r.code === 0) return true;
  await git(dir, ['rebase', '--abort']);
  return false;
}

/** Undo a commit without rewriting history. Abort our own revert if it conflicts. */
export async function revertCommit(dir: string, sha: string): Promise<void> {
  // Never abort an operation the user had already started.
  for (const state of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']) {
    const path = await ok(dir, ['rev-parse', '--git-path', state]);
    if (existsSync(resolve(dir, path))) throw new Error('A Git operation is already in progress. Finish or abort it first.');
  }
  if ((await dirtyFiles(dir)).length) throw new Error('Commit or stash uncommitted changes before reverting.');
  const parents = (await ok(dir, ['rev-list', '--parents', '-n', '1', sha])).split(/\s+/);
  // A merge is undone relative to the branch it was merged into.
  const result = await git(dir, ['revert', '--no-edit', ...(parents.length > 2 ? ['-m', '1'] : []), sha]);
  if (result.code !== 0) {
    const aborted = await git(dir, ['revert', '--abort']);
    throw new Error(`Could not revert the commit: ${result.err || result.out}${aborted.code !== 0 ? '\nIf Git reports an unfinished revert, resolve it in the repo before retrying.' : '\nThe revert was aborted; the branch is unchanged.'}`);
  }
}

export async function taskBranches(dir: string): Promise<string[]> {
  return (await ok(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/clauto/'])).split('\n').filter(Boolean);
}

/** Commits in `range`, oldest first; with `max`, only the newest `max` of them. */
export async function commits(dir: string, range: string, max?: number): Promise<{ sha: string; subject: string }[]> {
  const out = await ok(dir, ['log', '--reverse', '--format=%h%x09%s', ...(max ? [`--max-count=${max}`] : []), range]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf('\t');
      return { sha: l.slice(0, i), subject: l.slice(i + 1) };
    });
}

export async function changedFiles(dir: string, base: string, ref: string): Promise<{ path: string; added: number | null; removed: number | null }[]> {
  const out = await ok(dir, ['diff', '--numstat', '-z', '--no-renames', `${base}...${ref}`], { raw: true });
  return out
    .split('\0')
    .filter(Boolean)
    .map((l) => {
      const [a, r, ...rest] = l.split('\t');
      return { path: rest.join('\t'), added: a === '-' ? null : Number(a), removed: r === '-' ? null : Number(r) };
    });
}

/** The remote to push to: origin if there is one, else the only remote. */
export async function pushRemote(dir: string): Promise<string | null> {
  const remotes = (await git(dir, ['remote'])).out.split('\n').filter(Boolean);
  return remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : null;
}

export async function refExists(dir: string, ref: string): Promise<boolean> {
  return (await git(dir, ['rev-parse', '--verify', '--quiet', ref])).code === 0;
}

export async function isAncestor(dir: string, a: string, b: string): Promise<boolean> {
  return (await git(dir, ['merge-base', '--is-ancestor', a, b])).code === 0;
}

export async function revParse(dir: string, ref: string): Promise<string> {
  return ok(dir, ['rev-parse', ref]);
}

export { ok as gitOk };

export async function diffStat(dir: string, base: string): Promise<string> {
  const r = await git(dir, ['diff', '--shortstat', `${base}...HEAD`]);
  return r.out;
}

/** Only ever pushes the given clauto/* branch, never with --force. */
export async function pushBranch(dir: string, branch: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to push non-clauto branch ${branch}`);
  await ok(dir, ['push', '-u', 'origin', branch]);
}

/** Words that never make a branch name more telling. */
const FILLER = new Set(
  (
    'a an the and or but nor so to of for in on at by with from into onto over under about as than then that this these those it its ' +
    'is are was were be been being do does did can could should would will may might must shall i we you my our your their ' +
    'when where why how what which who whether if all any some each every more most very just also only not no please make sure'
  ).split(' '),
);

/** "Add a cursor param to the list endpoint" → "add-cursor-param": the first few telling words of a card title. */
export function branchSlug(title: string, maxWords = 3, maxLen = 24): string {
  const words = title
    .toLowerCase()
    .replace(/%%.*?%%/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w));
  let name = '';
  for (const w of words.slice(0, maxWords)) {
    const next = name ? `${name}-${w}` : w;
    if (next.length > maxLen) break;
    name = next;
  }
  return name || words[0]?.slice(0, maxLen) || 'task';
}

/** `clauto/<slug>`, or `-2`, `-3`… after it, so it never reuses a name taken here, on a remote or by an earlier card. */
export async function freeBranch(dir: string, slug: string, taken: Iterable<string>): Promise<string> {
  const used = new Set(taken);
  for (let n = 1; ; n++) {
    const name = `clauto/${slug}${n > 1 ? `-${n}` : ''}`;
    if (used.has(name) || (await branchExists(dir, name))) continue;
    if ((await git(dir, ['for-each-ref', '--count=1', '--format=x', `refs/remotes/*/${name}`])).out) continue;
    return name;
  }
}
