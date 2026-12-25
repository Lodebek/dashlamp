/*
 * DashLamp notifications worker. It does four things and nothing else:
 *   push                     show the notification the server sent, or close one ("clear"); any push
 *                            may carry `badge`, the count for the app icon
 *   notificationclick        open the session's page, reusing a window of this app if one is open; or, for
 *                            the "Mark read" button on a result, mark it read and open nothing
 *   pushsubscriptionchange   get a new address from the browser (the app registers it next time
 *                            it opens; this worker makes no network calls of its own)
 *   fetch, one request       "Share into DashLamp": take the shared text on the device and open New
 *                            session with it after the `#`, which never leaves the device
 *
 * No Cache Storage, on purpose: pages always come fresh from the server. The fetch listener below answers
 * only the share request and leaves every other request alone; Chrome wants one before it offers to
 * install the app. The one network call this file makes is "Mark read" on a result notification (markRead), a request the
 * signed-in person asked for with a tap.
 * After each push it keeps a short record on the device (see keepRecord), which Settings shows.
 *
 * This file is served with Cache-Control: no-store and registered with updateViaCache 'none'.
 *
 * Every push that is not a "clear" shows a notification, whatever it contains: Safari revokes a
 * subscription that receives pushes which show nothing. The server never sends a clear to Safari.
 */
'use strict';

const FALLBACK_TITLE = 'DashLamp';
const FALLBACK_BODY = 'A session needs you.';
const FALLBACK_RESULT_BODY = 'A session has a result for you.';
const SESSION_URL = /^\/app\/session\/[0-9a-fA-F-]{36}$/;
/** The generation of the app's own code the server accepts (src/lib/page-version.ts; a test keeps them equal). */
const PAGE_VERSION = 2;
const SESSION_ID = /^[0-9a-fA-F-]{36}$/;
const SESSION_TAG = /^session-[0-9a-fA-F-]{36}$/;
/** The record of pushes received (src/lib/push-record.ts reads it; a test keeps these equal). */
const RECORD_DB = 'dashlamp-notification-record';
const RECORD_STORE = 'entries';
const RECORD_KEEP = 30;
/** The longest the record may hold a push event open. */
const RECORD_WAIT_MS = 2000;

self.addEventListener('install', () => {
  // A new version takes over at once; it holds no state that could be lost.
  self.skipWaiting();
});

// Answers one request, the share target's POST (app/manifest.ts). Every other request goes to the
// network exactly as it would without a worker.
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!request || request.method !== 'POST') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname !== '/app/share') return;
  event.respondWith(openNewSession(request));
});

async function openNewSession(request) {
  let words = '';
  try {
    const form = await request.formData();
    const parts = ['title', 'text', 'url'].map((k) => form.get(k)).filter((v) => typeof v === 'string' && v.trim() !== '');
    words = [...new Set(parts)].join('\n').slice(0, 4000);
  } catch {
    words = ''; // unreadable: open the page with an empty box
  }
  return Response.redirect(self.location.origin + '/app/new' + (words ? '#shared=' + encodeURIComponent(words) : ''), 303);
}

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function text(value, max) {
  return typeof value === 'string' && value.trim() !== '' ? value.slice(0, max) : null;
}

/** Only this app's own session pages; anything else opens the app's home. */
function safeUrl(value) {
  return typeof value === 'string' && SESSION_URL.test(value) ? value : '/app';
}

function safeTag(value) {
  return typeof value === 'string' && SESSION_TAG.test(value) ? value : null;
}

/**
 * The count on the app icon (needs you + failed + new, worked out by the server), when the push
 * carries one. Browsers without the Badging API are left alone; nothing here can throw.
 */
async function applyBadge(data) {
  try {
    const n = data && data.badge;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return;
    const nav = self.navigator;
    if (!nav) return;
    if (n > 0 && typeof nav.setAppBadge === 'function') await nav.setAppBadge(n);
    else if (n === 0 && typeof nav.clearAppBadge === 'function') await nav.clearAppBadge();
  } catch {
    // No badge is better than no notification.
  }
}

function kindOf(data) {
  const type = data && data.type;
  if (type === 'wait') return 'needs';
  return type === 'result' || type === 'clear' || type === 'test' ? type : 'other';
}

/**
 * Appends one line to the on-device record and drops all but the newest ones: when, what kind, and
 * what was done. No titles, words, ids or tags, and nothing is sent anywhere. It runs after the
 * notification has been dealt with, always resolves, and never waits long.
 */
function keepRecord(entry) {
  return new Promise((resolve) => {
    try {
      if (typeof setTimeout === 'function') setTimeout(resolve, RECORD_WAIT_MS);
      const open = self.indexedDB.open(RECORD_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(RECORD_STORE, { autoIncrement: true });
      open.onerror = () => resolve();
      open.onsuccess = () => {
        try {
          const db = open.result;
          const done = () => {
            db.close();
            resolve();
          };
          const tx = db.transaction(RECORD_STORE, 'readwrite');
          tx.oncomplete = done;
          tx.onabort = done;
          const store = tx.objectStore(RECORD_STORE);
          store.add(entry);
          const keys = store.getAllKeys();
          keys.onsuccess = () => {
            for (const key of keys.result.slice(0, -RECORD_KEEP)) store.delete(key);
          };
        } catch {
          resolve();
        }
      };
    } catch {
      resolve(); // no storage: nothing is kept
    }
  });
}

/** Shows or closes what the push says. Returns what was done, for the record. */
async function onPush(data) {
  await applyBadge(data);
  if (data && data.type === 'clear') {
    const tag = safeTag(data.tag);
    let closed = 0;
    if (tag) {
      const shown = await self.registration.getNotifications({ tag });
      for (const n of shown) n.close();
      closed = shown.length;
    }
    return { shown: false, closed };
  }
  const tag = safeTag(data && data.tag);
  // Level 1 (the person is wanted: Needs you, Failed, a watched session, the test) is as loud as a
  // web notification may be. Level 2 (a result worth knowing) arrives quietly. An absent level is 1.
  const quiet = !!data && data.level === 2;
  const options = {
    body: text(data && data.body, 200) || (data && data.type === 'result' ? FALLBACK_RESULT_BODY : FALLBACK_BODY),
    // No `icon` and no `image`: on Android an icon becomes a large picture on the right that takes a
    // third of the notification's width from the words. Only the small status-bar glyph is set.
    // A single-colour image: Android paints it in the status bar, where a full-colour icon is a white blob.
    badge: '/icons/badge-96.png',
    timestamp: Date.now(),
    // `at`: when it was shown, for the app's tidying on open (not every browser reports `timestamp`).
    data: { url: safeUrl(data && data.url), at: Date.now() },
  };
  if (quiet) {
    options.silent = true; // no sound and no vibration (a vibrate pattern here would be an error)
  } else {
    options.silent = false;
    options.vibrate = [220, 110, 220];
    options.requireInteraction = true; // stays until it is tapped or dismissed
  }
  // "Mark read" on a result (Finished, Failed): one button, and only when the push names the finish it
  // is for. A Needs you has no button: it is answered in the app. Tapping the body opens the session.
  const finish = data && data.mark_finished_at;
  if (tag && data && data.type === 'result' && Number.isInteger(finish) && finish > 0) {
    options.actions = [{ action: 'read', title: 'Mark read' }];
    options.data.mark = { session: tag.slice('session-'.length), finishedAt: finish };
  }
  if (tag) {
    // One notification per session: a newer one replaces it, and (level 1) buzzes again.
    options.tag = tag;
    options.renotify = !quiet;
  }
  await self.registration.showNotification(text(data && data.title, 80) || FALLBACK_TITLE, options);
  return { shown: true, level: quiet ? 2 : 1 };
}

self.addEventListener('push', (event) => {
  let data = null;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null; // not JSON: still show something (see the note at the top)
  }
  const at = Date.now();
  event.waitUntil(
    onPush(data)
      .catch(async () => {
        await self.registration.showNotification(FALLBACK_TITLE, { body: FALLBACK_BODY, data: { url: '/app' } });
        return { shown: true, level: 1 };
      })
      .then((done) => keepRecord({ at, type: kindOf(data), ...done })),
  );
});

async function openPage(path) {
  const target = new URL(path, self.location.origin).href;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  // That page is already open: bring it forward.
  for (const w of windows) {
    if (w.url === target) return w.focus().catch(() => w);
  }
  // Another page of this app is open: bring it forward, then show the session there. (A browser
  // lets a worker bring a window forward only right after a real tap; moving it works regardless.)
  for (const w of windows) {
    const url = new URL(w.url);
    if (url.origin !== self.location.origin || !url.pathname.startsWith('/app')) continue;
    const front = await w.focus().catch(() => w);
    try {
      const moved = await front.navigate(target);
      if (moved) return moved;
    } catch {
      // navigate() works only on pages this worker controls; open a new one instead.
    }
  }
  return self.clients.openWindow(target);
}

/**
 * Marks a result read from the notification, with the same signed-in cookie the app uses. True only
 * when the server says it is done; anything else (signed out, offline, the session finished again)
 * returns false and the caller opens the session instead, so a tap is never lost.
 */
async function markRead(mark) {
  try {
    if (!mark || !SESSION_ID.test(mark.session) || !Number.isInteger(mark.finishedAt)) return false;
    const body = JSON.stringify({ action: 'read', finished_at: mark.finishedAt });
    const res = await fetch('/api/v1/me/sessions/' + mark.session + '/mark', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'x-dashlamp-page': String(PAGE_VERSION) },
      // The app wraps every body this way (see wrapBody in data/http.ts).
      body: JSON.stringify({ $b64: b64url(body) }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function b64url(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  n.close();
  const data = n.data || {};
  if (event.action === 'read') {
    event.waitUntil(markRead(data.mark).then((done) => (done ? undefined : openPage(safeUrl(data.url)))));
    return;
  }
  event.waitUntil(openPage(safeUrl(data.url)));
});

self.addEventListener('pushsubscriptionchange', (event) => {
  const old = event.oldSubscription;
  const key = old && old.options ? old.options.applicationServerKey : null;
  if (!key) return;
  event.waitUntil(self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => undefined));
});
