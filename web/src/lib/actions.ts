/**
 * The one implementation of each shared mutation (Now panel, status popover/sheet, palette, lists).
 * Each sets `pending` while in flight, toasts on failure (and where useful on success), and
 * resolves to true on success. They never throw.
 */
import { PROVIDER_SHORT, type AutopilotEffort, type AutopilotProvider, type AutopilotStatus, type Project, type Provider, type WidgetStatus } from '../../../shared/types.ts';
import { api } from './api.ts';
import { app, pending, toast } from './store.svelte.ts';
import { cardPending } from './queue.svelte.ts';

export { pending };

export { cardPending };

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Start (or resume), pause now, pause after the current task, or stop the task now. */
export async function autopilot(action: 'start' | 'pause' | 'pause-after' | 'stop'): Promise<boolean> {
  if (pending.autopilot) return false;
  const resuming = action === 'start' && app.state?.autopilot.mode === 'paused';
  pending.autopilot = action;
  try {
    await api.post('/autopilot', { action });
    if (resuming) toast('info', 'Autopilot resumed', 'Picking up where it left off.');
    else if (action === 'start') toast('info', 'Autopilot started', 'Taking the top card of This week when the budget allows.');
    else if (action === 'stop') toast('info', 'Stopping the current card', 'It goes to Blocked.');
    else if (action === 'pause') toast('info', 'Autopilot paused', 'A running card stops now and carries on when you resume.');
    else if (action === 'pause-after') toast('info', 'Pausing after this card', 'The current card finishes first; no new card is picked up.');
    return true;
  } catch (e) {
    toast('error', 'Could not change autopilot', msg(e));
    return false;
  } finally {
    pending.autopilot = null;
  }
}

/**
 * Calls that change one autopilot setting run one at a time, and while one is in flight only the newest value
 * asked for is sent next, so quick changes can never land out of order on the server.
 */
function latestWins<T>(send: (value: T) => Promise<boolean>): (value: T) => Promise<boolean> {
  let running = false;
  let waiting: { value: T; done: ((ok: boolean) => void)[] } | null = null;
  return async (value) => {
    if (running) {
      return new Promise<boolean>((resolve) => {
        if (waiting) {
          waiting.value = value;
          waiting.done.push(resolve);
        } else waiting = { value, done: [resolve] };
      });
    }
    running = true;
    let ok = await send(value);
    while (waiting) {
      const w: { value: T; done: ((ok: boolean) => void)[] } = waiting;
      waiting = null;
      ok = await send(w.value);
      for (const d of w.done) d(ok);
    }
    running = false;
    return ok;
  };
}

/** How hard autopilot works from the next card on. */
export const setAutopilotEffort = latestWins<AutopilotEffort>(async (effort) => {
  try {
    await api.post('/autopilot/effort', { effort });
    return true;
  } catch (e) {
    toast('error', 'Could not change the autopilot effort', msg(e));
    return false;
  }
});

/** Which account autopilot runs cards on, from the next card on. */
export const setAutopilotProvider = latestWins<AutopilotProvider>(async (provider) => {
  try {
    const status = await api.post<AutopilotStatus>('/autopilot/provider', { provider });
    // Shown at once, not when the next state push arrives.
    if (app.state) app.state.autopilot = status;
    return true;
  } catch (e) {
    toast('error', 'Could not change the autopilot provider', msg(e));
    return false;
  }
});

/** Give up on the running card for now: its work so far is kept, it goes to the Backlog and autopilot takes the next one. */
export async function skipCard(): Promise<boolean> {
  if (cardPending.skip) return false;
  cardPending.skip = true;
  try {
    await api.post('/autopilot/skip');
    toast('info', 'Card skipped', 'Its work so far is kept. The card is back in the Backlog.');
    return true;
  } catch (e) {
    toast('error', 'Could not skip the card', msg(e));
    return false;
  } finally {
    cardPending.skip = false;
  }
}

/** Send the running card a note: it interrupts the current step and the same chat carries on with it. */
export async function steer(note: string): Promise<boolean> {
  const text = note.trim();
  if (!text || cardPending.steer) return false;
  cardPending.steer = true;
  try {
    await api.post('/autopilot/steer', { note: text });
    toast('info', 'Note sent', 'The card carries on with it.');
    return true;
  } catch (e) {
    toast('error', 'Could not send the note', msg(e));
    return false;
  } finally {
    cardPending.steer = false;
  }
}

/** Put a card at the top of This week and have autopilot take its project next. */
export async function runNext(projectId: number, card: { lane: string; index: number; title: string }): Promise<boolean> {
  const key = `${projectId}:${card.lane}:${card.index}`;
  if (cardPending.runNext[key]) return false;
  cardPending.runNext[key] = true;
  try {
    await api.post(`/projects/${projectId}/board/cards/run-next`, { card });
    toast('info', 'Runs next', `"${card.title}" is first in line. Limits and active hours still apply.`);
    return true;
  } catch (e) {
    toast('error', 'Could not move the card up', msg(e));
    return false;
  } finally {
    delete cardPending.runNext[key];
  }
}

/** Show or hide the desktop widget (the server runs it on the computer Clauto runs on). */
export async function setDesktopWidget(on: boolean): Promise<boolean> {
  if (pending.widget) return false;
  pending.widget = true;
  try {
    const status = await api.post<WidgetStatus>('/widget', { on });
    // Shown at once, not when the next state push arrives.
    if (app.state) {
      app.state.settings.desktopWidget = on;
      app.state.widget = status;
    }
    if (status.state === 'error') toast('error', 'The desktop widget could not start', status.error ?? '');
    return status.state !== 'error';
  } catch (e) {
    toast('error', on ? 'Could not turn the desktop widget on' : 'Could not turn the desktop widget off', msg(e));
    return false;
  } finally {
    pending.widget = false;
  }
}

/** Ask Claude for fresh usage numbers now. */
/** Every given account's usage read again, all at once. False when any of them couldn't be read. */
export async function refreshAllUsage(list: Provider[]): Promise<boolean> {
  if (pending.usage || !list.length) return false;
  pending.usage = true;
  try {
    const results = await Promise.all(
      list.map((provider) =>
        api.post<{ ok: boolean; error: string | null }>('/usage/refresh', { provider }).catch((e: unknown) => ({ ok: false, error: msg(e) })),
      ),
    );
    const failed = results.flatMap((r, i) => (r.ok ? [] : [`${PROVIDER_SHORT[list[i]]}: ${r.error || 'no reading'}`]));
    if (failed.length) toast('error', 'Usage check failed', failed.join('\n'));
    return failed.length === 0;
  } finally {
    pending.usage = false;
  }
}

export async function refreshUsage(provider: Provider = 'claude'): Promise<boolean> {
  if (pending.usage) return false;
  pending.usage = true;
  try {
    const r = await api.post<{ ok: boolean; error: string | null }>('/usage/refresh', { provider });
    if (!r.ok) toast('error', 'Usage check failed', r.error ?? '');
    return !!r.ok;
  } catch (e) {
    toast('error', 'Usage check failed', msg(e));
    return false;
  } finally {
    pending.usage = false;
  }
}

/** Stop a running prompt run. */
export async function stopRun(id: number): Promise<boolean> {
  if (pending.runs[id]) return false;
  pending.runs[id] = true;
  try {
    await api.post(`/runs/${id}/stop`);
    return true;
  } catch (e) {
    toast('error', 'Could not stop the run', msg(e));
    return false;
  } finally {
    delete pending.runs[id];
  }
}

/** Let autopilot use a project (on) or pause it (off). */
export async function setProjectEnabled(p: Pick<Project, 'id' | 'name'>, on: boolean): Promise<boolean> {
  if (pending.projects[p.id]) return false;
  pending.projects[p.id] = true;
  try {
    await api.put(`/projects/${p.id}`, { enabled: on });
    return true;
  } catch (e) {
    toast('error', `Could not ${on ? 'enable' : 'pause'} ${p.name}`, msg(e));
    return false;
  } finally {
    delete pending.projects[p.id];
  }
}
