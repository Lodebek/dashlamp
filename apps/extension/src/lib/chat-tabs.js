/**
 * What each watched chat tab is doing, worked out from the reports of chat/watch.js. No browser
 * APIs here: the service worker keeps the result in chrome.storage.session (gone when the browser
 * closes) and chat-upload.js sends it.
 *
 *   ready     open, no reply seen being written since we started watching
 *   working   a reply is being written
 *   finished  it was being written and is not any more; `seen` once the tab has been looked at
 */

/**
 * @typedef {object} ChatTab
 * @property {string} id      random, stable for as long as the tab stays on the site
 * @property {string} site    adapter id (sites/)
 * @property {string} title
 * @property {'ready' | 'working' | 'finished'} state
 * @property {number} since   ms: when this state began
 * @property {number} [ran]   seconds the finished reply took
 * @property {boolean} seen
 */
/** @typedef {Record<string, ChatTab>} ChatTabs  keyed by the browser's tab number */

export const MAX_TABS = 30;

/**
 * @param {ChatTabs} tabs
 * @param {number} tabNumber
 * @param {{ site: string, title: string, busy: boolean, focused: boolean }} report
 * @param {number} now ms
 * @param {() => string} newId
 * @returns {{ tabs: ChatTabs, changed: boolean }}  changed: something the server is told differs
 */
export function applyReport(tabs, tabNumber, report, now, newId) {
  const key = String(tabNumber);
  const old = tabs[key]?.site === report.site ? tabs[key] : undefined;
  /** @type {ChatTab} */
  const next = old
    ? { ...old, title: report.title }
    : { id: newId(), site: report.site, title: report.title, state: report.busy ? 'working' : 'ready', since: now, seen: false };
  if (old) {
    if (report.busy && old.state !== 'working') {
      Object.assign(next, { state: 'working', since: now, seen: false });
      delete next.ran;
    } else if (!report.busy && old.state === 'working') {
      Object.assign(next, { state: 'finished', since: now, ran: Math.max(0, Math.round((now - old.since) / 1000)), seen: report.focused });
    } else if (old.state === 'finished' && report.focused) {
      next.seen = true;
    }
  }
  const changed = !old || old.title !== next.title || old.state !== next.state || old.seen !== next.seen;
  return { tabs: { ...tabs, [key]: next }, changed };
}

/** @param {ChatTabs} tabs @param {(tab: ChatTab, number: number) => boolean} drop */
export function removeTabs(tabs, drop) {
  const left = Object.entries(tabs).filter(([n, t]) => !drop(t, Number(n)));
  return { tabs: /** @type {ChatTabs} */ (Object.fromEntries(left)), changed: left.length !== Object.keys(tabs).length };
}
