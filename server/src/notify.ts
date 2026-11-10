import { execFile } from 'node:child_process';
import { isMac, isWin } from './platform.ts';
import type { Hub } from './hub.ts';
import type { Settings } from '../../shared/types.ts';

export type NotifyKind = 'blocked' | 'testing' | 'done' | 'limits' | 'errors' | 'info';

export class Notifier {
  private hub: Hub;
  private settings: () => Settings;
  /** Each event that is switched on, whether or not desktop notifications are: the phone's live status shows it. */
  onAlert: ((kind: NotifyKind | 'security', title: string, body: string) => void) | null = null;

  constructor(hub: Hub, settings: () => Settings) {
    this.hub = hub;
    this.settings = settings;
  }

  send(kind: NotifyKind, title: string, body: string) {
    const s = this.settings().notifications;
    const level = kind === 'blocked' || kind === 'errors' ? 'error' : kind === 'limits' ? 'warn' : 'info';
    this.hub.send({ type: 'toast', level, title, body });
    const enabled = kind === 'info' ? false : s[kind];
    if (enabled) this.onAlert?.(kind, title, body);
    if (!s.desktop || !enabled || process.env.CLAUTO_NO_DESKTOP) return;
    desktopNotify(title, body, kind === 'blocked' || kind === 'errors');
  }

  /**
   * Something you'd want to know about even with every event switched off, such as a shell opened from another
   * device: shown in the app, on the phone's live status, and on the desktop when desktop notifications are on.
   */
  security(title: string, body: string) {
    this.hub.send({ type: 'toast', level: 'warn', title, body });
    this.onAlert?.('security', title, body);
    if (!this.settings().notifications.desktop || process.env.CLAUTO_NO_DESKTOP) return;
    desktopNotify(title, body, false);
  }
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

function desktopNotify(title: string, body: string, urgent: boolean) {
  // A missing notifier or no desktop session is fine: the in-app toast already went out.
  const ignore = () => {};
  if (isMac) {
    execFile('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, body], ignore);
  } else if (isWin) {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', TOAST_PS], { env: { ...process.env, CLAUTO_TITLE: title, CLAUTO_BODY: body }, windowsHide: true }, ignore);
  } else {
    execFile('notify-send', ['-a', 'Clauto', '-u', urgent ? 'critical' : 'normal', '-i', 'dialog-information', title, body], ignore);
  }
}
