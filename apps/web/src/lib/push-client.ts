/**
 * This browser's side of notifications: can it show them, what did the person allow, and the
 * browser's own notification address (a Web Push subscription) for this site. No API calls here;
 * src/data/api.ts combines this with the server.
 *
 * The service worker (public/sw.js) shows, closes and opens notifications, and answers the one
 * "Share into DashLamp" request. It caches nothing, so it can never serve an old page.
 */
import { BRAND } from './brand';

/** What this browser can do about notifications, before asking the person anything. */
export type PushEnvironment =
  /** Service worker, Push API and notifications all present on a secure page. */
  | 'supported'
  /** iPhone or iPad, in a Safari tab: only an app added to the Home Screen gets notifications. */
  | 'ios_install'
  /** iPhone or iPad, in another browser: adding to the Home Screen with notifications needs Safari. */
  | 'ios_other_browser'
  | 'unsupported';

export type DevicePlatform = 'ios' | 'android' | 'desktop';

const WORKER_URL = '/sw.js';

function ua(): string {
  return typeof navigator === 'undefined' ? '' : navigator.userAgent;
}

/** iPhone, iPod or iPad (an iPad asking for desktop pages says "Macintosh" but has a touch screen). */
export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(ua()) || (/Macintosh/.test(ua()) && navigator.maxTouchPoints > 1);
}

/** Running as an app opened from the Home Screen (or an installed app elsewhere). */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
}

export function devicePlatform(): DevicePlatform {
  if (isIos()) return 'ios';
  return /Android/.test(ua()) ? 'android' : 'desktop';
}

export function pushEnvironment(): PushEnvironment {
  if (typeof window === 'undefined') return 'unsupported';
  if (isIos() && !isStandalone()) {
    // Chrome, Firefox, Edge, Opera and the Google app on iOS name themselves in the user agent.
    return /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua()) ? 'ios_other_browser' : 'ios_install';
  }
  const ok = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return ok ? 'supported' : 'unsupported';
}

/** 'default' means not asked yet (or the person closed the question without answering). */
export function permission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

/**
 * Asks the person. Must be the first thing a button's click handler does: browsers (Safari above
 * all) only ask in direct response to a tap.
 */
export function askPermission(): Promise<NotificationPermission> {
  if (typeof Notification === 'undefined') return Promise.resolve('denied');
  // Old Safari only had the callback form; it returns undefined instead of a promise.
  return new Promise((resolve) => {
    const maybe = Notification.requestPermission((p) => resolve(p));
    if (maybe && typeof maybe.then === 'function') void maybe.then(resolve, () => resolve('denied'));
  });
}

/**
 * The worker, registered once per page load. updateViaCache 'none': the browser always asks the
 * server for /sw.js itself (which is also sent with no-store), never a kept copy.
 */
let registering: Promise<ServiceWorkerRegistration> | null = null;
export function workerRegistration(): Promise<ServiceWorkerRegistration> {
  if (!registering) {
    registering = navigator.serviceWorker
      .register(WORKER_URL, { scope: '/', updateViaCache: 'none' })
      .then(() => navigator.serviceWorker.ready)
      .catch((err: unknown) => {
        registering = null;
        throw err;
      });
  }
  return registering;
}

/** The address this browser has now, without registering anything. */
export async function existingSubscription(): Promise<PushSubscription | null> {
  if (pushEnvironment() !== 'supported') return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

function b64url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  let bin = '';
  for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The server key (base64url) an address was made for. */
export function serverKeyOf(sub: PushSubscription): string {
  return b64url(sub.options.applicationServerKey);
}

/**
 * An address made for `serverKey`. An address this browser already has for the same key is kept;
 * one made for another key (the server's keys changed) is dropped first, because a browser holds
 * only one per site. Needs permission already granted.
 */
export async function subscribe(serverKey: string): Promise<PushSubscription> {
  const reg = await workerRegistration();
  const current = await reg.pushManager.getSubscription();
  if (current) {
    if (serverKeyOf(current) === serverKey) return current;
    await current.unsubscribe().catch(() => false);
  }
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(serverKey) });
}

/** Drops this browser's address, if it has one. Never throws. */
export async function unsubscribe(): Promise<void> {
  try {
    const sub = await existingSubscription();
    await sub?.unsubscribe();
  } catch {
    // Nothing more to do: an address the server still holds is removed when a push to it fails.
  }
}

/** The three values the server needs, as base64url without padding. */
export function subscriptionKeys(sub: PushSubscription): { endpoint: string; p256dh: string; auth: string } {
  return { endpoint: sub.endpoint, p256dh: b64url(sub.getKey('p256dh')), auth: b64url(sub.getKey('auth')) };
}

// The device this browser turned notifications on for. Kept so that the app can renew the address
// when the browser changes it, and remove it when this browser signs out.
const WANTED_KEY = `${BRAND.storagePrefix}-notify-device`;

export function rememberWanted(deviceId: string): void {
  try {
    localStorage.setItem(WANTED_KEY, deviceId);
  } catch {
    // No storage: the address is simply not renewed automatically.
  }
}

export function wantedDevice(): string | null {
  try {
    return localStorage.getItem(WANTED_KEY);
  } catch {
    return null;
  }
}

export function forgetWanted(): void {
  try {
    localStorage.removeItem(WANTED_KEY);
  } catch {
    // Ignore.
  }
}
