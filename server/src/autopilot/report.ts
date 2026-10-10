import type { CommitInfo, ProjectReview, ReviewSummaryItem } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

export interface ReviewWork {
  head: string;
  items: ReviewSummaryItem[];
  commits: CommitInfo[];
}

export function rememberReviewWork(db: Db, projectId: number, work: ReviewWork[]) {
  db.tx(() => {
    const insert = db.sql.prepare('INSERT OR REPLACE INTO review_work (project_id, head, items, commits) VALUES (?, ?, ?, ?)');
    for (const w of work) insert.run(projectId, w.head, JSON.stringify(w.items), JSON.stringify(w.commits));
  });
}

/** Only include work whose commits are in this push, including a previous failed push's work. */
export function recordPushedReview(db: Db, projectId: number, review: Omit<ProjectReview, 'id' | 'items'>) {
  db.tx(() => {
    const pending = db.sql.prepare('SELECT head, items, commits FROM review_work WHERE project_id = ? ORDER BY rowid').all(projectId) as { head: string; items: string; commits: string }[];
    const pushed = new Set(review.commits.map((c) => c.sha));
    const covered = new Set<string>();
    const items: ReviewSummaryItem[] = [];
    for (const w of pending) {
      const commits = JSON.parse(w.commits) as CommitInfo[];
      if (!commits.length || !commits.every((c) => pushed.has(c.sha))) continue;
      items.push(...JSON.parse(w.items) as ReviewSummaryItem[]);
      for (const c of commits) covered.add(c.sha);
      db.sql.prepare('DELETE FROM review_work WHERE project_id = ? AND head = ?').run(projectId, w.head);
    }
    items.push(...review.commits.filter((c) => !covered.has(c.sha)).map((c) => ({ title: c.subject, summary: null })));
    db.sql.prepare('INSERT INTO project_reviews (project_id, pushed_at, base, remote, head, items, commits) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(projectId, review.pushedAt, review.base, review.remote, review.head, JSON.stringify(items), JSON.stringify(review.commits));
  });
}

export function projectReport(db: Db, projectId: number): ProjectReview[] {
  const rows = db.sql.prepare('SELECT id, pushed_at, base, remote, head, items, commits FROM project_reviews WHERE project_id = ? ORDER BY id DESC').all(projectId) as {
    id: number; pushed_at: number; base: string; remote: string; head: string; items: string; commits: string;
  }[];
  return rows.map((r) => ({ id: r.id, pushedAt: r.pushed_at, base: r.base, remote: r.remote, head: r.head, items: JSON.parse(r.items), commits: JSON.parse(r.commits) }));
}
