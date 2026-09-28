import type { PushEvent } from '../../shared/types.ts';

/** Fan-out of live events to every connected browser (SSE). */
export class Hub {
  private clients = new Set<(e: PushEvent) => void>();

  subscribe(fn: (e: PushEvent) => void): () => void {
    this.clients.add(fn);
    return () => this.clients.delete(fn);
  }

  send(e: PushEvent) {
    for (const fn of this.clients) {
      try {
        fn(e);
      } catch {
        // a broken client is removed when its stream closes
      }
    }
  }

  get size() {
    return this.clients.size;
  }
}
