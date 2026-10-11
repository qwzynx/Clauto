import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Effort, Project, Rung, RungRange } from '../../../shared/types.ts';
import { rangeOf } from '../usage/lean.ts';
import { isProtected } from './git.ts';

/** A conflict marker line: where each side of a conflict starts or ends (`=======` alone can be ordinary Markdown). */
const MARKER = /^(<{7}|>{7}|\|{7})(\s|$)/m;
const OPENING = /^<{7}(\s|$)/gm;

/** Files that still hold conflict markers, relative to `root`. A file the resolution deleted holds none. */
export function filesWithMarkers(root: string, files: string[]): string[] {
  return files.filter((f) => {
    const file = join(root, f);
    try {
      return existsSync(file) && MARKER.test(readFileSync(file, 'utf8'));
    } catch {
      return false;
    }
  });
}

/** How many conflicting regions the files hold: how big the job is. */
export function countHunks(root: string, files: string[]): number {
  let n = 0;
  for (const f of files) {
    try {
      n += readFileSync(join(root, f), 'utf8').match(OPENING)?.length ?? 0;
    } catch {
      // deleted on one side: one conflict for the whole file
      n += 1;
    }
  }
  return n;
}

/**
 * The model and effort conflicts are resolved with: cheap, but never the cheapest. Reconciling two
 * changes needs real understanding of the code, yet the job is narrow (a few marked regions), so a
 * mid-ladder rung does it as well as the strongest one for a fraction of the cost. A handful of hunks
 * sits a third of the way up the ladder (Sonnet at medium effort on the default ladder); a bigger
 * conflict half way (Sonnet at high). Only rungs inside autopilot's range in Settings are considered.
 */
export function conflictRung(ladder: Rung[], range: RungRange | null | undefined, efforts: readonly Effort[], files: number, hunks: number): Rung {
  const allowed = ladder.filter(rangeOf(ladder, range, efforts).allow);
  const options = allowed.length ? allowed : ladder;
  const big = files > 2 || hunks > 4;
  return options[Math.round((big ? 0.5 : 0.35) * (options.length - 1))];
}

/** The retry after a resolution that didn't hold: the next rung up inside the range, or the same when it is the top. */
export function strongerRung(ladder: Rung[], range: RungRange | null | undefined, efforts: readonly Effort[], cur: Rung): Rung {
  const allowed = ladder.filter(rangeOf(ladder, range, efforts).allow);
  const options = allowed.length ? allowed : ladder;
  const at = options.findIndex((r) => r.model === cur.model && r.effort === cur.effort);
  return options[Math.min(options.length - 1, at + 1)] ?? cur;
}

export const CONFLICT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['resolved', 'unresolved'], description: 'resolved only when every conflict marker is gone and both sides are combined correctly.' },
    summary: { type: 'string', description: 'One sentence: how the conflicts were resolved, or why they could not be.' },
    verification: { type: 'string', description: 'What you checked (diff reviewed, type-check, tests) and the results.' },
  },
  required: ['status', 'summary', 'verification'],
};

export interface ConflictInfo {
  branch: string;
  base: string;
  /** The card titles on the branch, and what each did. */
  cards: { title: string; summary: string | null }[];
  /** The card commit being replayed when the rebase stopped. */
  commit: string;
  files: string[];
}

export function conflictPrompt(c: ConflictInfo): string {
  const cards = c.cards.map((k) => `- ${k.title}${k.summary ? `: ${k.summary}` : ''}`).join('\n');
  return [
    `Clauto is rebasing the card branch \`${c.branch}\` onto \`${c.base}\` so the card's work can be merged, and the rebase stopped on merge conflicts. Resolve them.`,
    cards ? `The card work on the branch:\n${cards}` : '',
    `The card commit being replayed: ${c.commit}`,
    `Files with conflicts (paths from the repository root):\n${c.files.map((f) => `- ${f}`).join('\n')}`,
    `In each conflicted region, the side between \`<<<<<<<\` and \`=======\` is \`${c.base}\` as it is now (other work already merged there), and the side between \`=======\` and \`>>>>>>>\` is the card's change. A \`|||||||\` section, if present, is the common ancestor.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function conflictInstructions(p: Project): string {
  return [
    'You are running unattended for Clauto, resolving merge conflicts. No human can answer questions during this run.',
    'Combine both sides: keep everything the base branch has now working, and apply the card\'s change on top of it, the way its author would have written it against the current code. Only drop a side when the other one clearly supersedes it. Never resolve a conflict by blindly taking one whole side.',
    'Remove every conflict marker from every conflicted file. Read the code around each conflict (and the files it depends on) so the result builds: if the base renamed or moved something the card uses, adapt the card\'s code to it. Change other files only when that is needed for the merged result to work.',
    'Do not run git commands that change the repository (add, commit, rebase, checkout, reset, stash…): Clauto stages your changes and continues the rebase.',
    'Never create, edit, rename or delete README files: they are left as they are on the base branch.',
    'When you are done, review `git diff`, then type-check or build the project and run its tests if you can, and fix what your resolution broke.',
    p.testCommand.trim() ? `Clauto runs \`${p.testCommand.trim()}\` on the merged result before anything is pushed.` : '',
    'Return status "resolved" only when every conflict is resolved correctly; otherwise "unresolved" with the reason in the summary.',
    p.extraInstructions.trim(),
  ]
    .filter(Boolean)
    .join('\n');
}

/** The conflicted files Clauto settles itself, by keeping the base branch's side: README files, which card work never changes. */
export function baseOnly(files: string[]): { keepBase: string[]; forAi: string[] } {
  return { keepBase: files.filter(isProtected), forAi: files.filter((f) => !isProtected(f)) };
}
