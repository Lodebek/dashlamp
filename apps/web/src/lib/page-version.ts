/**
 * Which generation of the web app's own code is talking to the server.
 *
 * A copy of a page can outlive a deployment: a tab left open, or a copy the browser kept and shows
 * again on Back. Old code then draws new data by old rules, and what it shows is wrong (first
 * trial, December 19: a page kept saying "answer at your desk" after that rule was gone, twice).
 *
 * Every call the app makes carries PAGE_VERSION. The server refuses a browser call that carries an
 * older one, or none, with a message the old page shows as text. Raise the number whenever a page
 * from before the change must not keep working against the new server.
 */
export const PAGE_VERSION = 2;
export const PAGE_VERSION_HEADER = 'x-dashlamp-page';
export const PAGE_OUT_OF_DATE = 'page_out_of_date';
export const PAGE_OUT_OF_DATE_MESSAGE =
  'This page is an old version of DashLamp and what it shows may be wrong. Reload it: Ctrl+F5 on a PC, or close and reopen the tab on a phone.';

/** The app's own routes: everything the signed-in pages call. Programs (PC, MCP) use other paths. */
const PAGE_ROUTES = '/api/v1/me/';

/** True when this is a call from one of our pages whose code is older than this server expects. */
export function fromOldPage(pathname: string, header: string | null): boolean {
  if (!pathname.startsWith(PAGE_ROUTES)) return false;
  const sent = header === null ? 0 : Number(header);
  return !Number.isInteger(sent) || sent < PAGE_VERSION;
}

/**
 * The browser toolbar light (apps/extension) is installed from a browser's store and updated on
 * the store's schedule, so it cannot carry PAGE_VERSION. It names itself in CLIENT_HEADER instead
 * ("light/<n>") and is let past the page-version check on exactly one call: reading the queue.
 * Every other route, and every method that can change something, is judged by fromOldPage as
 * before. Sign-in is still required: this only skips the stale-page check.
 */
export const CLIENT_HEADER = 'x-dashlamp-client';
const LIGHT_CLIENT = /^light\/[1-9][0-9]{0,3}$/;
const LIGHT_READS: ReadonlySet<string> = new Set(['/api/v1/me/queue']);

/** True for the toolbar light reading the queue (GET only). */
export function fromToolbarLight(method: string, pathname: string, client: string | null): boolean {
  return method === 'GET' && LIGHT_READS.has(pathname) && client !== null && LIGHT_CLIENT.test(client);
}
