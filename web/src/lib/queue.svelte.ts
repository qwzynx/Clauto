/**
 * One shared read of autopilot's queue (GET /api/queue), for the Cockpit's console and the Queue page.
 * `useQueue()` is called from a component's script: it refreshes when that page mounts and whenever something that
 * changes the queue happens. Requests never overlap, and data that is already there stays on screen meanwhile.
 */
import type { QueueView } from '../../../shared/types.ts';
import { api } from './api.ts';
import { app } from './store.svelte.ts';

export const queue = $state({
  view: null as QueueView | null,
  error: null as string | null,
  /** A request is in flight (with `view` null this is the first load: show a skeleton). */
  loading: false,
});

/** In-flight card actions (skip, steer, run next); re-exported by lib/actions.ts. */
export const cardPending = $state({
  skip: false,
  steer: false,
  /** Take as it is, leave out the check, switch model, take a note back, stop a waiting card: one at a time. */
  act: false,
  /** "projectId:lane:index" -> a Run next request is in flight */
  runNext: {} as Record<string, boolean>,
});

let inflight = false;
let again = false;

/** Read the queue again. A refresh asked for while one is running runs once, right after it. */
export async function refreshQueue(): Promise<void> {
  if (inflight) {
    again = true;
    return;
  }
  inflight = true;
  queue.loading = true;
  try {
    do {
      again = false;
      try {
        queue.view = await api.get<QueueView>('/queue');
        queue.error = null;
      } catch (e) {
        queue.error = e instanceof Error ? e.message : String(e);
      }
    } while (again);
  } finally {
    inflight = false;
    queue.loading = false;
  }
}

/** Keeps the queue fresh for as long as the calling component is mounted. */
export function useQueue() {
  $effect(() => {
    const s = app.state;
    // Everything that changes what autopilot would take next, as one key; the first run is the mount.
    void [
      app.lastBoardEvent?.id,
      s?.autopilot.mode,
      s?.autopilot.current?.taskId,
      s?.autopilot.reason,
      s?.projects.map((p) => `${p.id}:${p.enabled ? 1 : 0}`).join(','),
    ].join('|');
    void refreshQueue();
  });
}
