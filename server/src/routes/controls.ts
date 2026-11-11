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

  app.post('/api/autopilot/skip', (c) => {
    if (!d.autopilot.skipCurrent()) return c.json({ error: 'No card is running right now.' }, 409);
    return c.json(d.autopilot.status);
  });

  app.post('/api/autopilot/steer', async (c) => {
    const { note } = await c.req.json<{ note?: unknown }>().catch(() => ({ note: undefined }));
    const body = text(note);
    if (!body) return c.json({ error: `A note is 1 to ${MAX_TEXT} characters` }, 400);
    const refused = d.autopilot.steer(body);
    if (refused) return c.json({ error: refused }, 409);
    return c.json({ ok: true });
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
