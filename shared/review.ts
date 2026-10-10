import type { BranchChange, CommitInfo, ReviewSummaryItem } from './types.ts';

/** Use the saved implementation summary, with commit subjects as a fallback. */
export function reviewSummary(branches: BranchChange[], unpushed: CommitInfo[] = []): ReviewSummaryItem[] {
  const items = branches.flatMap((b): ReviewSummaryItem[] => {
    if (b.cards.length) return b.cards.map((c) => ({
      title: c.title,
      summary: c.summary?.trim() || (b.cards.length === 1 ? b.commits.map((c) => c.subject).join('; ') : null),
    }));
    return [{ title: b.title, summary: b.summary?.trim() || b.commits.map((c) => c.subject).join('; ') || null }];
  });
  const covered = new Set(branches.flatMap((b) => b.commits.map((c) => c.sha)));
  return [...items, ...unpushed.filter((c) => !covered.has(c.sha)).map((c) => ({ title: c.subject, summary: null }))];
}
