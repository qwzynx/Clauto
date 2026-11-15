import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewSummary } from '../../shared/review.ts';
import type { BranchChange } from '../../shared/types.ts';

test('review overview covers related cards, missing summaries, orphan branches and unpushed commits', () => {
  const branch: BranchChange = {
    branch: 'clauto/a', cardId: 'a', title: 'Feature', lane: 'Testing', taskState: 'testing', refineChoice: null, conflict: null,
    cards: [{ cardId: 'a', title: 'First card', summary: 'Implemented the first part.', lane: 'Testing' },
      { cardId: 'b', title: 'Second card', summary: null, lane: 'Testing' }],
    summary: null, testsPassed: true, commits: [{ sha: 'abc', subject: 'Feature commit' }],
    files: [], added: 0, removed: 0, wip: false, ready: true, hold: null,
  };
  assert.deepEqual(reviewSummary([branch, { ...branch, branch: 'clauto/orphan', title: 'Orphan branch', cards: [], commits: [{ sha: 'def', subject: 'Orphan work' }] }],
    [{ sha: 'abc', subject: 'Feature commit' }, { sha: 'ghi', subject: 'Unpushed work' }]), [
    { title: 'First card', summary: 'Implemented the first part.' },
    { title: 'Second card', summary: null },
    { title: 'Orphan branch', summary: 'Orphan work' },
    { title: 'Unpushed work', summary: null },
  ]);
  assert.deepEqual(reviewSummary([{ ...branch, cards: [branch.cards[1]] }]), [{ title: 'Second card', summary: 'Feature commit' }]);
  assert.deepEqual(reviewSummary([]), []);
});
