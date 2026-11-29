// The in-app terminal's shells. Each one runs on a pseudo-terminal through pty_helper.py and keeps its screen in a
// headless xterm on the server, so a phone that slept, lost its connection or reloaded the page gets the same
// screen back. Shells live in this process: they end when Clauto stops, or after an hour with nobody watching.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Writable } from 'node:stream';
import headless from '@xterm/headless';
import serializeAddon from '@xterm/addon-serialize/lib/addon-serialize.js';
import { isDir } from '../paths.ts';
import { which } from '../platform.ts';
import type { TerminalSession } from '../../../shared/types.ts';

// The addon's typings import the browser package's, which bring the DOM's types into the server's. Load its
// CommonJS build, which has no typings (see addon-serialize.d.ts), and describe the part used here. A plain import
// rather than require(), so the desktop app's bundle (app/build.mjs) takes the addon in.
interface Serializer {
  serialize(o?: { scrollback?: number }): string;
  activate(terminal: unknown): void;
  dispose(): void;
}
const { SerializeAddon } = serializeAddon as { SerializeAddon: new () => Serializer };

const HELPER = join(dirname(fileURLToPath(import.meta.url)), 'pty_helper.py');
/** Lines kept above the screen, on the server and in a reconnecting browser. */
export const SCROLLBACK = 3000;
/** A shell nobody has watched for this long is ended. */
export const DETACHED_MS = 60 * 60_000;
/** At most this many shells at once, across every project. */
export const MAX_SESSIONS = 6;
/** Output is gathered for this long before it goes out, so a busy program sends a few events a second, not thousands. */
const FLUSH_MS = 12;

export const clampCols = (n: unknown) => Math.max(10, Math.min(500, Math.floor(Number(n)) || 80));
export const clampRows = (n: unknown) => Math.max(4, Math.min(300, Math.floor(Number(n)) || 24));

/** Why the in-app terminal can't run here, or null when it can. */
export function unsupported(): string | null {
  if (process.platform === 'win32') return 'The in-app terminal runs on Linux and macOS. On Windows, use the button on this computer.';
  if (!which('python3')) return 'The in-app terminal needs python3 on this computer, which it uses to run the shell.';
  return null;
}

/** The user's login shell, and the flag that makes it read their profile like a new terminal window would. */
export function loginShell(): string[] {
  let shell = process.env.SHELL || '';
  try {
    shell ||= userInfo().shell ?? '';
  } catch {
    // no passwd entry
  }
  shell ||= '/bin/sh';
  return ['bash', 'zsh', 'fish', 'sh', 'dash', 'ksh', 'mksh', 'tcsh'].includes(basename(shell)) ? [shell, '-l'] : [shell];
}

/** The shell's environment: the server's, minus what belongs to the service, plus what a terminal advertises. */
export function shellEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Clauto', CLAUTO_TERMINAL: '1' };
  // The service runs Clauto with NODE_ENV=production; in a shell it would make npm skip dev dependencies.
  delete env.NODE_ENV;
  for (const k of ['TMUX', 'TMUX_PANE', 'STY', 'VTE_VERSION', 'WINDOWID', 'TERM_SESSION_ID', 'ITERM_SESSION_ID', 'KONSOLE_VERSION']) delete env[k];
  return env;
}

export interface Viewer {
  /** Everything the shell printed before this viewer arrived, as one string that redraws the screen. */
  snapshot(screen: string, cols: number, rows: number): void;
  output(data: string): void;
  exit(code: number | null): void;
}

export type SessionInfo = TerminalSession;

interface Attached {
  viewer: Viewer;
  /** Output that arrived while the snapshot was being taken. Null once the viewer is live. */
  pending: string[] | null;
}

export interface SpawnPty {
  (o: { cols: number; rows: number; argv: string[]; cwd: string; env: NodeJS.ProcessEnv }): ChildProcess;
}

const spawnHelper: SpawnPty = ({ cols, rows, argv, cwd, env }) =>
  spawn('python3', ['-I', HELPER, String(cols), String(rows), ...argv], { cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], detached: false });

export class TermSession {
  readonly id = randomBytes(12).toString('base64url');
  readonly projectId: number;
  readonly dir: string;
  readonly startedAt = Date.now();
  readonly openedBy: string;
  cols: number;
  rows: number;
  lastInputAt: number | null = null;
  exitCode: number | null | undefined = undefined;
  /** Called once the shell has exited and every viewer was told. */
  onEnd: (() => void) | null = null;

  private child: ChildProcess;
  private term: InstanceType<typeof headless.Terminal>;
  private serializer: Serializer;
  private decoder = new TextDecoder('utf-8');
  private viewers = new Set<Attached>();
  private outBuf = '';
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private detachedTimer: ReturnType<typeof setTimeout> | null = null;
  private detachedMs: number;

  constructor(o: { projectId: number; dir: string; cols: number; rows: number; openedBy: string; spawnPty?: SpawnPty; argv?: string[]; detachedMs?: number }) {
    if (!isDir(o.dir)) throw new Error('Project directory does not exist or is not a folder');
    this.projectId = o.projectId;
    this.dir = resolve(o.dir);
    this.cols = clampCols(o.cols);
    this.rows = clampRows(o.rows);
    this.openedBy = o.openedBy;
    this.detachedMs = o.detachedMs ?? DETACHED_MS;
    this.term = new headless.Terminal({ cols: this.cols, rows: this.rows, scrollback: SCROLLBACK, allowProposedApi: true });
    this.serializer = new SerializeAddon();
    this.term.loadAddon(this.serializer as never);
    this.child = (o.spawnPty ?? spawnHelper)({ cols: this.cols, rows: this.rows, argv: o.argv ?? loginShell(), cwd: this.dir, env: shellEnv() });
    this.child.stdout!.on('data', (d: Buffer) => this.received(this.decoder.decode(d, { stream: true })));
    // The helper only writes here when it can't start the shell at all; show it on the screen.
    this.child.stderr!.on('data', (d: Buffer) => this.received(d.toString().replace(/\r?\n/g, '\r\n')));
    for (const s of [this.child.stdin, this.child.stdio[3]] as (Writable | null)[]) s?.on('error', () => {});
    this.child.once('error', (e) => {
      this.received(`\r\n\x1b[31mclauto: could not start the terminal: ${e.message}\x1b[0m\r\n`);
      this.ended(null);
    });
    this.child.once('exit', (code, signal) => this.ended(code ?? (signal ? 128 + (constants.signals[signal] ?? 0) : null)));
    this.armDetached();
  }

  get exited() {
    return this.exitCode !== undefined;
  }

  info(): SessionInfo {
    return {
      id: this.id,
      projectId: this.projectId,
      dir: this.dir,
      cols: this.cols,
      rows: this.rows,
      startedAt: this.startedAt,
      lastInputAt: this.lastInputAt,
      viewers: this.viewers.size,
      openedBy: this.openedBy,
      exited: this.exited,
    };
  }

  /** Keystrokes and pastes, exactly as the browser's terminal produced them. */
  write(data: string) {
    if (this.exited || !data) return;
    this.lastInputAt = Date.now();
    this.child.stdin?.write(data);
  }

  resize(cols: number, rows: number) {
    const c = clampCols(cols);
    const r = clampRows(rows);
    if (this.exited || (c === this.cols && r === this.rows)) return;
    this.cols = c;
    this.rows = r;
    // Output already queued was drawn for the old size: let the copy catch up before it reflows.
    this.flush();
    this.term.resize(c, r);
    (this.child.stdio[3] as Writable | null)?.write(`R ${c} ${r}\n`);
  }

  /**
   * Start showing this session to a viewer. It gets the screen as it is now, then everything that follows.
   * Returns the function that detaches it.
   */
  attach(viewer: Viewer): () => void {
    const a: Attached = { viewer, pending: [] };
    this.viewers.add(a);
    this.disarmDetached();
    // Send what is buffered first: the snapshot must not include output this viewer would then get again.
    this.flush();
    // The copy parses writes in order and calls back right after this marker, before anything written later,
    // so the snapshot is the screen at exactly this point and `pending` holds everything after it.
    this.term.write('', () => {
      if (!this.viewers.has(a)) return;
      viewer.snapshot(this.serializer.serialize({ scrollback: SCROLLBACK }), this.cols, this.rows);
      for (const chunk of a.pending ?? []) viewer.output(chunk);
      a.pending = null;
      if (this.exited) viewer.exit(this.exitCode ?? null);
    });
    return () => this.detach(a);
  }

  /** End the shell, as closing its window would. */
  close() {
    if (this.exited) return;
    this.child.stdin?.end();
    // A shell that ignores the hangup (or a stuck helper) is stopped for good after a moment.
    const t = setTimeout(() => {
      if (!this.exited) this.child.kill('SIGKILL');
    }, 3000);
    t.unref();
  }

  private detach(a: Attached) {
    if (!this.viewers.delete(a)) return;
    if (!this.viewers.size) this.armDetached();
  }

  private received(text: string) {
    if (!text) return;
    this.outBuf += text;
    this.flushTimer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  private flush() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const data = this.outBuf;
    if (!data) return;
    this.outBuf = '';
    this.term.write(data);
    for (const a of this.viewers) {
      if (a.pending) a.pending.push(data);
      else a.viewer.output(data);
    }
  }

  private ended(code: number | null) {
    if (this.exited) return;
    this.received(this.decoder.decode());
    this.flush();
    this.exitCode = code;
    this.disarmDetached();
    // Viewers still waiting for their snapshot are told in the snapshot callback.
    this.term.write('', () => {
      for (const a of this.viewers) if (!a.pending) a.viewer.exit(code);
      this.onEnd?.();
    });
  }

  private armDetached() {
    this.disarmDetached();
    this.detachedTimer = setTimeout(() => this.close(), this.detachedMs);
    this.detachedTimer.unref();
  }

  private disarmDetached() {
    if (this.detachedTimer) clearTimeout(this.detachedTimer);
    this.detachedTimer = null;
  }

  dispose() {
    this.disarmDetached();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.close();
    this.term.dispose();
  }
}

/** Every open shell, at most one per project: opening a project's terminal again shows the one already running. */
export class TermSessions {
  private sessions = new Map<string, TermSession>();
  private spawnPty: SpawnPty | undefined;
  private detachedMs: number | undefined;
  /** Something changed that a list of sessions shows. */
  onChange: (() => void) | null = null;

  constructor(o: { spawnPty?: SpawnPty; detachedMs?: number } = {}) {
    this.spawnPty = o.spawnPty;
    this.detachedMs = o.detachedMs;
  }

  get(id: string): TermSession | undefined {
    return this.sessions.get(id);
  }

  forProject(projectId: number): TermSession | undefined {
    return [...this.sessions.values()].find((s) => s.projectId === projectId && !s.exited);
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => s.info()).sort((a, b) => a.startedAt - b.startedAt);
  }

  /** The project's running shell, or a new one. `created` says which. */
  open(o: { projectId: number; dir: string; cols: number; rows: number; openedBy: string }): { session: TermSession; created: boolean } {
    const running = this.forProject(o.projectId);
    if (running) return { session: running, created: false };
    if ([...this.sessions.values()].filter((s) => !s.exited).length >= MAX_SESSIONS) {
      throw new Error(`${MAX_SESSIONS} terminals are open already. End one in Settings → Access first.`);
    }
    const session = new TermSession({ ...o, spawnPty: this.spawnPty, detachedMs: this.detachedMs });
    this.sessions.set(session.id, session);
    session.onEnd = () => {
      // Kept for a minute after it ends, so a viewer that reconnects learns how it ended instead of "not found".
      const t = setTimeout(() => {
        this.sessions.delete(session.id);
        session.dispose();
        this.onChange?.();
      }, 60_000);
      t.unref();
      this.onChange?.();
    };
    this.onChange?.();
    return { session, created: true };
  }

  closeAll() {
    for (const s of this.sessions.values()) s.dispose();
    this.sessions.clear();
  }
}
