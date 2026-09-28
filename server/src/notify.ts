import { execFile } from 'node:child_process';
import type { Hub } from './hub.ts';
import type { Settings } from '../../shared/types.ts';

export type NotifyKind = 'blocked' | 'testing' | 'done' | 'limits' | 'errors' | 'info';

export class Notifier {
  private hub: Hub;
  private settings: () => Settings;

  constructor(hub: Hub, settings: () => Settings) {
    this.hub = hub;
    this.settings = settings;
  }

  send(kind: NotifyKind, title: string, body: string) {
    const s = this.settings().notifications;
    const level = kind === 'blocked' || kind === 'errors' ? 'error' : kind === 'limits' ? 'warn' : 'info';
    this.hub.send({ type: 'toast', level, title, body });
    const enabled = kind === 'info' ? false : s[kind];
    if (!s.desktop || !enabled || process.env.CLAUTO_NO_DESKTOP) return;
    const urgency = kind === 'blocked' || kind === 'errors' ? 'critical' : 'normal';
    execFile('notify-send', ['-a', 'Clauto', '-u', urgency, '-i', 'dialog-information', title, body], () => {
      // notify-send missing or no session bus: the in-app toast still went out
    });
  }
}
