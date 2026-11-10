// Who may use the in-app terminal on this device, and which shells are running. Read from /api/terminal; the
// list then stays current from the app's event stream (app.terminals).
import { api } from './api.ts';
import { app } from './store.svelte.ts';
import type { TerminalOverview, TerminalSession } from '../../../shared/types.ts';

export const term = $state({ overview: null as TerminalOverview | null, loading: false, error: '' });

let pending: Promise<TerminalOverview | null> | null = null;

/** Ask again. Several callers at once share one request. */
export function loadTerminal(): Promise<TerminalOverview | null> {
  pending ??= (async () => {
    term.loading = true;
    try {
      const o = await api.get<TerminalOverview>('/terminal');
      term.overview = o;
      term.error = '';
      if (o.access.ok) app.terminals = o.sessions;
      return o;
    } catch (e) {
      term.error = (e as Error).message;
      return null;
    } finally {
      term.loading = false;
      pending = null;
    }
  })();
  return pending;
}

/** The running shells this device may see. */
export function terminalSessions(): TerminalSession[] {
  return term.overview?.access.ok ? (app.terminals ?? term.overview.sessions).filter((s) => !s.exited) : [];
}

export function sessionFor(projectId: number): TerminalSession | undefined {
  return terminalSessions().find((s) => s.projectId === projectId);
}

export async function setTerminalEnabled(enabled: boolean): Promise<{ ended: number }> {
  const r = await api.put<{ enabled: boolean; ended: number }>('/terminal/enabled', { enabled });
  await loadTerminal();
  return r;
}

export async function endTerminal(id: string) {
  await api.del(`/terminal/sessions/${encodeURIComponent(id)}`);
}
