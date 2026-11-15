// Steering autopilot from the app: what it will take next and why, skipping or steering the card it is on,
// running a chosen card next, and editing cards on the board.
import type { RouteDeps } from './deps.ts';

const MAX_TEXT = 4000;

/** Text of 1 to MAX_TEXT characters once trimmed, or null. */
function text(v: unknown): string | null {
  const t = typeof v === 'string' ? v.trim() : '';
  return t && t.length <= MAX_TEXT ? t : null;
}

export function registerControlRoutes(d: RouteDeps) {
  const { app } = d;

  app.get('/api/queue', (c) => c.json(d.autopilot.queue()));

  /** The card a request names, when it names one: the running card (or the one shown as paused) otherwise. */
  const taskOf = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined);
  const body = async <T>(c: { req: { json: <U>() => Promise<U> } }): Promise<Partial<T>> => c.req.json<Partial<T>>().catch(() => ({}) as Partial<T>);

  // Sets a card aside: the running one, or `taskId` for one that waits. While the Icebox ideas run, skips those.
  app.post('/api/autopilot/skip', async (c) => {
    const { taskId } = await body<{ taskId: unknown }>(c);
    const done = await d.autopilot.skip(taskOf(taskId));
    if ('error' in done) return c.json({ error: done.error }, 409);
    return c.json({ ...d.autopilot.status, skipped: done.skipped });
  });

  // Stops one card that waits to continue (it goes to Blocked) and nothing else.
  app.post('/api/autopilot/stop-task', async (c) => {
    const { taskId } = await body<{ taskId: unknown }>(c);
    const id = taskOf(taskId);
    if (!id) return c.json({ error: 'taskId must name a waiting card' }, 400);
    const refused = await d.autopilot.stopWaiting(id);
    if (refused) return c.json({ error: refused }, 409);
    return c.json(d.autopilot.status);
  });

  // Takes a card as it is: its work so far is committed and it goes to Testing, without the checks still to come.
  app.post('/api/autopilot/accept', async (c) => {
    const { taskId } = await body<{ taskId: unknown }>(c);
    const refused = await d.autopilot.accept(taskOf(taskId));
    if (refused) return c.json({ error: refused }, 409);
    return c.json(d.autopilot.status);
  });

  // Leaves out the check of the card's work (its own, or the other provider's review): it goes on to the tests.
  app.post('/api/autopilot/skip-check', async (c) => {
    const { taskId } = await body<{ taskId: unknown }>(c);
    const refused = d.autopilot.skipCheck(taskOf(taskId));
    if (refused) return c.json({ error: refused }, 409);
    return c.json(d.autopilot.status);
  });

  // Runs the rest of the card on another model or effort of its provider.
  app.post('/api/autopilot/pick', async (c) => {
    const { taskId, model, effort } = await body<{ taskId: unknown; model: unknown; effort: unknown }>(c);
    if (typeof model !== 'string' || typeof effort !== 'string') return c.json({ error: 'model and effort are required' }, 400);
    const refused = d.autopilot.repick(model, effort, taskOf(taskId));
    if (refused) return c.json({ error: refused }, 409);
    return c.json(d.autopilot.status);
  });

  // A note for the running card, or with `taskId` for one that waits: it takes the note when it continues.
  app.post('/api/autopilot/steer', async (c) => {
    const { note, taskId } = await body<{ note: unknown; taskId: unknown }>(c);
    const words = text(note);
    if (!words) return c.json({ error: `A note is 1 to ${MAX_TEXT} characters` }, 400);
    const sent = d.autopilot.note(words, taskOf(taskId));
    if ('error' in sent) return c.json({ error: sent.error }, 409);
    return c.json({ ok: true, queued: sent.queued });
  });

  // Takes back a note no run has taken yet.
  app.post('/api/autopilot/steer/cancel', async (c) => {
    const { taskId } = await body<{ taskId: unknown }>(c);
    const refused = d.autopilot.unnote(taskOf(taskId));
    if (refused) return c.json({ error: refused }, 409);
    return c.json(d.autopilot.status);
  });

  // `body` is the card's text as the board view shows it (its history lines included): see BoardStore.editCard.
  app.post('/api/projects/:id/board/cards/edit', async (c) => {
    const body = await c.req.json<{ card?: unknown; title?: unknown; body?: unknown }>().catch(() => ({}) as { card?: unknown; title?: unknown; body?: unknown });
    return d.boardEdit(c, (file, p) => {
      const ref = d.cardRef(body.card);
      if (typeof body.title !== 'string') throw new Error('A card needs a title');
      if (body.body !== undefined && typeof body.body !== 'string') throw new Error('The body must be text');
      d.assertFree(file, p, ref);
      d.store.editCard(file, ref, { title: body.title, body: body.body ?? '' });
    });
  });

  app.post('/api/projects/:id/board/cards/answer', async (c) => {
    const body = await c.req.json<{ card?: unknown; answer?: unknown }>().catch(() => ({}) as { card?: unknown; answer?: unknown });
    return d.boardEdit(c, (file, p) => {
      const ref = d.cardRef(body.card);
      const answer = text(body.answer);
      if (!answer) throw new Error(`An answer is 1 to ${MAX_TEXT} characters`);
      d.assertFree(file, p, ref);
      d.store.answerCard(file, ref, answer);
    });
  });

  // The card goes to the top of This week and its project is looked at first (see Autopilot.runNext).
  app.post('/api/projects/:id/board/cards/run-next', async (c) => {
    const body = await c.req.json<{ card?: unknown }>().catch(() => ({}) as { card?: unknown });
    return d.boardEdit(c, (file, p) => {
      const ref = d.cardRef(body.card);
      d.assertFree(file, p, ref);
      d.store.moveCardTo(file, ref, 'This week', 0);
      const top = d.store.topCard(file, 'This week');
      if (!top) throw new Error('The card is not in This week');
      d.autopilot.runNext(p.id, top.id);
    });
  });
}
