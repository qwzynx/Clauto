/**
 * The live status notification on this device: a Web Push subscription the server sends the status to (see
 * server/src/live.ts), drawn by the service worker (public/sw.js). Needs HTTPS (or localhost) and the service
 * worker, which only runs in a build, not under the dev server.
 */
import { api } from './api.ts';

/** 'dev': under the dev server, where no service worker runs. */
export type LiveState = 'on' | 'off' | 'denied' | 'needs-https' | 'unsupported' | 'dev';

const TAG = 'clauto-status';

const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** The service worker, once it is running (on a first visit it is still being installed). */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!supported() || import.meta.env.DEV) return null;
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), 10_000));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}

const keyBytes = (b64u: string) => Uint8Array.from(atob(b64u.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sameKey = (sub: PushSubscription, key: Uint8Array) => {
  const k = sub.options.applicationServerKey;
  return !!k && new Uint8Array(k).every((b, i) => b === key[i]) && k.byteLength === key.length;
};

/** Whether this device shows the live status, and if not, whether it could. */
export async function liveState(): Promise<LiveState> {
  if (!supported()) return 'unsupported';
  if (!window.isSecureContext) return 'needs-https';
  if (import.meta.env.DEV) return 'dev';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await registration();
  if (!reg) return 'unsupported';
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return 'off';
  // Known to this server: tell it again if not (its data was cleared, or a send found it gone), so it stays on.
  const { subscribed } = await api.post<{ subscribed: boolean }>('/push/check', { endpoint: sub.endpoint });
  if (!subscribed && Notification.permission === 'granted') await api.post('/push/subscribe', { subscription: sub.toJSON() });
  return 'on';
}

/** Asks for permission, subscribes, and hands the subscription to the server, which shows the status at once. */
export async function liveOn(): Promise<LiveState> {
  const reg = await registration();
  if (!reg) return 'unsupported';
  if ((await Notification.requestPermission()) !== 'granted') return Notification.permission === 'denied' ? 'denied' : 'off';
  const { publicKey } = await api.get<{ publicKey: string }>('/push/key');
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // Made for another key (Clauto's data was reset): the push service would refuse what this server signs.
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api.post('/push/subscribe', { subscription: sub.toJSON() });
  return 'on';
}

/** Stops the pushes to this device and takes the notification away. */
export async function liveOff(): Promise<LiveState> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api.post('/push/unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  for (const n of (await reg?.getNotifications({ tag: TAG })) ?? []) n.close();
  return 'off';
}
