import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Preview, Project } from '../../../shared/types.ts';
import type { Db } from '../db.ts';
import type { Hub } from '../hub.ts';
import { isWin } from '../platform.ts';
import { canonical } from '../paths.ts';
import * as g from './git.ts';

const TAIL = 4000;
/** How long a configured address may take to answer before the app counts as up anyway. */
const URL_WAIT_MS = 3 * 60_000;

interface Live {
  preview: Preview;
  child: ChildProcess | null;
  out: string;
}

/**
 * Try a card before merging it: check its branch out into a checkout of its own (a git
 * worktree in Clauto's data folder) and start the project's run command there. Autopilot
 * and your own checkout never notice. One app per project; trying another card stops it.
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

  /** Start the branch of `card` (or `branch` itself), stopping whatever ran for the project before. */
  async start(p: Project, ref: { branch?: string; cardId?: string }): Promise<Preview> {
    if (!p.runCommand.trim()) throw new Error(`Set a run command for ${p.name} first (project settings → Try it).`);
    let branch = ref.branch?.trim() ?? '';
    const tasks = this.db.sql.prepare(
      `SELECT title, branch, card_id FROM tasks WHERE project_id = ? AND branch IS NOT NULL AND (card_id = ? OR branch = ?) ORDER BY id DESC`,
    ).all(p.id, ref.cardId ?? '', branch) as { title: string; branch: string; card_id: string }[];
    if (!branch) branch = tasks[0]?.branch ?? '';
    if (!branch) throw new Error('Autopilot hasn’t made a branch for that card.');
    if (!branch.startsWith('clauto/')) throw new Error('Only card branches (clauto/*) can be tried.');
    const on = tasks.filter((t) => t.branch === branch).reverse();
    const cards = [...new Set(on.map((t) => t.card_id))];
    const title = [...new Set(on.map((t) => t.title))].join(' + ') || branch;
    if (!(await g.branchExists(p.dir, branch))) throw new Error(`${branch} is gone: it was merged or discarded.`);

    // Let the old app let go of its files before the checkout changes them.
    const old = this.live.get(p.id)?.child;
    this.stop(p.id);
    if (old) {
      await exited(old, 5000);
      this.stop(p.id); // another start may have begun meanwhile
    }
    const gen = (this.gen.get(p.id) ?? 0) + 1;
    this.gen.set(p.id, gen);
    const dir = join(this.root, String(p.id));
    const live: Live = {
      preview: { projectId: p.id, branch, title, cards, sha: null, state: 'preparing', url: null, dir, startedAt: Date.now(), error: null },
      child: null,
      out: '',
    };
    this.live.set(p.id, live);
    this.changed(live);
    void this.boot(p, live, gen);
    return live.preview;
  }

  stop(projectId: number): boolean {
    const l = this.live.get(projectId);
    if (!l) return false;
    this.gen.set(projectId, (this.gen.get(projectId) ?? 0) + 1);
    this.live.delete(projectId);
    if (l.child) killGroup(l.child);
    this.hub.send({ type: 'preview', projectId, preview: null });
    return true;
  }

  stopAll() {
    for (const l of this.live.values()) if (l.child) killGroup(l.child, true);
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

  private async boot(p: Project, l: Live, gen: number) {
    const pid = p.id;
    try {
      l.preview.sha = await checkoutInto(p.dir, l.preview.dir, l.preview.branch);
    } catch (e) {
      if (this.current(pid, gen)) this.fail(l, `Couldn’t check out ${l.preview.branch}: ${(e as Error).message}`);
      return;
    }
    if (!this.current(pid, gen)) return;

    // Clauto's own settings (data folder, port) are for this server, not the app being tried.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUTO_')));
    const child = spawn(p.runCommand, {
      shell: true,
      cwd: l.preview.dir,
      env: { ...env, CLAUTO_PREVIEW: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Its own process group, so stopping it also stops what the shell started.
      detached: !isWin,
    });
    l.child = child;
    if (!this.hooked) {
      // The app goes when Clauto does, instead of holding its port with nobody to stop it.
      this.hooked = true;
      process.once('exit', () => this.stopAll());
    }
    l.preview.state = 'running';
    this.changed(l);

    const wanted = p.runUrl.trim();
    let pending = '';
    const read = (d: Buffer) => {
      const text = stripAnsi(d.toString());
      l.out = (l.out + text).slice(-TAIL);
      if (wanted || l.preview.url) return;
      pending = (pending + text).slice(-2000);
      const url = findUrl(pending);
      if (url) {
        l.preview.url = url;
        this.changed(l);
      }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.on('error', (e) => (l.out += `\n${e.message}`));
    child.on('close', (code) => {
      if (!this.current(pid, gen) || this.live.get(pid) !== l) return;
      l.child = null;
      const tail = l.out.trim().split('\n').slice(-12).join('\n');
      this.fail(l, `The run command exited${code === null ? '' : ` with code ${code}`}.${tail ? `\n\n${tail}` : ''}`);
    });

    // A configured address counts once it answers, so it isn't opened before the app is up.
    if (wanted) {
      const until = Date.now() + URL_WAIT_MS;
      while (this.current(pid, gen) && l.child && Date.now() < until && !(await answers(wanted))) await delay(1000);
      if (this.current(pid, gen) && l.child) {
        l.preview.url = wanted;
        this.changed(l);
      }
    }
  }
}

/**
 * Check `branch` out (detached, so the branch itself can still be merged or deleted) into
 * `dir`, a worktree of `repo`. An existing one is reused, keeping ignored files such as
 * installed dependencies so the next start is quick. Returns the short sha.
 */
export async function checkoutInto(repo: string, dir: string, branch: string): Promise<string> {
  const sha = await g.revParse(repo, `refs/heads/${branch}`);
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
