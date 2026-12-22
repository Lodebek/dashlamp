/**
 * Opens a page of the person's own site in a tab, or brings forward a tab that already shows it.
 *
 * Finding an existing tab needs no "tabs" permission: the host permission for the site lets the
 * extension see the addresses of that site's tabs, and only those.
 */

/**
 * @param {string} origin  the site, e.g. "https://name.amplify.app"
 * @param {string} path    a path on it, starting with "/"
 * @param {{ exact?: boolean }} [opts]  exact: only a tab at this very path counts (else any path below it)
 */
export async function openPage(origin, path, opts = {}) {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new Error('Only pages of your own site are opened.');
  const pattern = `${origin}${url.pathname}${opts.exact ? '' : '*'}`;
  /** @type {chrome.tabs.Tab[]} */
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: pattern });
  } catch {
    tabs = [];
  }
  const tab = tabs.find((t) => t.id !== undefined);
  if (tab?.id !== undefined) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return;
  }
  try {
    await chrome.tabs.create({ url: url.href });
  } catch {
    // No browser window is open (the browser can keep running without one).
    await chrome.windows.create({ url: url.href, focused: true });
  }
}

/** The session's own page on the site, where it is answered. */
export const sessionPath = (/** @type {string} */ id) => `/app/session/${encodeURIComponent(id)}`;
export const QUEUE_PATH = '/app';
export const SIGN_IN_PATH = '/sign-in?next=%2Fapp';
