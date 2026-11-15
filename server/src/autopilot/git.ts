import { execFile } from 'node:child_process';
import path, { resolve } from 'node:path';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { canonical } from '../paths.ts';
import { isWin } from '../platform.ts';
import { chatTag } from './branches.ts';

/** Commit hooks (tests, linters) and network operations can take a while; everything else is quick. */
const SLOW_GIT = new Set(['commit', 'push', 'fetch', 'pull', 'ls-remote']);

export function git(cwd: string, args: string[], opts: { raw?: boolean } = {}): Promise<{ code: number; out: string; err: string }> {
  const slow = SLOW_GIT.has(args.find((a) => !a.startsWith('-')) ?? '');
  return new Promise((resolve) => {
    // Unattended: a credential or host-key prompt must fail the command, not wait for a person who isn't there.
    // Read-only calls (status) never take the index lock, which the AI's own git commands may be holding.
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_OPTIONAL_LOCKS: '0' };
    execFile('git', args, { cwd, env, timeout: slow ? 600_000 : 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0;
      const out = stdout.toString();
      resolve({ code, out: opts.raw ? out : out.trim(), err: stderr.toString().trim() });
    });
  });
}

/** A command as an error names it: each argument short and on one line, so a long commit message doesn't crowd out what git said. */
function brief(args: string[]): string {
  return args
    .map((a) => {
      const line = a.split('\n')[0];
      return line.length > 60 ? `${line.slice(0, 59)}…` : line;
    })
    .join(' ');
}

async function ok(cwd: string, args: string[], opts: { raw?: boolean } = {}): Promise<string> {
  const r = await git(cwd, args, opts);
  if (r.code !== 0) throw new Error(`git ${brief(args)} failed: ${r.err || r.out}`);
  return r.out;
}

/**
 * `git commit` said no: one of the repository's hooks (a linter, tests, a rule for commit messages) refused it,
 * or signing failed. `output` is what it printed, which is what has to be fixed.
 */
export class CommitRefused extends Error {
  output: string;
  constructor(output: string) {
    super(`The repository refused the commit: ${output}`);
    this.output = output;
  }
}

async function commit(dir: string, message: string, temporary = false): Promise<void> {
  // A commit that is only a place to keep work for now (WIP, parked) isn't one for the repo's hooks to judge.
  const r = await git(dir, ['commit', '-q', ...(temporary ? ['--no-verify'] : []), '-m', message]);
  if (r.code !== 0) throw new CommitRefused(r.err || r.out || 'git commit failed without saying why');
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

/** The repo's top folder: `git status` paths are relative to it, which isn't the project folder when that is a subfolder. */
export async function topLevel(dir: string): Promise<string> {
  const out = (await git(dir, ['rev-parse', '--show-toplevel'])).out;
  return canonical(out || dir);
}

/**
 * `files` as git prints paths: relative to `root`, with forward slashes even on Windows
 * (so a board file inside the repo matches its `git status` line). Files outside the root are dropped.
 */
export function relativePaths(root: string, files: (string | null)[], p: Pick<typeof path, 'relative' | 'isAbsolute'> = path): string[] {
  return files
    .filter((f): f is string => !!f)
    .map((f) => p.relative(root, f).replace(/\\/g, '/'))
    .filter((r) => r && !r.startsWith('..') && !p.isAbsolute(r));
}

/** Paths (relative to the repo's top folder) that Clauto edits itself and must never count as the AI's work. */
export async function ownPaths(dir: string, files: (string | null)[]): Promise<string[]> {
  return relativePaths(await topLevel(dir), files.map((f) => (f ? canonical(f) : f)));
}

export async function dirtyFiles(dir: string, ignore: string[] = []): Promise<string[]> {
  // Raw output: porcelain lines start with a status column that may be a space.
  const out = await ok(dir, ['status', '--porcelain', '-z', '--untracked-files=all'], { raw: true });
  const fold = (f: string) => (isWin ? f.toLowerCase() : f);
  const skip = new Set(ignore.map(fold));
  const entries = out.split('\0').filter(Boolean);
  const files: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const [x, y] = entries[i];
    files.push(entries[i].slice(3));
    // A rename or copy is followed by its origin as an entry of its own, without a status.
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++;
  }
  return files.filter((f) => f && !skip.has(fold(f)));
}

export async function currentBranch(dir: string): Promise<string> {
  return ok(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

/** Read before aborting a failed rebase: Git keeps the actual conflicting paths in the index. */
export async function unmergedFiles(dir: string): Promise<string[]> {
  return (await ok(dir, ['diff', '--name-only', '--diff-filter=U', '-z'], { raw: true })).split('\0').filter(Boolean);
}

/** A user may be resolving a conflict even when the working tree is clean. */
export async function gitOperation(dir: string): Promise<string | null> {
  for (const [state, operation] of [
    ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'],
    ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['sequencer', 'sequencer'],
  ]) {
    const file = await ok(dir, ['rev-parse', '--git-path', state]);
    if (existsSync(resolve(dir, file))) return operation;
  }
  return null;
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

/** Start a new branch at the checked-out commit and move onto it, keeping the working tree as it is. */
export async function forkBranch(dir: string, name: string) {
  if (!name.startsWith('clauto/')) throw new Error(`refusing to create non-clauto branch ${name}`);
  await ok(dir, ['checkout', '-b', name]);
}

export async function checkout(dir: string, branch: string) {
  await ok(dir, ['checkout', branch]);
}

/** README files (README, README.md, docs/readme.txt…), which card work must never change. */
export function isProtected(file: string): boolean {
  return /^readme(\.[^/]*)?$/i.test(file.replace(/\\/g, '/').split('/').pop() ?? '');
}

/**
 * Undo whatever the AI did to README files in the working tree and index: an edited or deleted one comes
 * back as HEAD has it, a new one is removed. `exclude` (Clauto's own files) is left alone. Returns the paths it undid.
 */
export async function restoreProtected(dir: string, exclude: string[] = []): Promise<string[]> {
  dir = await topLevel(dir);
  const fold = (f: string) => (isWin ? f.toLowerCase() : f);
  const skip = new Set(exclude.map(fold));
  const entries = (await ok(dir, ['status', '--porcelain', '-z', '--untracked-files=all'], { raw: true })).split('\0').filter(Boolean);
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const [x, y] = entries[i];
    paths.push(entries[i].slice(3));
    // A rename's origin follows it: a README renamed away has to come back too.
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') paths.push(entries[++i] ?? '');
  }
  const undone: string[] = [];
  for (const f of new Set(paths.filter((f) => f && isProtected(f) && !skip.has(fold(f))))) {
    if ((await git(dir, ['cat-file', '-e', `HEAD:${f}`])).code === 0) await ok(dir, ['--literal-pathspecs', 'checkout', 'HEAD', '--', f]);
    else {
      await git(dir, ['--literal-pathspecs', 'rm', '-q', '--cached', '-f', '--', f]);
      rmSync(resolve(dir, f), { force: true });
    }
    undone.push(f);
  }
  return undone;
}

/** Commit everything except Clauto's own files. Returns the short sha, or null if there was nothing to commit. */
export async function commitAll(dir: string, message: string, exclude: string[], temporary = false): Promise<string | null> {
  // From the repo's top folder, where the excluded paths (relative to it) mean what they say.
  dir = await topLevel(dir);
  await restoreProtected(dir, exclude);
  await ok(dir, ['add', '-A']);
  for (const f of exclude) await git(dir, ['--literal-pathspecs', 'reset', '-q', '--', f]);
  const staged = await git(dir, ['diff', '--cached', '--quiet']);
  if (staged.code === 0) return null;
  await commit(dir, cleanMessage(message), temporary);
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
 * Returns the short shas, oldest first, and the README files whose changes were undone instead of committed.
 */
export async function commitPlan(dir: string, plan: PlannedCommit[], fallback: string, trailer: string, exclude: string[]): Promise<{ shas: string[]; undone: string[] }> {
  // Start from an empty index; only what each commit claims is staged. Paths are relative to the repo's top folder.
  dir = await topLevel(dir);
  await ok(dir, ['reset', '-q']);
  const undone = await restoreProtected(dir, exclude);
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
    // Reported as changed but with nothing git can stage (a submodule with untracked files in it, say): no commit to make.
    if ((await git(dir, ['diff', '--cached', '--quiet'])).code === 0) continue;
    await commit(dir, withTrailer(groups[i].message));
    shas.push(await ok(dir, ['rev-parse', '--short', 'HEAD']));
  }
  const rest = await commitAll(dir, withTrailer(fallback), exclude);
  if (rest) shas.push(rest);
  return { shas, undone };
}

function normPath(p: string): string {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

const AI_NAME = /claude|anthropic/i;
const CO_AUTHOR = /^\s*co-authored-by:/i;
/** Any co-author line, and the signature lines an AI tool adds: "🤖 …Claude…", "Generated with/by [Claude Code]", "Signed-off-by: Claude". */
const isAttribution = (line: string) =>
  CO_AUTHOR.test(line) || (AI_NAME.test(line) && /^\s*(🤖|generated (with|by) \[?(claude|anthropic)|signed-off-by:)/i.test(line));

/**
 * Commits are the user's own work: drop any co-author or "generated with" lines
 * an AI may have written, and keep the subject to one short line. The subject says
 * what the commit does, so it only goes when it is a co-author line.
 */
export function cleanMessage(message: string): string {
  const lines = message
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l, i) => (i === 0 ? !CO_AUTHOR.test(l) : !isAttribution(l)));
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const [subject, ...body] = text.split('\n');
  const short = subject.length > 72 ? subject.slice(0, 72).replace(/\s+\S*$/, '') || subject.slice(0, 72) : subject;
  return [short, ...body].join('\n').trim() || 'Update';
}

/** Card title as a commit subject. */
export function subjectFrom(title: string): string {
  return chatTag(title).text.replace(/%%.*?%%/g, '').replace(/\s+/g, ' ').trim() || 'Update';
}

const WIP_PREFIX = 'clauto(wip):';
/** The line that tells a commit made while a task waits (see parkMessage) from a blocked round's WIP commit. */
const PARKED = /^Parked: /m;

/** A blocked round's partial work, committed on the task branch so the checkout stays clean. */
export function wipMessage(title: string, reason: string, cardId?: string): string {
  return `${WIP_PREFIX} ${subjectFrom(title)}\n\nBlocked: ${reason}${cardId ? `\n\nCard: ${cardId}` : ''}`;
}

/** What a skipped card's partial work is kept as on its branch, until the card is taken up again. */
export function skipMessage(title: string, cardId: string): string {
  return `${WIP_PREFIX} ${subjectFrom(title)}\n\nSkipped by the user.\n\nCard: ${cardId}`;
}

/**
 * The AI's uncommitted edits while its task waits (paused, rate limited, outside active hours…): committed
 * on the task branch so the user's checkout can go back to the base branch. resume() takes the commit apart again.
 * It shares the WIP prefix, so an unfinished card's branch shows it as work in progress too.
 */
export function parkMessage(title: string, reason: string, cardId: string): string {
  return `${WIP_PREFIX} ${subjectFrom(title)}\n\nParked: ${reason}\n\nCard: ${cardId}`;
}

/** Is the commit at HEAD a park commit that nothing else depends on (not on the base branch or a remote)? */
export async function parkedAtTip(dir: string, base: string | null): Promise<boolean> {
  const r = await git(dir, ['log', '-1', '--format=%B']);
  if (r.code !== 0 || !r.out.startsWith(WIP_PREFIX) || !PARKED.test(r.out)) return false;
  return !(await isShared(dir, base));
}

/** Take the park commit off the tip, leaving its changes in the working tree exactly as the AI left them (unstaged). */
export async function unpark(dir: string, base: string | null): Promise<boolean> {
  if (!(await parkedAtTip(dir, base))) return false;
  await ok(dir, ['reset', '-q', '--mixed', 'HEAD~1']);
  return true;
}

/** HEAD can't be rewritten: it is already on the base branch, or on a remote. */
async function isShared(dir: string, base: string | null): Promise<boolean> {
  if (base && (await git(dir, ['merge-base', '--is-ancestor', 'HEAD', base])).code === 0) return true;
  return !!(await git(dir, ['branch', '-r', '--contains', 'HEAD'])).out;
}

/**
 * Undo the work-in-progress commits a blocked round (or a pause) left at the tip of the branch
 * (keeping their changes in the working tree), so the finished card lands as clean
 * commits. Commits already on a remote are never rewritten.
 */
export async function unwindWip(dir: string, base: string): Promise<number> {
  let n = 0;
  for (;;) {
    const subject = (await git(dir, ['log', '-1', '--format=%s'])).out;
    if (!subject.startsWith(WIP_PREFIX)) return n;
    if (await isShared(dir, base)) return n;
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

/**
 * Delete a card branch whose commits are all on `into`. Unlike `git branch -d`, this doesn't ask the branch's
 * upstream: a branch Clauto pushed and then replayed onto the base branch is merged, whatever its old remote copy holds.
 */
export async function deleteMergedBranch(dir: string, branch: string, into: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to delete non-clauto branch ${branch}`);
  if (!(await isAncestor(dir, branch, into))) throw new Error(`${branch} has work that is not on ${into}`);
  await ok(dir, ['branch', '-q', '-D', branch]);
}

/** The remotes that hold a copy of `branch`, by what was last fetched or pushed. */
export async function remoteCopies(dir: string, branch: string): Promise<string[]> {
  const refs = new Set((await ok(dir, ['for-each-ref', '--format=%(refname)', 'refs/remotes/'])).split('\n'));
  return (await ok(dir, ['remote'])).split('\n').filter((remote) => remote && refs.has(`refs/remotes/${remote}/${branch}`));
}

/** Delete a discarded card branch, including copies Clauto pushed to a remote. */
export async function discardBranch(dir: string, branch: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to delete non-clauto branch ${branch}`);
  // Remote failure must leave the local branch and card available for another discard attempt.
  for (const remote of await remoteCopies(dir, branch)) await deleteRemoteCopy(dir, remote, branch);
  await ok(dir, ['branch', '-q', '-D', branch]);
}

/** Delete a card branch's copy on `remote`; one that is already gone there only loses its stale tracking ref. */
export async function deleteRemoteCopy(dir: string, remote: string, branch: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to delete non-clauto branch ${branch}`);
  const ref = `refs/heads/${branch}`;
  const found = await git(dir, ['ls-remote', '--exit-code', '--heads', remote, ref]);
  if (found.code === 2) {
    // Already deleted elsewhere: remove the stale tracking ref as well.
    await ok(dir, ['update-ref', '-d', `refs/remotes/${remote}/${branch}`]);
  } else if (found.code !== 0) {
    throw new Error(`Could not check ${remote}/${branch}: ${found.err || found.out}`);
  } else {
    await ok(dir, ['push', remote, '--delete', ref]);
  }
}

/** A remote branch already holds `sha`. */
export async function onRemote(dir: string, sha: string): Promise<boolean> {
  return !!(await git(dir, ['branch', '-r', '--contains', sha])).out;
}

/**
 * Before `git rebase`: Clauto's own uncommitted edits to a tracked file (a board kept inside the repo, which it
 * rewrites on every card move) are set aside for the rebase and put back after it, or when it is aborted.
 * Without this git refuses to rebase at all.
 */
export const AUTOSTASH = ['-c', 'rebase.autoStash=true'];

/**
 * Take one commit out of a card branch by replaying the commits after it onto its parent.
 * Leaves the branch checked out. False, with the branch as it was, when they no longer apply without it.
 */
export async function dropCommit(dir: string, branch: string, sha: string): Promise<boolean> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to rewrite non-clauto branch ${branch}`);
  const r = await git(dir, [...AUTOSTASH, 'rebase', '-q', '--onto', `${sha}^`, sha, branch]);
  if (r.code === 0) return true;
  await git(dir, ['rebase', '--abort']);
  return false;
}

/**
 * Change the message of one commit on a card branch. The commit is rewritten and the ones after it are replayed
 * on it unchanged; its `Card:` trailer is kept. Leaves the branch checked out. Throws, with the branch as it
 * was, when git refuses (a hook that judges commit messages, say).
 */
export async function rewordCommit(dir: string, branch: string, sha: string, message: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to rewrite non-clauto branch ${branch}`);
  const text = message.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('A commit needs a message.');
  const full = await ok(dir, ['rev-parse', '--verify', `${sha}^{commit}`]);
  const old = await ok(dir, ['log', '-1', '--format=%B', full]);
  const trailer = old.split('\n').find((l) => /^Card: \S+$/.test(l.trim()));
  const next = trailer && !text.split('\n').some((l) => l.trim() === trailer.trim()) ? `${text}\n\n${trailer.trim()}` : text;
  await ok(dir, ['checkout', '-q', '--detach', full]);
  try {
    const r = await git(dir, ['commit', '-q', '--amend', '--allow-empty', '-m', next]);
    if (r.code !== 0) throw new CommitRefused(r.err || r.out || 'git commit failed without saying why');
    const amended = await ok(dir, ['rev-parse', 'HEAD']);
    const replay = await git(dir, [...AUTOSTASH, 'rebase', '-q', '--onto', amended, full, branch]);
    if (replay.code !== 0) {
      await git(dir, ['rebase', '--abort']);
      throw new Error(`git could not replay the commits after it: ${replay.err || replay.out}`);
    }
  } finally {
    if ((await currentBranch(dir).catch(() => '')) !== branch) await git(dir, ['checkout', '-q', branch]);
  }
}

/** Undo a commit without rewriting history. Abort our own revert if it conflicts. */
export async function revertCommit(dir: string, sha: string, ignore: string[] = []): Promise<void> {
  // Never abort an operation the user had already started.
  if (await gitOperation(dir)) throw new Error('A Git operation is already in progress. Finish or abort it first.');
  // `ignore`: Clauto's own files (a board inside the repo), whose uncommitted card moves are not the user's work in progress.
  if ((await dirtyFiles(dir, ignore)).length) throw new Error('Commit or stash uncommitted changes before reverting.');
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

/** Where the checkout is, to come back to later: its branch, or the commit itself when HEAD is detached. */
export async function position(dir: string): Promise<string> {
  const branch = await currentBranch(dir);
  return branch === 'HEAD' ? revParse(dir, 'HEAD') : branch;
}

/** Go back to where position() said the checkout was, if that is still there. Never throws: where the repo is left is told by its state. */
export async function goBack(dir: string, to: string | null): Promise<void> {
  if (!to) return;
  try {
    if ((await position(dir)) === to) return;
    const there = /^[0-9a-f]{40}$/.test(to) ? await refExists(dir, `${to}^{commit}`) : await branchExists(dir, to);
    if (there) await git(dir, ['checkout', '-q', to]);
  } catch {
    // the repo stays where it is
  }
}

/**
 * Move the checked-out branch back to `ref` and drop whatever changed in the working tree since, except `keep`:
 * Clauto's own files (a board inside the repo) stay as they are on disk, tracked or not.
 */
export async function resetKeeping(dir: string, ref: string, keep: string[]): Promise<void> {
  const root = await topLevel(dir);
  const saved: [string, Buffer][] = [];
  for (const f of keep) {
    try {
      saved.push([resolve(root, f), readFileSync(resolve(root, f))]);
    } catch {
      // not there: nothing to keep
    }
  }
  await ok(root, ['reset', '-q', '--hard', ref]);
  for (const [file, data] of saved) {
    let now: Buffer | null = null;
    try {
      now = readFileSync(file);
    } catch {
      // the reset removed it
    }
    if (!now || !now.equals(data)) writeFileSync(file, data);
  }
}

/** Files git doesn't track and isn't told to ignore, relative to the repo's top folder. */
export async function untrackedFiles(dir: string): Promise<string[]> {
  const root = await topLevel(dir);
  return (await ok(root, ['ls-files', '--others', '--exclude-standard', '-z'], { raw: true })).split('\0').filter(Boolean);
}

/** One file's changes on `ref` since it left `base`, as a unified diff; cut off after `max` characters. */
export async function fileDiff(dir: string, base: string, ref: string, file: string, max = 200_000): Promise<{ diff: string; truncated: boolean }> {
  const root = await topLevel(dir);
  const out = await ok(root, ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '-M', `${base}...${ref}`, '--', file], { raw: true });
  return out.length > max ? { diff: out.slice(0, max), truncated: true } : { diff: out, truncated: false };
}

/** A commit's full message. */
export async function commitMessage(dir: string, sha: string): Promise<string> {
  return ok(dir, ['log', '-1', '--format=%B', `${sha}^{commit}`]);
}

export { ok as gitOk };

export async function diffStat(dir: string, base: string): Promise<string> {
  const r = await git(dir, ['diff', '--shortstat', `${base}...HEAD`]);
  return r.out;
}

/** Only ever pushes the given clauto/* branch, never with --force. */
export async function pushBranch(dir: string, branch: string): Promise<void> {
  if (!branch.startsWith('clauto/')) throw new Error(`refusing to push non-clauto branch ${branch}`);
  const remote = await pushRemote(dir);
  if (!remote) throw new Error('no remote to push to');
  await ok(dir, ['push', '-u', remote, branch]);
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
