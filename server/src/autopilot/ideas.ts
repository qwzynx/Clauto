import type { Choice, Project, Provider, Rung } from '../../../shared/types.ts';
import type { Ctx, Outcome, TaskRunner } from './task.ts';
import { stamp, tryJson } from './task.ts';
import { features } from '../usage/estimator.ts';
import { providerSettings, unknownEstimate } from '../providers.ts';
import { findLane, cards, cardId, cardTitle, findCard } from '../kanban/parser.ts';

/** Autopilot keeps exactly this many of its own ideas in a project's Icebox before it starts a card. */
export const IDEA_COUNT = 5;
export const IDEA_LANE = 'Icebox';
export const IDEA_NOTE = 'idea from Clauto';
/** Enough to look around the repository, nothing that changes it. */
export const IDEA_TOOLS = ['Read', 'Glob', 'Grep', 'Bash(git log:*)', 'Bash(ls:*)'];
/** Titles of cards already on the board that go into the prompt, so ideas aren't repeated. */
const MAX_TAKEN = 200;

/** Idea runs use the model and effort picked in Settings, never the dial or a project's pinned model. */
export function ideaChoice(r: Rung): Choice {
  return { model: r.model, effort: r.effort, appendNote: '', complexity: 0, preset: 'balanced' };
}

export function ideasSchema(n: number) {
  return {
    type: 'object',
    properties: {
      ideas: {
        type: 'array',
        minItems: n,
        maxItems: n,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short imperative title under 80 characters.' },
            details: { type: 'string', description: 'One or two sentences: what to do and why.' },
          },
          required: ['title', 'details'],
        },
      },
    },
    required: ['ideas'],
  };
}

export function ideasPrompt(n: number, taken: string[]): string {
  const list = taken.slice(0, MAX_TAKEN).map((t) => `- ${t}`).join('\n');
  return [
    `Suggest ${n} new ${n === 1 ? 'idea' : 'ideas'} for this project's Icebox: features, improvements or fixes worth doing later.`,
    'Ground them in what the repository actually contains, and keep each one concrete and small enough to be a single card of work.',
    'For each idea give a short imperative title (under 80 characters) and one or two sentences on what to do and why.',
    list ? `\nAlready on the board, so don't suggest these again:\n${list}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function ideasInstructions(p: Project, choice: Choice): string {
  return [
    "You are running unattended for Clauto, adding ideas to the Icebox lane of this project's kanban board. No human can answer questions during this run.",
    'Look at the repository only to understand the project. Do not create, change or delete any files.',
    p.extraInstructions.trim(),
    choice.appendNote,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The ideas the AI returned, as clean single-line titles, without repeats of each other or of `taken`. */
export function parseIdeas(raw: unknown, taken: string[]): { title: string; details: string }[] {
  const list = (raw as { ideas?: unknown } | null)?.ideas;
  if (!Array.isArray(list)) return [];
  const seen = new Set(taken.map((t) => t.trim().toLowerCase()));
  const out: { title: string; details: string }[] = [];
  for (const it of list) {
    const title = clean(it?.title).replace(/^-\s*\[.\]\s*/, '').slice(0, 120);
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    out.push({ title, details: clean(it?.details).slice(0, 600) });
  }
  return out;
}

/** One line, without the %% markers the board uses for Clauto ids. */
function clean(v: unknown): string {
  return typeof v === 'string' ? v.replace(/%%/g, '').replace(/\s+/g, ' ').trim() : '';
}

/**
 * Keeps the Icebox topped up with the AI's own ideas. Only cards Clauto added count,
 * so the user's Icebox cards are never touched; an idea the user moves out or deletes is replaced.
 */
export class IdeaKeeper {
  private c: Ctx;
  private tasks: TaskRunner;
  /** The error from the last run that found Claude unavailable. */
  unavailableError: string | null = null;

  constructor(ctx: Ctx, tasks: TaskRunner) {
    this.c = ctx;
    this.tasks = tasks;
  }

  private key(projectId: number) {
    return `ideas:${projectId}`;
  }

  /** How many ideas the Icebox is short of; 0 when the board has no Icebox lane (or can't be read right now: ideas never hold a card up). */
  missing(p: Project, file: string): number {
    let lane;
    try {
      lane = findLane(this.c.store.read(file).board, IDEA_LANE);
    } catch {
      return 0;
    }
    if (!lane) return 0;
    const mine = new Set(this.c.db.getMeta<string[]>(this.key(p.id), []));
    const have = cards(lane).filter((c) => mine.has(cardId(c) ?? '')).length;
    return Math.max(0, IDEA_COUNT - have);
  }

  /** Ask the AI on `provider` for the missing ideas, with that provider's model for them, and add them to the bottom of the Icebox. */
  async fill(p: Project, file: string, signal: AbortSignal, provider: Provider): Promise<Outcome> {
    const n = this.missing(p, file);
    if (!n) return 'finished';
    const choice = { ...ideaChoice(providerSettings(this.c.settings(), provider).ideas), provider };
    const taken = this.titles(file);
    const prompt = ideasPrompt(n, taken);
    const feats = features(prompt, choice, 'ideas', p.id);
    const exec = await this.c.runner.run({
      kind: 'ideas',
      projectId: p.id,
      taskId: null,
      choice,
      prompt,
      append: ideasInstructions(p, choice),
      cwd: p.dir,
      allowedTools: IDEA_TOOLS,
      disallowedTools: ['Edit', 'Write', 'NotebookEdit'],
      jsonSchema: ideasSchema(n),
      estimate: provider !== 'claude' ? unknownEstimate() : this.c.estimator.estimate(feats, choice.model),
      features: feats,
      signal,
    });
    const r = exec.result;
    // Skipped or stopped, the card goes ahead without new ideas; only a pause comes back to them.
    if (r.killed) return (this.tasks.interrupt ?? signal.reason) === 'pause' ? 'paused' : 'finished';
    if (r.rateLimited) return 'rate-limited';
    if (r.unavailable) {
      this.unavailableError = r.error;
      return 'unavailable';
    }
    // The board may have changed while the AI was thinking: never go over the count.
    const ideas = r.ok ? parseIdeas(r.structured ?? tryJson(r.text), this.titles(file)).slice(0, this.missing(p, file)) : [];
    if (!ideas.length) {
      const why = r.ok ? 'the AI returned no usable ideas' : (r.error ?? 'unknown error');
      this.c.notifier.send('errors', 'Could not add Icebox ideas', `${p.name} · ${why.slice(0, 200)}`, { project: p.name, path: `/projects/${p.id}` });
      return 'blocked';
    }

    const note = `${stamp()} · ${IDEA_NOTE}`;
    const ids = this.c.store.addCards(file, IDEA_LANE, ideas.map((i) => ({ title: i.title, body: i.details, note })));
    this.c.watcher.acknowledge(p.id, file);
    // Forget ideas that are gone from the board; ones moved to other lanes are kept in case they come back.
    const board = this.c.store.read(file).board;
    const kept = this.c.db.getMeta<string[]>(this.key(p.id), []).filter((id) => findCard(board, id));
    this.c.db.setMeta(this.key(p.id), [...kept, ...ids]);
    ideas.forEach((i, k) =>
      this.tasks.logEvent({ projectId: p.id, cardId: ids[k], title: i.title, fromLane: null, toLane: IDEA_LANE, actor: 'ai', note: IDEA_NOTE, usagePct: null, model: null, effort: null, split: null }),
    );
    this.c.notifier.send('info', `${ideas.length} new Icebox ${ideas.length === 1 ? 'idea' : 'ideas'}`, `${p.name} · ${ideas.map((i) => i.title).join(' · ')}`, { project: p.name, path: `/projects/${p.id}` });
    return 'finished';
  }

  private titles(file: string): string[] {
    return this.c.store.read(file).board.lanes.flatMap((l) => cards(l).map(cardTitle)).filter(Boolean);
  }
}
