/**
 * The one implementation of each shared mutation (Now panel, status popover/sheet, palette, lists).
 * Each sets `pending` while in flight, toasts on failure (and where useful on success), and
 * resolves to true on success. They never throw.
 */
import { PROVIDER_SHORT, type AutopilotEffort, type AutopilotProvider, type AutopilotStatus, type Project, type Provider, type WidgetStatus } from '../../../shared/types.ts';
import { api } from './api.ts';
import { app, pending, toast } from './store.svelte.ts';

export { pending };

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
    else if (action === 'stop') toast('info', 'Stopping the current task');
    else if (action === 'pause-after') toast('info', 'Autopilot stops after this task', 'The current card finishes first; no new card is picked up.');
    return true;
  } catch (e) {
    toast('error', 'Could not change autopilot', msg(e));
    return false;
  } finally {
    pending.autopilot = null;
  }
}

/** How hard autopilot works from the next card on. */
export async function setAutopilotEffort(effort: AutopilotEffort): Promise<boolean> {
  try {
    await api.post('/autopilot/effort', { effort });
    return true;
  } catch (e) {
    toast('error', 'Could not change the autopilot effort', msg(e));
    return false;
  }
}

/** Which account autopilot runs cards on, from the next card on. */
export async function setAutopilotProvider(provider: AutopilotProvider): Promise<boolean> {
  try {
    const status = await api.post<AutopilotStatus>('/autopilot/provider', { provider });
    // Shown at once, not when the next state push arrives.
    if (app.state) app.state.autopilot = status;
    return true;
  } catch (e) {
    toast('error', 'Could not change the autopilot provider', msg(e));
    return false;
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
