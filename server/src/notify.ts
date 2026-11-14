import { execFile } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMac, isWin } from './platform.ts';
import type { Hub } from './hub.ts';
import type { Settings } from '../../shared/types.ts';
import type { Notice, UrlNotifier } from './urlNotify.ts';

export type NotifyKind = 'blocked' | 'testing' | 'done' | 'limits' | 'errors' | 'info' | 'usage';

/** What a notification can say besides its title and one-line body, for the channels with room for it. */
export interface NoticeMore {
  /** The project it is about (a tag on ntfy). */
  project?: string | null;
  /** The page in Clauto a tap opens. */
  path?: string;
  /** Lines in place of the body where there is room: ntfy and the desktop. */
  lines?: (string | null | undefined | false)[];
  /** For ntfy and webhooks, in place of the kind's own (see Notice in urlNotify.ts). */
  emoji?: string;
  priority?: number;
  tags?: string[];
  event?: string;
}

/**
 * Every notification goes out through here: the in-app toast always; then, for each event switched on in
 * Settings → Notifications, this computer's desktop, the phone's live status (onAlert) and a URL such as ntfy.
 */
export class Notifier {
  private hub: Hub;
  private settings: () => Settings;
  /** Each event that is switched on, whether or not desktop notifications are: the phone's live status shows it. */
  onAlert: ((kind: NotifyKind | 'security', title: string, body: string) => void) | null = null;
  /** The URL channel (ntfy or a webhook), when the app has one. */
  url: UrlNotifier | null = null;

  constructor(hub: Hub, settings: () => Settings) {
    this.hub = hub;
    this.settings = settings;
  }

  send(kind: NotifyKind, title: string, body: string, more: NoticeMore = {}) {
    const s = this.settings().notifications;
    const level = kind === 'blocked' || kind === 'errors' ? 'error' : kind === 'limits' ? 'warn' : 'info';
    this.hub.send({ type: 'toast', level, title, body });
    if (!s[kind]) return;
    this.onAlert?.(kind, title, body);
    const n = notice(kind, title, body, more);
    this.url?.send(n);
    if (!s.desktop || process.env.CLAUTO_NO_DESKTOP) return;
    desktopNotify(n, kind === 'blocked' || kind === 'errors');
  }

  /**
   * Something you'd want to know about even with every event switched off, such as a shell opened from another
   * device: shown in the app, on the phone's live status, at the URL, and on the desktop when desktop notifications are on.
   */
  security(title: string, body: string, more: NoticeMore = {}) {
    this.hub.send({ type: 'toast', level: 'warn', title, body });
    this.onAlert?.('security', title, body);
    const n = notice('security', title, body, more);
    this.url?.send(n);
    if (!this.settings().notifications.desktop || process.env.CLAUTO_NO_DESKTOP) return;
    desktopNotify(n, false);
  }
}

function notice(kind: Notice['kind'], title: string, body: string, more: NoticeMore): Notice {
  const lines = (more.lines ?? []).filter((l): l is string => typeof l === 'string' && !!l.trim());
  const { emoji, priority, tags, event } = more;
  return {
    kind,
    title,
    body,
    ...(lines.length ? { lines } : {}),
    project: more.project ?? null,
    ...(more.path ? { path: more.path } : {}),
    ...(emoji ? { emoji } : {}),
    ...(priority ? { priority } : {}),
    ...(tags?.length ? { tags } : {}),
    ...(event ? { event } : {}),
  };
}

// Windows toast through PowerShell. Title and body come in through the environment, never the script text.
const TOAST_PS = `
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$t = $x.GetElementsByTagName('text')
$null = $t.Item(0).AppendChild($x.CreateTextNode($env:CLAUTO_TITLE))
$null = $t.Item(1).AppendChild($x.CreateTextNode($env:CLAUTO_BODY))
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x))
`;

/** Clauto's own icon, so the notification looks like it comes from Clauto rather than a generic info sign. */
const ICON = join(process.env.CLAUTO_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '../..'), 'web/public/icon-192.png');

function desktopNotify(n: Notice, urgent: boolean) {
  // A missing notifier or no desktop session is fine: the in-app toast already went out.
  const ignore = () => {};
  const title = n.project && !n.title.includes(n.project) ? `${n.title} · ${n.project}` : n.title;
  const body = (n.lines?.length ? n.lines.join('\n') : n.body).slice(0, 600);
  if (isMac) {
    execFile('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, body], ignore);
  } else if (isWin) {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', TOAST_PS], { env: { ...process.env, CLAUTO_TITLE: title, CLAUTO_BODY: body }, windowsHide: true }, ignore);
  } else {
    // desktop-entry groups it under Clauto in GNOME and KDE (the launcher installs clauto.desktop).
    execFile('notify-send', ['-a', 'Clauto', '-u', urgent ? 'critical' : 'normal', '-i', ICON, '-h', 'string:desktop-entry:clauto', title, body], ignore);
  }
}
