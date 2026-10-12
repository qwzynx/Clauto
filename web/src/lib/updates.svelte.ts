import type { UpdateStatus } from '../../../shared/types.ts';
import { api } from './api.ts';
import { app, toast } from './store.svelte.ts';
import { UpdateReload } from './update-reload.ts';
import { reloadFresh } from './reload.ts';

export const updateRequest = $state({ pending: false });
const reloadedKey = 'clauto.update-reloaded';

/** Keep the completion message through the navigation that loads the new bundle. */
export function announceUpdate() {
  try {
    const updatedAt = Number(sessionStorage.getItem(reloadedKey));
    sessionStorage.removeItem(reloadedKey);
    if (updatedAt && Date.now() - updatedAt < 5 * 60_000) toast('info', 'Clauto updated', 'The app restarted and loaded the latest build.');
  } catch {
    // Storage may be disabled; reloading the updated UI still works.
  }
}

function receive(status: UpdateStatus) {
  if (app.state) app.state.update = status;
}

export async function checkUpdates(startup = false) {
  if (updateRequest.pending) return;
  updateRequest.pending = true;
  try {
    const status = await api.post<UpdateStatus>('/updates/check', { startup });
    receive(status);
    if (!startup && status.state === 'error') toast('error', 'Could not check for updates', status.error ?? '');
  } catch (e) {
    if (!startup) toast('error', 'Could not check for updates', (e as Error).message);
  } finally {
    updateRequest.pending = false;
  }
}

export async function installUpdate() {
  if (updateRequest.pending) return;
  updateRequest.pending = true;
  try {
    receive(await api.post<UpdateStatus>('/updates/install'));
  } catch (e) {
    toast('error', 'Could not update Clauto', (e as Error).message);
  } finally {
    updateRequest.pending = false;
  }
}

const updateReload = new UpdateReload(() => {
  // Navigation is network-first. Refresh the worker too, but do not let a stuck worker check hold up the new UI.
  if ('serviceWorker' in navigator) void navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
  try { sessionStorage.setItem(reloadedKey, String(Date.now())); } catch { /* optional completion message */ }
  reloadFresh();
});

export const observeUpdate = (status: UpdateStatus) => updateReload.observe(status);
