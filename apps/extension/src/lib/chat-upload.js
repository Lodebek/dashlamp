/**
 * Sends what the chat tabs are doing to the person's own DashLamp site, with the browser's own
 * sign-in for that site, the same way the toolbar light reads the queue.
 *
 * One request: POST <site>/api/v1/me/browser-tabs with everything this browser shows right now
 * (an empty list removes its rows). Per tab it carries a random id, the site's name, the title
 * with secrets replaced, the state, how long ago that state began, how long a finished reply took,
 * and whether it has been looked at. Never an address, never page content.
 *
 * The body is wrapped ({ "$b64": ... }) as all of DashLamp's own clients wrap theirs: the hosting
 * platform's firewall refuses ordinary words such as "../../" in a plain body.
 */
import { CLIENT_HEADER, CLIENT_NAME } from './queue.js';
import { capText, sanitizeLine, scrub } from './scrub.js';
import { MAX_TABS } from './chat-tabs.js';

export const TABS_PATH = '/api/v1/me/browser-tabs';
const TITLE_MAX = 100;
const WEEK_S = 7 * 24 * 3600;
const TIMEOUT_MS = 15_000;

/** Secrets replaced first, then cut, so a cut cannot leave half a secret. */
export const cleanTitle = (/** @type {string} */ title, /** @type {string} */ fallback) => capText(scrub(sanitizeLine(title)).text, TITLE_MAX) || fallback;

/**
 * @param {{ browserId: string, browserName: string, deviceName: string, tabs: import('./chat-tabs.js').ChatTabs,
 *           siteName: (id: string) => string | undefined, now: number }} o  now in ms
 */
export function uploadBody(o) {
  const age = (/** @type {number} */ since) => Math.min(WEEK_S, Math.max(0, Math.round((o.now - since) / 1000)));
  return {
    browser_id: o.browserId,
    browser_name: o.browserName.slice(0, 20),
    device_name: sanitizeLine(o.deviceName).slice(0, 40).trim() || 'Computer',
    tabs: Object.values(o.tabs)
      .filter((t) => o.siteName(t.site) !== undefined)
      .sort((a, b) => b.since - a.since)
      .slice(0, MAX_TABS)
      .map((t) => ({
        tab_id: t.id,
        site: /** @type {string} */ (o.siteName(t.site)),
        state: t.state,
        title: cleanTitle(t.title, /** @type {string} */ (o.siteName(t.site))),
        state_seconds_ago: age(t.since),
        ...(t.state === 'finished' && t.ran !== undefined ? { ran_seconds: Math.min(WEEK_S, t.ran) } : {}),
        seen: t.seen,
      })),
  };
}

function base64url(/** @type {string} */ text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** @typedef {'signed_out' | 'outdated_site' | 'unreachable' | 'refused'} SendTrouble */

/**
 * @param {string} origin
 * @param {object} body
 * @param {typeof fetch} [fetcher]
 * @returns {Promise<{ ok: true } | { ok: false, reason: SendTrouble }>}
 */
export async function postTabs(origin, body, fetcher = fetch) {
  /** @type {Response} */
  let res;
  try {
    res = await fetcher(`${origin}${TABS_PATH}`, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      headers: { accept: 'application/json', 'content-type': 'application/json', [CLIENT_HEADER]: CLIENT_NAME },
      body: JSON.stringify({ $b64: base64url(JSON.stringify(body)) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: 'unreachable' };
  }
  if (res.ok) return { ok: true };
  if (res.status === 401) return { ok: false, reason: 'signed_out' };
  // A site from before chat tabs has no such address, or calls the caller an old page.
  if (res.status === 404 || res.status === 405 || res.status === 409) return { ok: false, reason: 'outdated_site' };
  if (res.status >= 500 || res.status === 429) return { ok: false, reason: 'unreachable' };
  return { ok: false, reason: 'refused' };
}

export const SEND_TROUBLE_TEXT = /** @type {Record<SendTrouble, string>} */ ({
  signed_out: "you're signed out of your site",
  outdated_site: 'your site needs an update first',
  unreachable: 'your site did not answer; it is tried again within a minute',
  refused: 'your site refused them',
});

/** While a reply is being written the site hears from us this often, so silence means the browser is gone. */
export const WORKING_BEAT_MS = 4 * 60_000;
/** Otherwise, open tabs are repeated this often: the site forgets a browser it has not heard from in two hours. */
export const IDLE_BEAT_MS = 30 * 60_000;

/**
 * Whether the minute alarm should send again.
 * @param {{ at: number, ok: boolean } | undefined} last
 * @param {import('./chat-tabs.js').ChatTabs} tabs
 * @param {number} now ms
 */
export function needsSend(last, tabs, now) {
  if (last && !last.ok) return true;
  const all = Object.values(tabs);
  if (all.length === 0) return false;
  const age = now - (last?.at ?? 0);
  return age >= (all.some((t) => t.state === 'working') ? WORKING_BEAT_MS : IDLE_BEAT_MS);
}
