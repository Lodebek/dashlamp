/**
 * The chat sites Chat tabs can watch. Each file puts its own entry in globalThis.DASHLAMP_SITES,
 * so the same file serves as the first content script on its site and as data for the extension's
 * pages and service worker.
 */
import './claude.js';
import './chatgpt.js';
import './gemini.js';
import './grok.js';
import './meta-ai.js';

/**
 * @typedef {{ id: string, name: string, hosts: string[], matches: string[], brand: string, stop: string }} ChatSite
 */

/** @type {ChatSite[]} */
export const SITES = Object.values(/** @type {any} */ (globalThis).DASHLAMP_SITES ?? {});

export const siteById = (/** @type {string} */ id) => SITES.find((s) => s.id === id);

/** Every host pattern the chat sites need. None of them is a place a DashLamp site may be. */
export const chatPatterns = () => SITES.flatMap((s) => s.matches);
