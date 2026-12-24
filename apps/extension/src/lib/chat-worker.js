/**
 * Chat tabs inside the service worker: takes the reports of the watched tabs, keeps their state,
 * and sends it to the person's site. background.js wires the browser's events to these and runs
 * them one at a time.
 */
import { SITES, siteById } from '../sites/index.js';
import { hasAccess, startSite, stopSite } from './chat-access.js';
import { applyReport, removeTabs } from './chat-tabs.js';
import { browserName, chatSettings, chatTabs, lastSent, saveChatSettings, saveChatTabs } from './chat-store.js';
import { needsSend, postTabs, uploadBody } from './chat-upload.js';
import { originMatches, permissionPattern } from './site.js';
import { load } from './store.js';

/** @typedef {import('./chat-store.js').ChatSettings} ChatSettings */

export const sitesOn = (/** @type {ChatSettings} */ chat) => SITES.filter((s) => chat.sites[s.id]);

/**
 * Sends everything this browser shows now. Does nothing without a connected site and access to it.
 * `always` sends even when no chat site is on (to clear what was sent before).
 */
export async function send(always = false) {
  const chat = await chatSettings();
  if (!always && sitesOn(chat).length === 0) return;
  const { site } = await load();
  if (!site || !(await chrome.permissions.contains({ origins: [permissionPattern(site)] }))) return;
  const tabs = await chatTabs();
  const body = uploadBody({
    browserId: chat.browserId,
    browserName: browserName(),
    deviceName: chat.deviceName,
    tabs,
    siteName: (id) => (chat.sites[id] ? siteById(id)?.name : undefined),
    now: Date.now(),
  });
  const r = await postTabs(site, body);
  await chrome.storage.local.set({ chatSent: { at: Date.now(), ok: r.ok, ...(r.ok ? {} : { reason: r.reason }), count: body.tabs.length } });
}

/** A watched tab says what it is doing. */
export async function onReport(/** @type {any} */ msg, /** @type {number} */ tabNumber) {
  const chat = await chatSettings();
  if (!chat.sites[msg.site] || typeof msg.title !== 'string') return;
  const r = applyReport(await chatTabs(), tabNumber, { site: msg.site, title: msg.title.slice(0, 300), busy: msg.busy === true, focused: msg.focused === true }, Date.now(), () => crypto.randomUUID());
  await saveChatTabs(r.tabs);
  if (r.changed) await send();
}

/** Tabs that closed, or left the chat sites. */
export async function onGone(/** @type {(number: number) => boolean} */ gone) {
  const r = removeTabs(await chatTabs(), (_, n) => gone(n));
  if (!r.changed) return;
  await saveChatTabs(r.tabs);
  await send();
}

/** A tab's address changed. Without access to where it went, the address is not shown to us at all. */
export async function onMoved(/** @type {number} */ tabNumber, /** @type {string | undefined} */ url) {
  const tab = (await chatTabs())[String(tabNumber)];
  if (!tab) return;
  let origin = '';
  try {
    origin = new URL(url ?? '').origin;
  } catch {
    origin = '';
  }
  if (origin && siteById(tab.site)?.matches.some((p) => originMatches(origin, p))) return;
  await onGone((n) => n === tabNumber);
}

/** The settings page got the browser's permission for a site: start watching it. */
export async function turnOn(/** @type {string} */ id) {
  const site = siteById(id);
  if (!site) return { ok: false, message: 'That site is not one this version knows.' };
  if (!(await hasAccess(chrome, site))) return { ok: false, message: `The browser did not allow access to ${site.name}, so it stays off.` };
  const chat = await chatSettings();
  await saveChatSettings({ ...chat, sites: { ...chat.sites, [id]: true } });
  await startSite(chrome, site);
  await send();
  return { ok: true };
}

export async function turnOff(/** @type {string} */ id) {
  const site = siteById(id);
  if (!site) return { ok: false };
  const chat = await chatSettings();
  const sites = { ...chat.sites };
  delete sites[id];
  await saveChatSettings({ ...chat, sites });
  await stopSite(chrome, site, sitesOn({ ...chat, sites }));
  await saveChatTabs(removeTabs(await chatTabs(), (t) => t.site === id).tabs);
  await send(true);
  return { ok: true };
}

/**
 * Sends an empty list, then forgets every tab (before the site or its access is dropped).
 * The sites stay switched on.
 */
export async function clearRemote() {
  if (sitesOn(await chatSettings()).length === 0) return;
  await saveChatTabs({});
  await send(true);
}

/** "Remove access": every chat site off and its access given back. */
export async function turnAllOff() {
  await clearRemote();
  for (const site of sitesOn(await chatSettings())) await stopSite(chrome, site, []);
  await saveChatTabs({});
}

export async function rename(/** @type {string} */ name) {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!clean) return { ok: false, message: 'Enter a name.' };
  await saveChatSettings({ ...(await chatSettings()), deviceName: clean });
  await send();
  return { ok: true };
}

/**
 * Brings the registrations in line with the choices and the browser's permissions: after an install
 * or update, at start, and when access is changed in the browser's own settings. A site whose
 * access was taken away is switched off.
 */
export async function reconcile() {
  const chat = await chatSettings();
  const on = sitesOn(chat);
  if (on.length === 0) return;
  const sites = { ...chat.sites };
  let lost = false;
  for (const site of on) {
    if (await startSite(chrome, site)) continue;
    delete sites[site.id];
    lost = true;
    await saveChatTabs(removeTabs(await chatTabs(), (t) => t.site === site.id).tabs);
  }
  if (lost) await saveChatSettings({ ...chat, sites });
  for (const tab of Object.keys(await chatTabs())) chrome.tabs.sendMessage(Number(tab), { type: 'chat-report' }).catch(() => {});
  if (lost) await send(true);
}

/** At browser start: nothing from the last run is still open, so say so (and then what is). */
export async function onStart() {
  if (sitesOn(await chatSettings()).length === 0) return;
  await send();
  await reconcile();
}

/** The minute alarm: a failed send is tried again, and a long quiet one is repeated. */
export async function onAlarm() {
  if (sitesOn(await chatSettings()).length === 0) return;
  if (needsSend(await lastSent(), await chatTabs(), Date.now())) await send();
}
