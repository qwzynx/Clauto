// What the app shows about a card's chat: the card a run belongs to and the other runs of the same chat.
import type { RouteDeps } from './deps.ts';
import type { RunTask } from '../../../shared/types.ts';

interface Row {
  id: number;
  card_id: string;
  title: string;
  state: string;
  round: number;
  branch: string | null;
  chat_parent: number | null;
}

export function registerChatRoutes(d: RouteDeps) {
  const { app, db } = d;
  const task = (id: number) => db.sql.prepare('SELECT id, card_id, title, state, round, branch, chat_parent FROM tasks WHERE id = ?').get(id) as unknown as Row | undefined;

  /** The first card of the chain `t` belongs to. */
  const rootOf = (t: Row) => {
    const seen = new Set<number>([t.id]);
    let root = t;
    while (root.chat_parent && !seen.has(root.chat_parent)) {
      const up = task(root.chat_parent);
      if (!up) break;
      seen.add(up.id);
      root = up;
    }
    return root;
  };

  app.get('/api/runs/:id/task', (c) => {
    const run = db.sql.prepare('SELECT task_id FROM runs WHERE id = ?').get(Number(c.req.param('id'))) as { task_id: number | null } | undefined;
    if (!run) return c.json({ error: 'No such run' }, 404);
    const t = run.task_id ? task(run.task_id) : undefined;
    if (!t) return c.json(null);
    const root = rootOf(t);
    // Everything whose chain leads to the first card.
    const members = new Map<number, Row>([[root.id, root]]);
    const all = db.sql.prepare('SELECT id, card_id, title, state, round, branch, chat_parent FROM tasks WHERE project_id = (SELECT project_id FROM tasks WHERE id = ?) ORDER BY id').all(t.id) as unknown as Row[];
    for (let grew = true; grew; ) {
      grew = false;
      for (const r of all) if (!members.has(r.id) && r.chat_parent && members.has(r.chat_parent)) { members.set(r.id, r); grew = true; }
    }
    const ids = [...members.keys()];
    const runs = db.sql
      .prepare(`SELECT id, task_id, started_at, status FROM runs WHERE kind = 'task' AND task_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`)
      .all(...ids) as { id: number; task_id: number; started_at: number; status: RunTask['chat'][number]['status'] }[];
    // A later round of the same card continues its own chat: the chat is "of" the other card it came from.
    let parent = t.chat_parent ? task(t.chat_parent) : undefined;
    while (parent && parent.card_id === t.card_id) parent = parent.chat_parent ? task(parent.chat_parent) : undefined;
    const out: RunTask = {
      id: t.id,
      cardId: t.card_id,
      title: t.title,
      state: t.state,
      round: t.round,
      branch: t.branch,
      chatOf: parent ? { taskId: parent.id, title: parent.title } : null,
      chat: runs.map((r) => ({ runId: r.id, taskId: r.task_id, title: members.get(r.task_id)!.title, startedAt: r.started_at, status: r.status })),
    };
    return c.json(out);
  });
}
