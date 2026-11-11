import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Preview, Project, RunBranches } from '../../../shared/types.ts';
import type { Db } from '../db.ts';
import type { Hub } from '../hub.ts';
import { isWin, npmEnv } from '../platform.ts';
import { canonical } from '../paths.ts';
import * as g from './git.ts';

const TAIL = 4000;
/** How long a configured address may take to answer before the app counts as up anyway. */
const URL_WAIT_MS = 3 * 60_000;

interface Proc {
  command: string;
  child: ChildProcess | null;
  out: string;
}

interface Live {
  preview: Preview;
  procs: Proc[];
}

/**
 * Run a branch, or try a card before merging it: check the branch out into a checkout of its own
 * (a git worktree in Clauto's data folder) and start the project's run commands there, side by side.
 * Autopilot and your own checkout never notice. One app per project; running another branch stops it.
 */
export class Previewer {
  private live = new Map<number, Live>();
  private gen = new Map<number, number>();
  private hooked = false;
  private db: Db;
  private hub: Hub;
  private root: string;

  constructor(db: Db, hub: Hub, root: string) {
    this.db = db;
    this.hub = hub;
    this.root = root;
  }

  list(): Preview[] {
    return [...this.live.values()].map((l) => l.preview);
  }

  /** What the project's Run menu offers: its base branch first, then the rest, and the card branches with their titles. */
  async branches(p: Project): Promise<RunBranches> {
    const none: RunBranches = { base: null, current: null, branches: [], remote: [], cards: [] };
    if (!p.dir || !existsSync(p.dir) || !(await g.isRepo(p.dir))) return none;
    const [names, local, cardBranches, head, base] = await Promise.all([
      g.branchNames(p.dir),
      g.git(p.dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']).then((r) => new Set(r.out.split('\n').filter(Boolean))),
      g.taskBranches(p.dir).catch(() => [] as string[]),
      g.git(p.dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
      g.resolveBase(p.dir, p.baseBranch).catch(() => null),
    ]);
    // The base branch, then local branches, then those only on a remote, each alphabetical (branchNames sorts).
    const rest = names.filter((b) => b !== base);
    const branches = [...(base ? [base] : []), ...rest.filter((b) => local.has(b)), ...rest.filter((b) => !local.has(b))];
    const titles = new Map<string, string[]>();
    const rows = this.db.sql.prepare(`SELECT branch, title FROM tasks WHERE project_id = ? AND branch LIKE 'clauto/%' ORDER BY id`).all(p.id) as { branch: string; title: string }[];
    for (const r of rows) titles.set(r.branch, [...(titles.get(r.branch) ?? []), r.title]);
    return {
      base,
      current: head.code === 0 && head.out ? head.out : null,
      branches,
      remote: rest.filter((b) => !local.has(b)),
      cards: cardBranches.map((b) => ({ branch: b, title: [...new Set(titles.get(b) ?? [])].join(' + ') || b })),
    };
  }

  /** Start the branch of `card` (or `branch` itself), stopping whatever ran for the project before. */
  async start(p: Project, ref: { branch?: string; cardId?: string }): Promise<Preview> {
    const commands = p.runCommands.map((c) => c.trim()).filter(Boolean);
    if (!commands.length) throw new Error(`Set a run command for ${p.name} first (project settings → Run).`);
    let branch = ref.branch?.trim() ?? '';
    const tasks = this.db.sql.prepare(
      `SELECT title, branch, card_id FROM tasks WHERE project_id = ? AND branch IS NOT NULL AND (card_id = ? OR branch = ?) ORDER BY id DESC`,
    ).all(p.id, ref.cardId ?? '', branch) as { title: string; branch: string; card_id: string }[];
    if (!branch) branch = tasks[0]?.branch ?? '';
    if (!branch) throw new Error('Autopilot hasn’t made a branch for that card.');
    const on = tasks.filter((t) => t.branch === branch).reverse();
    const cards = [...new Set(on.map((t) => t.card_id))];
    const title = [...new Set(on.map((t) => t.title))].join(' + ') || branch;
    const at = await branchRef(p.dir, branch);
    if (!at) throw new Error(branch.startsWith('clauto/') ? `${branch} is gone: it was merged or discarded.` : `${p.name} has no branch ${branch}.`);

    // Let the old app let go of its files before the checkout changes them.
    const old = (this.live.get(p.id)?.procs ?? []).flatMap((pr) => (pr.child ? [pr.child] : []));
    this.stop(p.id);
    if (old.length) {
      await Promise.all(old.map((c) => exited(c, 5000)));
      this.stop(p.id); // another start may have begun meanwhile
    }
    const gen = (this.gen.get(p.id) ?? 0) + 1;
    this.gen.set(p.id, gen);
    const dir = join(this.root, String(p.id));
    const live: Live = {
      preview: { projectId: p.id, branch, title, cards, commands: commands.length, sha: null, state: 'preparing', url: null, dir, startedAt: Date.now(), error: null },
      procs: commands.map((command) => ({ command, child: null, out: '' })),
    };
    this.live.set(p.id, live);
    this.changed(live);
    void this.boot(p, live, gen, at);
    return live.preview;
  }

  stop(projectId: number): boolean {
    const l = this.live.get(projectId);
    if (!l) return false;
    this.gen.set(projectId, (this.gen.get(projectId) ?? 0) + 1);
    this.live.delete(projectId);
    for (const pr of l.procs) if (pr.child) killGroup(pr.child);
    this.hub.send({ type: 'preview', projectId, preview: null });
    return true;
  }

  stopAll() {
    for (const l of this.live.values()) for (const pr of l.procs) if (pr.child) killGroup(pr.child, true);
    this.live.clear();
  }

  private current(projectId: number, gen: number) {
    return this.gen.get(projectId) === gen;
  }

  private changed(l: Live) {
    if (this.live.get(l.preview.projectId) === l) this.hub.send({ type: 'preview', projectId: l.preview.projectId, preview: { ...l.preview } });
  }

  private fail(l: Live, error: string) {
    l.preview.state = l.preview.state === 'preparing' ? 'error' : 'exited';
    l.preview.url = null;
    l.preview.error = error;
    this.changed(l);
    this.hub.send({ type: 'toast', level: 'warn', title: `${l.preview.title} stopped`, body: error.slice(-300) });
  }

  private async boot(p: Project, l: Live, gen: number, ref: string) {
    const pid = p.id;
    try {
      l.preview.sha = await checkoutInto(p.dir, l.preview.dir, ref);
    } catch (e) {
      if (this.current(pid, gen)) this.fail(l, `Couldn’t check out ${l.preview.branch}: ${(e as Error).message}`);
      return;
    }
    if (!this.current(pid, gen)) return;

    l.preview.mode = runMode(p, l.preview.dir);
    this.changed(l);

    if (!this.hooked) {
      // The app goes when Clauto does, instead of holding its port with nobody to stop it.
      this.hooked = true;
      process.once('exit', () => this.stopAll());
    }
    // Clauto's own settings (data folder, port) are for this server, not the app being run.
    const env = npmEnv(Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('CLAUTO_') && k.toUpperCase() !== 'ELECTRON_RUN_AS_NODE')));
    const desktop = l.preview.mode === 'desktop';
    const wanted = desktop ? '' : p.runUrl.trim();
    const several = l.procs.length > 1;
    const mine = () => this.current(pid, gen) && this.live.get(pid) === l;
    let pending = '';
    for (const pr of l.procs) {
      const child = spawn(pr.command, {
        shell: true,
        cwd: l.preview.dir,
        // The project's own environment (its settings) on top of this server's, as the test command gets it.
        env: { ...env, ...p.env, CLAUTO_PREVIEW: '1', FORCE_COLOR: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
        // SW_HIDE can be inherited by a native app launched through the shell.
        windowsHide: !desktop,
        // Its own process group, so stopping it also stops what the shell started.
        detached: !isWin,
      });
      pr.child = child;
      const read = (d: Buffer) => {
        const text = stripAnsi(d.toString());
        pr.out = (pr.out + text).slice(-TAIL);
        if (desktop || wanted || l.preview.url) return;
        pending = (pending + text).slice(-2000);
        const url = findUrl(pending);
        if (url) {
          l.preview.url = url;
          this.changed(l);
        }
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      child.on('error', (e) => (pr.out += `\n${e.message}`));
      child.on('close', (code) => {
        if (!mine() || pr.child !== child) return;
        pr.child = null;
        // A command that finishes cleanly (an install, a `docker compose up -d`) leaves the others running.
        if (code === 0 && l.procs.some((o) => o.child)) return;
        if (code === 0 && several) return this.fail(l, 'All the run commands finished.');
        // One that fails takes the others down with it: half an app is no use to try.
        for (const o of l.procs) {
          if (o.child) killGroup(o.child);
          o.child = null;
        }
        const tail = pr.out.trim().split('\n').slice(-12).join('\n');
        const what = several ? `\`${pr.command}\`` : 'The run command';
        this.fail(l, `${what} exited${code === null ? '' : ` with code ${code}`}.${tail ? `\n\n${tail}` : ''}`);
      });
    }
    l.preview.state = 'running';
    this.changed(l);

    // A configured address counts once it answers, so it isn't opened before the app is up.
    if (wanted) {
      const until = Date.now() + URL_WAIT_MS;
      const up = () => mine() && l.procs.some((pr) => pr.child);
      while (up() && Date.now() < until && !(await answers(wanted))) await delay(1000);
      if (up()) {
        l.preview.url = wanted;
        this.changed(l);
      }
    }
  }
}

/** Inspect the selected checkout, so branch-specific desktop scaffolding is respected. */
export function runMode(p: Pick<Project, 'runMode' | 'runUrl'> & { runCommands?: string[] }, dir: string): 'web' | 'desktop' {
  if (p.runMode === 'desktop' || p.runMode === 'web') return p.runMode;
  // An explicit browser address keeps existing web previews working in mixed projects.
  if (p.runUrl.trim()) return 'web';
  const dirs = new Set([dir]);
  for (const command of p.runCommands ?? []) {
    // Recognize explicit desktop launchers even when wrapped by npm/npx or a shell.
    if (/(?:^|[\s&;|])(?:tauri|electron|electron-vite|electron-forge)(?=$|[\s&;|])/i.test(command)) return 'desktop';
    // Follow literal cd segments without executing user commands. This covers nested apps,
    // including Windows `cd /d "desktop app" && npm run dev` and successive directory changes.
    let cwd = dir;
    for (const match of command.matchAll(/(?:^|&&|;)\s*cd\s+(?:\/d\s+)?(?:"([^"]+)"|'([^']+)'|([^&;|]+))\s*(?=&&|;|$)/gi)) {
      const path = (match[1] ?? match[2] ?? match[3]).trim();
      if (!path || /[$%`]/.test(path)) continue;
      cwd = resolve(cwd, path);
      dirs.add(cwd);
    }
  }
  return [...dirs].some(desktopProject) ? 'desktop' : 'web';
}

function desktopProject(dir: string): boolean {
  if (['tauri.conf.json', 'tauri.conf.json5', 'Tauri.toml'].some((name) => existsSync(join(dir, 'src-tauri', name)))) return true;
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    if (pkg.dependencies?.electron || pkg.devDependencies?.electron || pkg.dependencies?.['@tauri-apps/cli'] || pkg.devDependencies?.['@tauri-apps/cli']) return true;
  } catch {
    // Non-JavaScript projects can choose Desktop explicitly.
  }
  return false;
}

/** The ref to check out for `branch`: the local branch, or else its copy on a remote (origin first). Null when there is neither. */
export async function branchRef(repo: string, branch: string): Promise<string | null> {
  if (!branch || branch.startsWith('-')) return null;
  if (await g.branchExists(repo, branch)) return `refs/heads/${branch}`;
  const remotes = (await g.git(repo, ['remote'])).out.split('\n').filter(Boolean);
  remotes.sort((a, b) => Number(b === 'origin') - Number(a === 'origin'));
  for (const r of remotes) if (await g.refExists(repo, `refs/remotes/${r}/${branch}`)) return `refs/remotes/${r}/${branch}`;
  return null;
}

/**
 * Check `ref` (a full ref name, e.g. refs/heads/main) out into `dir`, a worktree of `repo`: detached,
 * so the branch itself can still be merged or deleted. An existing one is reused, keeping ignored files
 * such as installed dependencies so the next start is quick. Returns the short sha.
 */
export async function checkoutInto(repo: string, dir: string, ref: string): Promise<string> {
  const sha = await g.revParse(repo, `${ref}^{commit}`);
  if (existsSync(join(dir, '.git'))) {
    if (await sameRepo(repo, dir)) {
      const r = await g.git(dir, ['checkout', '-q', '--force', '--detach', sha]);
      if (r.code === 0) {
        await g.git(dir, ['clean', '-fdq']);
        return sha.slice(0, 7);
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
  await g.git(repo, ['worktree', 'prune']);
  mkdirSync(dirname(dir), { recursive: true });
  await g.gitOk(repo, ['worktree', 'add', '-q', '--detach', dir, sha]);
  return sha.slice(0, 7);
}

async function sameRepo(a: string, b: string): Promise<boolean> {
  const common = async (d: string) => {
    const r = await g.git(d, ['rev-parse', '--git-common-dir']);
    if (r.code !== 0) return null;
    const path = canonical(resolve(d, r.out));
    return isWin ? path.toLowerCase() : path;
  };
  const [x, y] = await Promise.all([common(a), common(b)]);
  return !!x && x === y;
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '');
}

/** The first web address a dev server prints ("Local: http://localhost:5173/"), local ones first. */
export function findUrl(text: string): string | null {
  const found = [...text.matchAll(/\bhttps?:\/\/(?:\[[0-9a-f:]*\]|[\w.-]+)(?::\d{2,5})?(?:\/[^\s'"<>`)\]]*)?/gi)].map((m) =>
    m[0].replace(/[.,;:]+$/, '').replace(/^(https?:\/\/)(?:0\.0\.0\.0|\[::\])(?=[:/]|$)/i, '$1localhost'),
  );
  const local = found.find((u) => /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(u) && /:\d+/.test(u.slice(8)));
  return local ?? found.find((u) => /:\d{2,5}(?:\/|$)/.test(u.replace(/^https?:\/\//, ''))) ?? null;
}

async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' });
    return true;
  } catch {
    return false;
  }
}

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function exited(child: ChildProcess, ms: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    child.once('close', () => {
      clearTimeout(t);
      r();
    });
  });
}

/** Stop the shell and everything it started. `sync` for process exit, when nothing async runs any more. */
function killGroup(child: ChildProcess, sync = false) {
  if (!child.pid) return;
  try {
    if (isWin) {
      if (sync) execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
    } else {
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch {
    child.kill();
  }
}
