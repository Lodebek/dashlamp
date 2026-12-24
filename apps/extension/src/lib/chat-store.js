/**
 * What Chat tabs keeps.
 *
 *   chrome.storage.local
 *     chat       { sites: { <id>: true }, browserId, deviceName }  the person's choices
 *     chatSent   { at, ok, reason?, count }                        the last send
 *   chrome.storage.session (emptied when the browser closes)
 *     chatTabs   what each open chat tab is doing (lib/chat-tabs.js)
 */

/** @typedef {{ sites: Record<string, true>, browserId: string, deviceName: string }} ChatSettings */

const OS_NAMES = /** @type {Record<string, string>} */ ({ win: 'Windows PC', mac: 'Mac', linux: 'Linux PC', cros: 'Chromebook' });

/**
 * The settings. Until something is switched on or renamed nothing is stored: a fresh set (a random
 * id for this browser, a name from its system) is made each time, and saveChatSettings keeps one.
 */
export async function chatSettings() {
  const { chat } = /** @type {{ chat?: Partial<ChatSettings> }} */ (await chrome.storage.local.get('chat'));
  if (chat?.browserId) return /** @type {ChatSettings} */ ({ sites: {}, deviceName: 'Computer', ...chat });
  const os = await chrome.runtime
    .getPlatformInfo()
    .then((i) => i.os)
    .catch(() => '');
  /** @type {ChatSettings} */
  const made = { sites: {}, browserId: crypto.randomUUID(), deviceName: OS_NAMES[os] ?? 'Computer' };
  return made;
}

export const saveChatSettings = (/** @type {ChatSettings} */ chat) => chrome.storage.local.set({ chat });

/** @returns {Promise<import('./chat-tabs.js').ChatTabs>} */
export async function chatTabs() {
  return /** @type {any} */ ((await chrome.storage.session.get('chatTabs')).chatTabs ?? {});
}
export const saveChatTabs = (/** @type {import('./chat-tabs.js').ChatTabs} */ tabs) => chrome.storage.session.set({ chatTabs: tabs });

/** @returns {Promise<{ at: number, ok: boolean, reason?: import('./chat-upload.js').SendTrouble, count: number } | undefined>} */
export async function lastSent() {
  return /** @type {any} */ ((await chrome.storage.local.get('chatSent')).chatSent);
}

/** The browser's own name, for "Edge on Windows PC". */
export function browserName(agent = navigator) {
  const brands = (/** @type {any} */ (agent).userAgentData?.brands ?? []).map((/** @type {any} */ b) => b.brand);
  for (const [brand, name] of [['Microsoft Edge', 'Edge'], ['Brave', 'Brave'], ['Opera', 'Opera'], ['Vivaldi', 'Vivaldi'], ['Google Chrome', 'Chrome']]) {
    if (brands.includes(brand)) return name;
  }
  return 'Browser';
}
