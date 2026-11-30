/**
 * The one implementation of each shared mutation (Now panel, status popover/sheet, palette, lists).
 * Each sets `pending` while in flight, toasts on failure (and where useful on success), and
 * resolves to true on success. They never throw.
 */
import { PROVIDER_SHORT, type AutopilotEffort, type AutopilotProvider, type AutopilotStatus, type EstimateResponse, type ManualOverride, type Project, type Provider, type Settings, type WidgetStatus } from '../../../shared/types.ts';
import type { CockpitLayout } from '../../../shared/cockpit.ts';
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
    else if (action === 'pause' && app.state?.settings.simpleMode) toast('info', 'Card paused', 'It stops now. Continue it when you like, from the bottom bar or its board.');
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

/**
 * Set a card aside: the running one, or `taskId` for one that waits to continue. Its work so far is kept, it goes to
 * the Backlog and autopilot takes the next one. While the Icebox ideas run, it is them that are skipped.
 */
export async function skipCard(taskId?: number): Promise<boolean> {
  if (cardPending.skip) return false;
  cardPending.skip = true;
  try {
    const res = await api.post<{ skipped: 'card' | 'ideas' }>('/autopilot/skip', taskId ? { taskId } : {});
    if (res.skipped === 'ideas') toast('info', 'Ideas skipped', 'The card starts without new Icebox ideas.');
    else toast('info', 'Card skipped', 'Its work so far is kept. The card is back in the Backlog.');
    return true;
  } catch (e) {
    toast('error', 'Could not skip', msg(e));
    return false;
  } finally {
    cardPending.skip = false;
  }
}

/**
 * Send a card a note. The running card's current step is interrupted and the same chat carries on with it; a card
 * that waits (paused, or set aside) takes the note when it continues.
 */
export async function steer(note: string, taskId?: number): Promise<boolean> {
  const text = note.trim();
  if (!text || cardPending.steer) return false;
  cardPending.steer = true;
  try {
    const res = await api.post<{ queued: boolean }>('/autopilot/steer', { note: text, ...(taskId && { taskId }) });
    toast('info', res.queued ? 'Note kept for the card' : 'Note sent', res.queued ? 'It goes with the card’s next run. You can take it back until then.' : 'The card carries on with it.');
    return true;
  } catch (e) {
    toast('error', 'Could not send the note', msg(e));
    return false;
  } finally {
    cardPending.steer = false;
  }
}

/** One thing asked of a card at a time: the status that comes back is shown at once. */
async function cardAct(path: string, body: Record<string, unknown>, done: [string, string], failed: string): Promise<boolean> {
  if (cardPending.act) return false;
  cardPending.act = true;
  try {
    const status = await api.post<AutopilotStatus>(path, body);
    if (app.state && status && 'mode' in status) app.state.autopilot = status;
    toast('info', done[0], done[1]);
    return true;
  } catch (e) {
    toast('error', failed, msg(e));
    return false;
  } finally {
    cardPending.act = false;
  }
}

const named = (taskId?: number) => (taskId ? { taskId } : {});

/** Take a card as it is: what the AI changed so far is committed and the card goes to Testing, without the checks still to come. */
export const acceptCard = (taskId?: number) =>
  cardAct('/autopilot/accept', named(taskId), ['Taking the card as it is', 'Its work so far is committed and it goes to Testing for you to review.'], 'Could not take the card as it is');

/** Leave out the check of a card's work (its own, or the other provider's review): it goes on to the tests. */
export const skipCheck = (taskId?: number) =>
  cardAct('/autopilot/skip-check', named(taskId), ['Check left out', 'The card goes on to its tests.'], 'Could not leave out the check');

/** Run the rest of a card on another model or effort. */
export const pickForCard = (model: string, effort: string, taskId?: number) =>
  cardAct('/autopilot/pick', { model, effort, ...named(taskId) }, ['Model changed', `The card carries on with ${model} at ${effort} effort, in the same chat.`], 'Could not change the model');

/** Take back a note the card has not taken yet. */
export const cancelNote = (taskId?: number) => cardAct('/autopilot/steer/cancel', named(taskId), ['Note taken back', 'The card carries on without it.'], 'Could not take the note back');

/** Stop one card that waits to continue: it goes to Blocked, and nothing else is touched. */
export const stopWaitingCard = (taskId: number) => cardAct('/autopilot/stop-task', { taskId }, ['Card stopped', 'It is in Blocked. Answer it or move it back to This week to try again.'], 'Could not stop the card');

/** Turn simple mode on or off (Settings → Mode, and the first-run checklist). */
export async function setSimpleMode(on: boolean): Promise<boolean> {
  try {
    const res = await api.put<{ settings: Settings }>('/settings', { simpleMode: on });
    if (app.state && res?.settings) app.state.settings = res.settings;
    toast('info', on ? 'Simple mode is on' : 'Full mode is on', on ? 'You prompt the AI yourself. Run a card from its board to give it a branch of its own.' : 'Autopilot is back. Start it when you are ready.');
    return true;
  } catch (e) {
    toast('error', 'Could not change the mode', msg(e));
    return false;
  }
}

/** Save the Cockpit's boxes as arranged (they are the same on every device). */
export async function saveCockpit(layout: CockpitLayout): Promise<boolean> {
  try {
    const saved = await api.put<CockpitLayout>('/cockpit', layout);
    if (app.state) app.state.cockpit = saved;
    return true;
  } catch (e) {
    toast('error', "Couldn't save the Cockpit", msg(e));
    return false;
  }
}

/** Back to the Cockpit Clauto comes with. */
export async function resetCockpit(): Promise<boolean> {
  try {
    await api.del('/cockpit');
    if (app.state) app.state.cockpit = null;
    return true;
  } catch (e) {
    toast('error', "Couldn't reset the Cockpit", msg(e));
    return false;
  }
}

/** Continue a card you ran yourself that stopped partway (you paused it, or it hit a limit). */
export const continueCard = (taskId: number) => cardAct('/autopilot/continue', { taskId }, ['Continuing the card', 'It picks up where it stopped, in the same chat.'], 'Could not continue the card');

/** What you set up to run a card yourself: your prompt, and the dial or the model you picked. */
export interface CardRun {
  prompt: string;
  dial: number;
  manual?: ManualOverride;
  provider?: Provider;
}

/** The model and the usage a card run would take, for the run dialog. Null when it can't be worked out. */
export async function cardEstimate(projectId: number, run: CardRun): Promise<EstimateResponse | null> {
  try {
    return await api.post<EstimateResponse>(`/projects/${projectId}/board/cards/estimate`, run);
  } catch {
    return null;
  }
}

/** Run a card yourself now, with your own prompt: it goes through Doing to Testing on a branch of its own. */
export async function runCard(projectId: number, card: { lane: string; index: number; title: string }, run: CardRun): Promise<boolean> {
  const key = `${projectId}:${card.lane}:${card.index}`;
  if (cardPending.runNext[key]) return false;
  cardPending.runNext[key] = true;
  try {
    await api.post(`/projects/${projectId}/board/cards/run`, { card, ...run });
    toast('info', 'Card running', `"${card.title}" is in Doing. It moves to Testing once its work is committed on its branch.`);
    return true;
  } catch (e) {
    toast('error', 'Could not run the card', msg(e));
    return false;
  } finally {
    delete cardPending.runNext[key];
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
