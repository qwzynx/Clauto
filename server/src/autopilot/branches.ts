import type { Project } from '../../../shared/types.ts';

/**
 * Cards that follow one another in a project can share one chat (the CLI's session) and one branch: a card that
 * builds on the card before it, changes the same code or belongs to the same change continues there, as commits
 * of its own. A cheap, tool-less run decides whether two cards are related; the card's own tag can decide instead.
 */

const MAX_FILES = 40;
const MAX_CARD = 2000;

/** What a card can say about its chat: `#same-chat` continues the last card's, `#new-chat` starts one of its own. */
const CHAT_TAG = /(?<!\S)#(same|new)-chat(?![\w-])[ \t]?/gi;

/** The card's chat tag, and its text without it: the tag is for Clauto, so it never reaches the AI or a branch name. */
export function chatTag(text: string): { tag: 'same' | 'new' | null; text: string } {
  let tag = null as 'same' | 'new' | null;
  const rest = text.replace(CHAT_TAG, (_all, which: string) => {
    // Both on one card: the newer wish, a chat of its own, wins.
    if (tag !== 'new') tag = which.toLowerCase() === 'new' ? 'new' : 'same';
    return '';
  });
  // A tag at the end of a line leaves its space behind.
  return { tag, text: tag ? rest.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').trim() : text };
}

/** What is already on the earlier card's branch. */
export interface Earlier {
  cards: { title: string; summary: string | null }[];
  files: string[];
}

export const CHAIN_SCHEMA = {
  type: 'object',
  properties: {
    related: { type: 'boolean', description: 'True only when the new card builds on the earlier work, changes the same code or belongs to the same change.' },
    reason: { type: 'string', description: 'One short clause saying why, e.g. "extends the same endpoint".' },
  },
  required: ['related', 'reason'],
};

/** The prompt the fake CLI in the tests tells apart by this line: the new card's text comes before it. */
export const EARLIER_HEADING = 'This is what is already on the earlier branch:';

export function chainPrompt(card: string, earlier: Earlier): string {
  const text = card.length > MAX_CARD ? `${card.slice(0, MAX_CARD)}…` : card;
  const cards = earlier.cards.map((c) => `- ${c.title}${c.summary ? `: ${c.summary}` : ''}`).join('\n');
  const more = earlier.files.length > MAX_FILES ? ` (+${earlier.files.length - MAX_FILES} more)` : '';
  return [
    'A new card from the kanban board is about to be worked on:',
    '',
    text,
    '',
    EARLIER_HEADING,
    '',
    cards,
    `Files changed: ${earlier.files.slice(0, MAX_FILES).join(', ')}${more}`,
    '',
    'Does the new card build on that work, change the same code, or belong to the same change, so that continuing the same conversation and branch helps? Unrelated or merely similar work gets a conversation and branch of its own. When unsure, answer that it is not related.',
    'Answer with "related" and a "reason" of one short clause.',
  ].join('\n');
}

export function chainInstructions(p: Project): string {
  return [
    "You are running unattended for Clauto, deciding whether a card from this project's kanban board continues the chat and branch of the card finished before it. No human can answer questions during this run.",
    'Answer from what the prompt lists. Do not look at or change any files.',
    p.extraInstructions.trim(),
  ]
    .filter(Boolean)
    .join('\n');
}

/** The answer, when it is a clear one. */
export function parseChain(raw: unknown): { related: boolean; reason: string } | null {
  const v = raw as { related?: unknown; reason?: unknown } | null;
  if (!v || typeof v.related !== 'boolean') return null;
  return { related: v.related, reason: typeof v.reason === 'string' ? v.reason.replace(/\s+/g, ' ').trim().slice(0, 120) : '' };
}
