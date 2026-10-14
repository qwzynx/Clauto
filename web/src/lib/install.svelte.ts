/**
 * Installing Clauto as an app on this device. Chrome offers it only on a secure address (HTTPS or localhost), so on
 * a phone that opened a plain tailnet address the way there is the HTTPS one `tailscale serve` gives
 * (server/src/tailscale.ts, Settings → Access).
 */
import type { PhoneAccess } from '../../../shared/types.ts';
import { api } from './api.ts';
import { media } from './media.svelte.ts';
import { PREF, readPref, writePref } from './prefs.svelte.ts';
import { toast } from './store.svelte.ts';

/** Chrome's install offer, held so Clauto can show it from its own button. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const install = $state({
  /** The browser will show its install dialog from promptInstall(). */
  canPrompt: false,
  /** Running as the installed app (from the home screen). */
  installed: false,
  /** On a plain address that can't be installed: the secure one this device can reach, if there is one. */
  secureUrl: null as string | null,
});

let deferred: InstallPromptEvent | null = null;

if (typeof window !== 'undefined') {
  install.installed = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  // Registered before the app mounts (main.ts imports this first): Chrome may offer it right after the page loads.
  window.addEventListener('beforeinstallprompt', (e) => {
    // Clauto shows the offer itself (the Clauto menu, Settings → Access, a toast once on a phone).
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    install.canPrompt = true;
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    install.canPrompt = false;
    install.installed = true;
  });
}

/** Shows the browser's install dialog. False when there is none to show, or it was declined. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  // Each offer can be shown once; Chrome sends a new one if it is declined.
  deferred = null;
  install.canPrompt = false;
  await e.prompt();
  return (await e.userChoice).outcome === 'accepted';
}

let checked = false;
/**
 * On a plain (not secure) address, find the HTTPS address to install from. Only offered to a device on the tailnet
 * (trusted), the one kind sure to reach it; a LAN device with the PIN may not have Tailscale.
 */
export async function findSecureAddress() {
  if (checked || typeof window === 'undefined' || window.isSecureContext) return;
  checked = true;
  try {
    const [access, auth] = await Promise.all([
      api.get<PhoneAccess>('/phone-access'),
      fetch('/api/auth/status').then((r) => r.json() as Promise<{ trusted?: boolean }>),
    ]);
    // Only ever a plain https://host[:port] address: it becomes a link and a navigation.
    install.secureUrl = access.state === 'ready' && auth.trusted && /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(access.url) ? access.url : null;
  } catch {
    // Not set up, or Tailscale can't be asked: nothing to offer.
  }
}

let offered = false;
/**
 * Once per phone, a toast offering to install: Chrome's own banner is held back for Clauto's button, so say it once.
 * Waits until the page has settled, and never on the installed app or a computer.
 */
export function offerInstall() {
  if (offered || install.installed || !media.coarse || readPref(PREF.installOffered, false)) return;
  if (install.canPrompt) {
    offered = true;
    writePref(PREF.installOffered, true);
    toast('info', 'Install Clauto as an app', 'It opens full screen from your home screen, and can show the live status.', {
      action: { label: 'Install', run: () => void promptInstall() },
    });
  } else if (install.secureUrl) {
    offered = true;
    writePref(PREF.installOffered, true);
    const url = install.secureUrl;
    toast('info', 'Install Clauto as an app', 'Open its secure address, then tap Install.', {
      action: { label: 'Open', run: () => location.assign(url) },
    });
  }
}
