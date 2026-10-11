import type { UpdateStatus } from '../../../shared/types.ts';
import { api } from './api.ts';
import { app, toast } from './store.svelte.ts';

export const updateRequest = $state({ pending: false });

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

let awaitingRestart = false;
let reloading = false;
/** The new server starts with an idle status. Reload its new HTML and hashed assets after reconnecting. */
export function observeUpdate(status: UpdateStatus) {
  if (status.state === 'updating' || status.state === 'restarting') awaitingRestart = true;
  else if (status.state === 'error') awaitingRestart = false;
  else if (awaitingRestart && !reloading) {
    reloading = true;
    // The service worker uses network-first navigation; refresh it as well if installed.
    const worker = 'serviceWorker' in navigator
      ? navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {})
      : Promise.resolve();
    void worker.finally(() => location.reload());
  }
}
