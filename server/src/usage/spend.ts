import { open, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { price } from './estimator.ts';

/** How far back spend is kept: a week's limit plus a day of slack. */
const KEEP_MS = 8 * 24 * 3600_000;
/** Files are read in pieces this big, so a long transcript never sits in memory whole. */
const CHUNK = 4 << 20;

/**
 * Cache reads relative to the model's input price. Most models charge 0.1×; Opus 5.5 ($0.20 on $4)
 * and Fable 5.1 ($0.25 on $10) charge less. First match wins.
 */
const CACHE_READ: [RegExp, number][] = [
  [/opus-5-5/, 0.05],
  [/(fable|mythos)-5-1/, 0.025],
];
/** Fast mode bills twice the standard price. */
const FAST = 2;

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  speed?: string;
}

/** A message's cost in units (USD at list price), priced the way a run's `total_cost_usd` is. */
export function messageUnits(model: string, u: Usage): number {
  const m = model.toLowerCase();
  const read = CACHE_READ.find(([re]) => re.test(m))?.[1] ?? 0.1;
  const c = u.cache_creation;
  // Without the breakdown, writes are the default 5-minute kind.
  const w1h = c?.ephemeral_1h_input_tokens ?? 0;
  const w5m = c ? (c.ephemeral_5m_input_tokens ?? 0) : (u.cache_creation_input_tokens ?? 0);
  const tokens = (u.input_tokens ?? 0) + 5 * (u.output_tokens ?? 0) + read * (u.cache_read_input_tokens ?? 0) + 1.25 * w5m + 2 * w1h;
  return (price(m) * tokens * (u.speed === 'fast' ? FAST : 1)) / 1e6;
}

interface Entry {
  t: number;
  units: number;
}

/**
 * Everything Claude Code spent on this machine, read from its own transcripts
 * (`~/.claude/projects/**.jsonl`): Clauto's runs, the user's own sessions and their subagents.
 * The plan limits move with all of that, so comparing them with Clauto's runs alone would
 * blame the user's own sessions on Clauto. Files are read incrementally: only what was
 * appended since the last look.
 */
export class LocalSpend {
  private dir: string;
  private now: () => number;
  /** Bytes already read per file. */
  private read = new Map<string, number>();
  /** A message is written once per content block; each copy carries the usage so far, so the largest counts. */
  private byKey = new Map<string, Entry>();
  private entries: Entry[] = [];
  private scanning: Promise<void> | null = null;

  constructor(dir = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects'), now: () => number = Date.now) {
    this.dir = dir;
    this.now = now;
  }

  /** Whether there are transcripts to read: Claude Code runs on this machine under this user. */
  get available(): boolean {
    return existsSync(this.dir);
  }

  /** Read whatever was written since the last call. Concurrent callers share one scan. */
  refresh(): Promise<void> {
    this.scanning ??= this.scan().finally(() => (this.scanning = null));
    return this.scanning;
  }

  /** Units spent after `from`, up to and including `to`. */
  between(from: number, to: number): number {
    let s = 0;
    for (const e of this.entries) if (e.t > from && e.t <= to) s += e.units;
    return s;
  }

  private async scan() {
    const cutoff = this.now() - KEEP_MS;
    for await (const file of walk(this.dir)) {
      try {
        const st = await stat(file);
        const done = this.read.get(file) ?? 0;
        if (st.size < done) this.read.set(file, 0);
        else if (st.size === done || (!this.read.has(file) && st.mtimeMs < cutoff)) continue;
        await this.readFile(file, st.size, cutoff);
      } catch {
        // A transcript removed or locked mid-scan is picked up again next time.
      }
    }
    this.entries = this.entries.filter((e) => e.t >= cutoff);
    for (const [k, e] of this.byKey) if (e.t < cutoff) this.byKey.delete(k);
  }

  private async readFile(file: string, size: number, cutoff: number) {
    const fh = await open(file, 'r');
    try {
      let pos = this.read.get(file) ?? 0;
      let rest = Buffer.alloc(0);
      while (pos < size) {
        const chunk = Buffer.alloc(Math.min(CHUNK, size - pos));
        const { bytesRead } = await fh.read(chunk, 0, chunk.length, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        // Split on bytes, so a character cut in two by the chunk boundary is decoded whole.
        const buf = Buffer.concat([rest, chunk.subarray(0, bytesRead)]);
        const end = buf.lastIndexOf(0x0a);
        // A line still being written is left for next time.
        rest = end < 0 ? buf : buf.subarray(end + 1);
        if (end >= 0) for (const line of buf.subarray(0, end).toString('utf8').split('\n')) this.line(line, cutoff);
      }
      this.read.set(file, pos - rest.length);
    } finally {
      await fh.close();
    }
  }

  private line(line: string, cutoff: number) {
    if (!line.includes('"assistant"') || !line.includes('"usage"')) return;
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      return;
    }
    const m = d?.message;
    if (d?.type !== 'assistant' || !m?.usage || typeof m.model !== 'string' || m.model.startsWith('<')) return;
    const t = Date.parse(d.timestamp);
    if (!(t >= cutoff)) return;
    const units = messageUnits(m.model, m.usage);
    const key = `${m.id ?? d.uuid}:${d.requestId ?? ''}`;
    const seen = this.byKey.get(key);
    if (seen) {
      seen.units = Math.max(seen.units, units);
      return;
    }
    const e = { t, units };
    this.byKey.set(key, e);
    this.entries.push(e);
  }
}

async function* walk(dir: string): AsyncGenerator<string> {
  let list;
  try {
    list = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of list) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.jsonl')) yield p;
  }
}
