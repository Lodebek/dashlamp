/**
 * The service worker. About once a minute (chrome.alarms) it asks the person's own DashLamp site
 * whether anything has changed, and reads their queue when something has, when the popup opens,
 * when the browser starts, and at least every half hour; then it sets the toolbar badge and shows
 * or clears notifications.
 *
 * "Has anything changed" is one whole number the site serves from its cache (lib/queue.js
 * readCounter). Reading the queue itself every minute would keep the site's database awake around
 * the clock, and that database is paid for by the hour it is awake.
 *
 * It keeps nothing in memory between wakes: every run reads chrome.storage (lib/store.js), acts,
 * and writes back. There are no timers, no open connections and no keep-alive tricks; between
 * alarms the browser is free to stop it.
 *
 * Chat tabs (lib/chat-worker.js) is off until the person switches a chat site on in settings. Then
 * a small content script (chat/watch.js) on that site reports whether a reply is being written and
 * the tab's title, and that, never page content, is sent to the person's own DashLamp site.
 *
 * What it never does: sign or send a reply, change any web page, read a conversation, contact any
 * site but the one the person connected, or load code from anywhere.
 *
 * Later, the site may push changes instead of being asked every minute. A push handler would call
 * refresh() exactly as the alarm does; nothing else here would change.
 */
import * as chatTabsWorker from './lib/chat-worker.js';
import { show } from './lib/light.js';
import { clearAll, sessionOf, settle } from './lib/notify.js';
import { QUEUE_PATH, SIGN_IN_PATH, openPage, sessionPath } from './lib/open.js';
import { readCounter, readQueue } from './lib/queue.js';
import { describePatterns, hostOf, mayAsk, permissionPattern } from './lib/site.js';
import { load, save, wipe } from './lib/store.js';

/** @typedef {import('./lib/store.js').Reading} Reading */

const ALARM = 'refresh';
/** Minutes between reads. Chrome allows 0.5 at the least; once a minute is plenty for a person. */
const PERIOD_MIN = 1;
const CHECK_TIMEOUT_MS = 15_000;
/**
 * The queue is read in full at least this often even when the counter has not moved: a PC that
 * has gone off, or a sign-out, is not a change the counter shows.
 */
const FULL_READ_EVERY_MS = 30 * 60_000;

// Runs one piece of work at a time, so a read, a connect and a "remove access" never interleave.
/** @type {Promise<unknown>} */
let chain = Promise.resolve();
/** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
function serial(fn) {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

/** @type {Promise<Reading> | null} */
let pending = null;
/** Reads the queue now, or joins a read that is already under way. */
function refresh() {
  pending ??= serial(refreshNow).finally(() => {
    pending = null;
  });
  return pending;
}

/**
 * The alarm's check. If the last full read was fine and recent, and the site's change counter has
 * not moved since, there is nothing to do. Anything else (it moved, it cannot be read, the site
 * offers none) is a full read.
 * @returns {Promise<Reading>}
 */
async function tick() {
  const saved = await load();
  const c = saved.counter;
  if (saved.site && c && saved.reading?.kind === 'ok' && saved.reading.site === saved.site && Date.now() - c.at < FULL_READ_EVERY_MS) {
    if (await chrome.permissions.contains({ origins: [permissionPattern(saved.site)] })) {
      const now = await readCounter(saved.site, c.key);
      if (now !== null && now <= c.mark) return saved.reading;
    }
  }
  return refresh();
}

/** @returns {Promise<Reading>} */
async function refreshNow() {
  const saved = await load();
  const site = saved.site;
  if (!site) {
    /** @type {Reading} */
    const r = { kind: 'not_set_up' };
    await show(r);
    return r;
  }
  const at = Date.now();
  /** @type {Reading} */
  let reading;
  if (!(await chrome.permissions.contains({ origins: [permissionPattern(site)] }))) {
    // The person turned access off in the browser's own extension settings.
    reading = { kind: 'no_access', site, at };
  } else {
    const got = await readQueue(site);
    if (got.kind === 'ok') {
      const notified = await settle(got.items, saved.notified ?? {}, saved.baselined === true);
      reading = { kind: 'ok', site, at, items: got.items, atDesk: got.atDesk, skew: Math.round(at / 1000) - got.serverTime };
      await save({ reading, notified, baselined: true, lastOk: { at, count: got.items.length }, counter: got.counter ? { ...got.counter, at } : null });
      await show(reading);
      return reading;
    }
    reading =
      got.kind === 'signed_out'
        ? { kind: 'signed_out', site, at }
        : { kind: 'unreachable', site, at, reason: got.reason, ...(got.status ? { status: got.status } : {}) };
  }
  await save({ reading });
  await show(reading);
  return reading;
}

/**
 * Is this a DashLamp site? Asks its health route, which needs no sign-in and sends no cookies.
 * @param {string} origin
 * @returns {Promise<{ ok: true } | { ok: false, message: string }>}
 */
async function checkSite(origin) {
  const host = hostOf(origin);
  /** @type {Response} */
  let res;
  try {
    res = await fetch(`${origin}/api/health`, {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, message: `${host} did not answer. Check the address, and that the site is up.` };
  }
  /** @type {any} */
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 503) return { ok: false, message: `${host} is a DashLamp site that is still starting up. Try again in a minute.` };
  if (res.ok && body?.ok === true && body.service === 'dashlamp') return { ok: true };
  return { ok: false, message: `${host} answered, but it is not a DashLamp site. Use the address you open DashLamp at.` };
}

/**
 * Connects the site the person entered. The settings page has already asked the browser for
 * access to it (that needs the person's click, so it cannot happen here).
 * @param {string} origin
 */
async function connectNow(origin) {
  if (!mayAsk(origin)) return { ok: false, message: `This version can connect only to ${describePatterns()}.` };
  if (!(await chrome.permissions.contains({ origins: [permissionPattern(origin)] }))) {
    return { ok: false, message: 'The browser did not allow access to that site, so nothing was saved.' };
  }
  const saved = await load();
  const check = await checkSite(origin);
  if (!check.ok) {
    // Do not keep access to a site that is not the person's DashLamp site.
    if (saved.site !== origin) await chrome.permissions.remove({ origins: [permissionPattern(origin)] }).catch(() => false);
    return check;
  }
  if (saved.site !== origin) {
    if (saved.site) {
      await clearAll();
      await chatTabsWorker.clearRemote();
      await chrome.permissions.remove({ origins: [permissionPattern(saved.site)] }).catch(() => false);
    }
    // Which chat sites are on is the person's choice about this browser, not about one DashLamp site.
    const { chat } = await chrome.storage.local.get('chat');
    await wipe();
    await save({ site: origin });
    if (chat) await chrome.storage.local.set({ chat });
  }
  await ensureAlarm();
  const reading = await refreshNow();
  await chatTabsWorker.reconcile();
  await chatTabsWorker.send();
  return { ok: true, reading };
}

/** "Remove access": forgets the site and everything kept about it, and gives the access back. */
async function forgetNow() {
  const saved = await load();
  await chatTabsWorker.turnAllOff();
  await wipe();
  await chrome.alarms.clear(ALARM);
  await clearAll();
  let dropped = true;
  if (saved.site) {
    dropped = await chrome.permissions.remove({ origins: [permissionPattern(saved.site)] }).catch(() => false);
  }
  /** @type {Reading} */
  const reading = { kind: 'not_set_up' };
  await show(reading);
  return { ok: true, permissionDropped: dropped };
}

async function ensureAlarm() {
  const { site } = await load();
  if (!site) {
    await chrome.alarms.clear(ALARM);
    return;
  }
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { periodInMinutes: PERIOD_MIN, delayInMinutes: PERIOD_MIN });
  }
}

/** Opens a page of the connected site. Only the app's own pages and its sign-in page. */
async function openOnSite(/** @type {string} */ path) {
  const { site } = await load();
  if (!site) return { ok: false };
  if (!/^\/(app(\/|$)|sign-in(\?|$))/.test(path)) return { ok: false };
  await openPage(site, path, { exact: path === QUEUE_PATH });
  return { ok: true };
}

/** A click on one of our notifications opens that session's page. */
async function openFromNotification(/** @type {string} */ notificationId) {
  const id = sessionOf(notificationId);
  if (!id) return;
  await chrome.notifications.clear(notificationId).catch(() => false);
  const { site } = await load();
  if (site) await openPage(site, sessionPath(id));
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  void ensureAlarm().then(refresh);
  void serial(chatTabsWorker.reconcile);
  // First run: the settings page explains what the extension reads before anything is read.
  if (reason === 'install') void chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(() => {
  void ensureAlarm().then(refresh);
  void serial(chatTabsWorker.onStart);
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM) return;
  void tick();
  void serial(chatTabsWorker.onAlarm);
});
// Access given or taken away in the browser's own extension settings shows at once.
chrome.permissions.onAdded.addListener(() => void refresh());
chrome.permissions.onRemoved.addListener(() => {
  void serial(chatTabsWorker.reconcile);
  void refresh();
});
chrome.notifications.onClicked.addListener((id) => void openFromNotification(id));

// Watched chat tabs that close or go elsewhere leave the list.
chrome.tabs.onRemoved.addListener((tab) => void serial(() => chatTabsWorker.onGone((n) => n === tab)));
chrome.tabs.onReplaced.addListener((added, removed) => void serial(() => chatTabsWorker.onGone((n) => n === removed)));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url !== undefined || info.status === 'loading') void serial(() => chatTabsWorker.onMoved(tabId, tab.url));
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || typeof msg !== 'object' || msg === null) return false;
  // A watched chat tab may say one thing: what it is doing.
  if (msg.type === 'chat-state') {
    const tab = sender.tab?.id;
    if (tab !== undefined && !sender.frameId) void serial(() => chatTabsWorker.onReport(msg, tab));
    return false;
  }
  // Everything else is for this extension's own pages (the popup and settings) only.
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  /** @type {Promise<unknown>} */
  let work;
  switch (msg.type) {
    case 'refresh':
      work = refresh();
      break;
    case 'connect':
      work = serial(() => connectNow(String(msg.origin)));
      break;
    case 'forget':
      work = serial(forgetNow);
      break;
    case 'open':
      work = openOnSite(String(msg.path));
      break;
    case 'chat-on':
      work = serial(() => chatTabsWorker.turnOn(String(msg.site)));
      break;
    case 'chat-off':
      work = serial(() => chatTabsWorker.turnOff(String(msg.site)));
      break;
    case 'chat-name':
      work = serial(() => chatTabsWorker.rename(String(msg.name)));
      break;
    default:
      return false;
  }
  work.then(sendResponse, (err) => sendResponse({ ok: false, message: err instanceof Error ? err.message : String(err) }));
  return true;
});

// For the service worker's console (and the end-to-end tests): the same functions the alarm and
// a notification click call. Nothing outside this extension can reach them.
Object.assign(globalThis, { dashlampLight: { refresh, tick, openFromNotification, signInPath: SIGN_IN_PATH } });
