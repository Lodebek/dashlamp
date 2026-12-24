/**
 * Asking for, using and giving back the access one chat site needs. Each site is switched on by
 * itself: its host, plus "scripting" (to run chat/watch.js on it). Nothing here is granted at
 * install; the settings page asks from the person's own click.
 */

/** @typedef {import('../sites/index.js').ChatSite} ChatSite */

export const permissionsFor = (/** @type {ChatSite} */ site) => ({ permissions: ['scripting'], origins: [...site.matches] });
const scriptId = (/** @type {ChatSite} */ site) => `chat-${site.id}`;

export const hasAccess = (/** @type {typeof chrome} */ api, /** @type {ChatSite} */ site) => api.permissions.contains(/** @type {any} */ (permissionsFor(site)));

/**
 * Starts watching a site the browser has given access to, including its tabs that are already open.
 * False when there is no access, and then nothing is registered.
 * @param {typeof chrome} api @param {ChatSite} site
 */
export async function startSite(api, site) {
  if (!(await hasAccess(api, site))) return false;
  const script = { id: scriptId(site), matches: site.matches, js: [`sites/${site.id}.js`, 'chat/watch.js'], runAt: /** @type {const} */ ('document_idle') };
  const have = await api.scripting.getRegisteredContentScripts({ ids: [script.id] });
  if (have.length === 0) await api.scripting.registerContentScripts([script]);
  let tabs = [];
  try {
    tabs = await api.tabs.query({ url: site.matches });
  } catch {
    tabs = [];
  }
  for (const tab of tabs) {
    if (tab.id === undefined || tab.discarded) continue;
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: script.js }).catch(() => {});
  }
  return true;
}

/**
 * Stops watching a site and gives its access back. "scripting" goes too once no other site is on.
 * @param {typeof chrome} api @param {ChatSite} site @param {ChatSite[]} stillOn
 */
export async function stopSite(api, site, stillOn) {
  if (api.scripting) await api.scripting.unregisterContentScripts({ ids: [scriptId(site)] }).catch(() => {});
  await api.permissions.remove({ origins: [...site.matches] }).catch(() => false);
  if (stillOn.length === 0) await api.permissions.remove({ permissions: ['scripting'] }).catch(() => false);
}
