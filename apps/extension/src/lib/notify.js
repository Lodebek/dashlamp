/**
 * One desktop notification per session that newly needs the person.
 *
 * - Shown when a session's wait is new to the light (a session that asks again later, after being
 *   answered, has a new wait and is shown again). Its id is "session:<id>", so a second one for
 *   the same session replaces the first instead of stacking.
 * - Cleared as soon as that session no longer needs the person.
 * - Short text only: the session's title and the kind of wait. Never what was asked, never a
 *   command.
 * - While the site cannot be read (signed out, unreachable) nothing is shown or cleared: the light
 *   does not know, and the next good read settles it.
 */
import { KIND_LABEL } from './queue.js';

export const PREFIX = 'session:';

/** @param {string} notificationId @returns {string | null} the session id, if it is one of ours */
export const sessionOf = (notificationId) => (notificationId.startsWith(PREFIX) ? notificationId.slice(PREFIX.length) : null);

/**
 * Shows and clears notifications for one good read. Returns the new "notified" record.
 * @param {import('./queue.js').Item[]} items      sessions that need the person now
 * @param {Record<string, string>} notified         session id -> wait id already notified
 * @param {boolean} announce                        false for the first read after connecting
 * @returns {Promise<Record<string, string>>}
 */
export async function settle(items, notified, announce) {
  /** @type {Record<string, string>} */
  const next = {};
  for (const item of items) {
    next[item.id] = item.wait;
    if (notified[item.id] === item.wait || !announce) continue;
    try {
      await chrome.notifications.create(`${PREFIX}${item.id}`, {
        type: 'basic',
        iconUrl: 'icons/lamp-128.png',
        title: item.title.length > 80 ? `${item.title.slice(0, 79)}\u2026` : item.title,
        message: KIND_LABEL[item.status],
        priority: 1,
      });
    } catch {
      // Notifications turned off for this browser or by the system: the badge still shows it.
    }
  }
  for (const id of Object.keys(notified)) {
    if (!(id in next)) await chrome.notifications.clear(`${PREFIX}${id}`).catch(() => false);
  }
  return next;
}

/** Clears every notification this extension has shown. */
export async function clearAll() {
  const shown = await chrome.notifications.getAll().catch(() => ({}));
  await Promise.all(Object.keys(shown).map((id) => chrome.notifications.clear(id).catch(() => false)));
}
