import type { Preview, Project } from '../../../shared/types.ts';
import { api } from './api.ts';
import { app, previewWatchers, setPreview, toast } from './store.svelte.ts';

// Running a branch, or trying a finished card: the server checks the branch out on its own and starts
// the project's run commands there. The tab is opened on the click itself (so it isn't blocked as a popup) and
// sent to the app once the server knows its address.

const waiting = new Map<number, Window>();

export function previewFor(projectId: number): Preview | null {
  return app.state?.previews?.find((p) => p.projectId === projectId) ?? null;
}

/** A local address as seen from this device: a phone reaches the app at the same host as Clauto. */
export function reachable(url: string): string {
  try {
    const u = new URL(url);
    const local = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
    if (local(u.hostname) && !local(location.hostname)) u.hostname = location.hostname;
    return u.toString();
  } catch {
    return url;
  }
}

export function openPreview(p: Preview) {
  if (p.url) window.open(reachable(p.url), '_blank', 'noopener');
}

export async function tryCard(project: Project, ref: { branch?: string; cardId?: string }, title: string) {
  waiting.get(project.id)?.close();
  waiting.delete(project.id);
  const tab = project.runMode === 'desktop' ? null : window.open('', '_blank');
  const cmds = project.runCommands;
  if (tab) say(tab, `Starting ${title}…`, `Checking the branch out and running ${cmds.length > 1 ? `its ${cmds.length} run commands` : cmds[0]}.`);
  try {
    const p = await api.post<Preview>(`/projects/${project.id}/try`, ref);
    if (tab) waiting.set(project.id, tab);
    setPreview(project.id, p);
  } catch (e) {
    tab?.close();
    toast('error', 'Couldn’t start the app', (e as Error).message);
  }
}

export async function stopPreview(projectId: number) {
  waiting.get(projectId)?.close();
  waiting.delete(projectId);
  try {
    await api.del(`/projects/${projectId}/try`);
    setPreview(projectId, null);
  } catch (e) {
    toast('error', 'Couldn’t stop the app', (e as Error).message);
  }
}

previewWatchers.add((projectId, p) => {
  const tab = waiting.get(projectId);
  if (!tab) return;
  if (tab.closed || !p || p.mode === 'desktop' || p.state === 'error' || p.state === 'exited') {
    if (!tab.closed) tab.close();
    waiting.delete(projectId);
  } else if (p.url) {
    waiting.delete(projectId);
    tab.opener = null;
    tab.location.href = reachable(p.url);
  } else if (p.state === 'running') {
    say(tab, `${p.title} is starting…`, `It runs in ${p.dir}. This tab opens it as soon as it shows a web address.`);
  }
});

function say(tab: Window, title: string, body: string) {
  try {
    const d = tab.document;
    d.title = title;
    d.body.style.cssText = 'font: 15px/1.5 system-ui, sans-serif; padding: 32px; color: #666; background: Canvas';
    d.body.replaceChildren(Object.assign(d.createElement('h1'), { textContent: title, style: 'font-size: 18px; color: CanvasText' }), Object.assign(d.createElement('p'), { textContent: body }));
  } catch {
    // the tab has moved on
  }
}
