/**
 * Everything the extension keeps, all in chrome.storage.local in this browser. Nothing else is
 * stored anywhere, and "Remove access" deletes all of it.
 *
 *   site       the origin of the person's DashLamp site, e.g. "https://name.amplify.app"
 *   reading    the last result: its state, and for "ok" the sessions that need the person
 *              (titles, project and PC names, status, times; never what was asked)
 *   lastOk     when the site last answered, and how many needed the person then
 *   notified   which wait of each session has had its notification, so none is shown twice
 *   baselined  true once the first read for this site is done (what was already waiting when the
 *              site was connected is shown in the badge, not announced one by one)
 *   counter    the site's change counter at the last full read: its key, its value and when. The
 *              minute-by-minute check asks only whether that number has moved.
 *
 * The service worker keeps no state of its own between wakes: it reads this, acts, writes it back.
 */

/** @typedef {import('./queue.js').Item} Item */
/** @typedef {import('./queue.js').Trouble} Trouble */

/**
 * @typedef {{ kind: 'not_set_up' }
 *   | { kind: 'no_access', site: string, at: number }
 *   | { kind: 'signed_out', site: string, at: number }
 *   | { kind: 'unreachable', site: string, at: number, reason: Trouble, status?: number }
 *   | { kind: 'ok', site: string, at: number, items: Item[], atDesk: number, skew: number }} Reading
 *   `at` is this computer's time in ms. `skew` is this computer's clock minus the site's, in
 *   seconds, so a wait's age can be shown on this computer's clock.
 */

/**
 * @typedef {object} Saved
 * @property {string} [site]
 * @property {Reading} [reading]
 * @property {{ at: number, count: number }} [lastOk]
 * @property {Record<string, string>} [notified]
 * @property {boolean} [baselined]
 * @property {{ key: string, mark: number, at: number } | null} [counter]
 */

/** @returns {Promise<Saved>} */
export async function load() {
  return /** @type {Saved} */ (await chrome.storage.local.get(['site', 'reading', 'lastOk', 'notified', 'baselined', 'counter']));
}

/** @param {Saved} patch */
export async function save(patch) {
  await chrome.storage.local.set(patch);
}

/** Forgets everything. */
export async function wipe() {
  await chrome.storage.local.clear();
}
