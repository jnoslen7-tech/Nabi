/**
 * Web Push turn alerts, client side.
 *
 * Why Web Push (and not in-page notifications or vibration): iOS Safari has no
 * Vibration API, and iOS only delivers web notifications to a Home Screen web
 * app through real Web Push. In-page `new Notification()` also dies with the
 * tab. So the server sends the alert (see supabase/functions/send-turn-push)
 * and public/sw.js shows it.
 *
 * The on/off preference is per DEVICE, not per seat: player ids are per room,
 * so the subscription is re-registered for every room this device joins.
 */
import type { GameBackend, PushRegistration } from '../backend';
import { vapidPublicKey } from './supabase';

export type TurnAlertState =
  /** Demo mode, or VAPID key not configured: hide the feature. */
  | 'unavailable'
  /** This browser can't do Web Push (or iOS older than 16.4). */
  | 'unsupported'
  /** iOS/iPadOS Safari tab: must Add to Home Screen first. */
  | 'ios-install'
  /** Supported; permission not asked yet. */
  | 'ask'
  | 'denied'
  | 'granted';

const PREF_KEY = 'hanabi-turn-alerts';
const SW_READY_TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------------------
// Platform
// ---------------------------------------------------------------------------

export function isIOS(): boolean {
  const ua = navigator.userAgent;
  // iPadOS 13+ reports itself as a Mac; touch support gives it away.
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** Running as an installed (Home Screen / standalone) app. */
export function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** iPhone/iPad in a Safari tab, where push can't work until the app is installed. */
export function isIOSBrowserTab(): boolean {
  return isIOS() && !isStandalone();
}

function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function turnAlertState(backend: GameBackend): TurnAlertState {
  if (!backend.supportsPush || !vapidPublicKey) return 'unavailable';
  if (isIOSBrowserTab()) return 'ios-install';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  return 'ask';
}

// ---------------------------------------------------------------------------
// Device preference
// ---------------------------------------------------------------------------

export function loadTurnAlertsPref(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) === 'on';
  } catch {
    return false;
  }
}

function saveTurnAlertsPref(on: boolean): void {
  try {
    localStorage.setItem(PREF_KEY, on ? 'on' : 'off');
  } catch {
    /* private mode: the preference just won't persist */
  }
}

// ---------------------------------------------------------------------------
// Service worker + subscription
// ---------------------------------------------------------------------------

/** Register the push-only service worker (no caching; see public/sw.js). */
export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || !vapidPublicKey) return;
  navigator.serviceWorker.register('/sw.js').catch(() => {
    /* no service worker → no turn alerts; the game itself is unaffected */
  });
}

function swReady(): Promise<ServiceWorkerRegistration> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      window.setTimeout(() => reject(new Error('Service worker did not start')), SW_READY_TIMEOUT_MS),
    ),
  ]);
}

function base64UrlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

/** The device's push subscription for our VAPID key: existing, or a new one. */
async function getSubscription(create: boolean): Promise<PushSubscription | null> {
  const reg = await swReady();
  const key = base64UrlToBytes(vapidPublicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    // VAPID key was rotated: the old subscription can't receive our pushes.
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  if (!sub && create) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key.buffer as ArrayBuffer });
  }
  return sub;
}

function toRegistration(sub: PushSubscription): PushRegistration {
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) throw new Error('Push subscription is missing its keys');
  return { endpoint: json.endpoint, p256dh, auth };
}

export interface Seat {
  roomCode: string;
  playerId: string;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/**
 * Turn alerts on, from a tap. The permission prompt is requested first, before
 * any await, because iOS only shows it in direct response to a user gesture.
 */
export async function enableTurnAlerts(backend: GameBackend, seat: Seat): Promise<TurnAlertState> {
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'ask';
  const sub = await getSubscription(true);
  if (!sub) throw new Error('Could not subscribe to notifications');
  await backend.registerPush(seat.roomCode, seat.playerId, toRegistration(sub));
  saveTurnAlertsPref(true);
  return 'granted';
}

/**
 * Turn alerts off for this device: unregister this seat, then drop the
 * browser subscription itself so seats in other rooms stop too (the server
 * deletes their rows the first time the push service answers 410).
 */
export async function disableTurnAlerts(backend: GameBackend, seat: Seat): Promise<void> {
  saveTurnAlertsPref(false);
  const sub = await getSubscription(false).catch(() => null);
  if (!sub) return;
  try {
    await backend.unregisterPush(seat.roomCode, seat.playerId, sub.endpoint);
  } finally {
    await sub.unsubscribe().catch(() => undefined);
  }
}

/**
 * After every create / join / rejoin: if this device has turn alerts on,
 * attach its subscription to the new seat. Silent and best-effort.
 */
export async function syncTurnAlerts(backend: GameBackend, seat: Seat): Promise<void> {
  if (!loadTurnAlertsPref() || turnAlertState(backend) !== 'granted') return;
  try {
    // Permission is already granted, so (re)subscribing needs no gesture.
    const sub = await getSubscription(true);
    if (sub) await backend.registerPush(seat.roomCode, seat.playerId, toRegistration(sub));
  } catch {
    /* best-effort: the game works without alerts */
  }
}

/** The service worker asks an open window to show a room after a notification tap. */
export function onOpenRoomRequest(handler: (roomCode: string) => void): () => void {
  if (!('serviceWorker' in navigator)) return () => undefined;
  const listener = (e: MessageEvent) => {
    const data = e.data as { type?: string; roomCode?: unknown } | null;
    if (data?.type === 'hanabi:open-room' && typeof data.roomCode === 'string' && data.roomCode) {
      handler(data.roomCode.toUpperCase());
    }
  };
  navigator.serviceWorker.addEventListener('message', listener);
  return () => navigator.serviceWorker.removeEventListener('message', listener);
}
