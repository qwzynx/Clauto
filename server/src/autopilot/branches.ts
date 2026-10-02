import type { Choice, Project } from '../../../shared/types.ts';

/**
 * Before a card starts, a quick look decides whether it belongs on a branch another
 * finished card is already waiting on: work that builds on it, changes the same code
 * or is part of the same change is stacked there, so they are reviewed and merged as one.
 */

/** The quick look runs on the smallest model, never the card's own. */
export const JOIN_CHOICE: Choice = { model: 'haiku', effort: 'low', appendNote: '', complexity: 0, preset: 'balanced' };
/** It only reads; the list in the prompt is usually all it needs. */
export const JOIN_TOOLS = ['Read', 'Glob', 'Grep'];
const MAX_FILES = 40;
const MAX_CARD = 2000;

export interface OpenBranch {
  branch: string;
  cards: { title: string; summary: string | null }[];
  files: string[];
}

export const JOIN_SCHEMA = {
  type: 'object',
  properties: {
    sameBranchAs: {
      type: 'string',
      description: 'The branch the new card belongs on, exactly as listed, or an empty string when it should get a branch of its own.',
    },
  },
  required: ['sameBranchAs'],
};

export function joinPrompt(card: string, open: OpenBranch[]): string {
  const text = card.length > MAX_CARD ? `${card.slice(0, MAX_CARD)}…` : card;
  const list = open.map((b) => {
    const cards = b.cards.map((c) => `   - ${c.title}${c.summary ? `: ${c.summary}` : ''}`).join('\n');
    const more = b.files.length > MAX_FILES ? ` (+${b.files.length - MAX_FILES} more)` : '';
    return `${b.branch}\n${cards}\n   Files: ${b.files.slice(0, MAX_FILES).join(', ')}${more}`;
  });
  return [
    'A new card from the kanban board is about to be worked on:',
    '',
    text,
    '',
    'These finished cards are each waiting on a branch to be reviewed and merged:',
    '',
    list.join('\n\n'),
    '',
    'Should the new card be done on top of one of these branches? Pick one only if the new card builds on that work, changes the same code, or is clearly part of the same change, so the two are reviewed and merged together.',
    'Unrelated or merely similar work gets a branch of its own. When unsure, choose a branch of its own.',
  ].join('\n');
}

export function joinInstructions(p: Project): string {
  return [
    "You are running unattended for Clauto, deciding which git branch a card from this project's kanban board is worked on. No human can answer questions during this run.",
    'Answer from what the prompt lists; only look at the repository if that is not enough. Do not create, change or delete any files.',
    p.extraInstructions.trim(),
  ]
    .filter(Boolean)
    .join('\n');
}

/** The branch the AI picked, if it is one of the open ones. */
export function parseJoin(raw: unknown, open: OpenBranch[]): string | null {
  const v = (raw as { sameBranchAs?: unknown } | null)?.sameBranchAs;
  if (typeof v !== 'string') return null;
  const name = v.trim().replace(/^`|`$/g, '');
  return open.find((b) => b.branch === name)?.branch ?? null;
}
