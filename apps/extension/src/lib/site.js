/**
 * The address of the person's own DashLamp site, and whether this build may ask for access to it.
 *
 * The sites this build can ever ask for are listed in ONE place: `optional_host_permissions` in
 * manifest.json (less the chat sites of sites/, which are never a DashLamp site). Nothing here repeats that list; it is read from the manifest when needed. The
 * extension asks the browser for exactly one origin from inside that list (the person's own site),
 * at the moment they connect it, never for the whole list.
 */

import { chatPatterns } from '../sites/index.js';

/**
 * @typedef {{ ok: true, origin: string } | { ok: false, message: string }} ParsedAddress
 */

/**
 * Turns what a person typed into a site origin ("https://name.amplify.app"). A bare host gets
 * https; a pasted page address is cut back to its origin.
 * @param {string} input
 * @returns {ParsedAddress}
 */
export function parseSiteAddress(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, message: 'Enter the address of your DashLamp site.' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  /** @type {URL} */
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, message: 'That does not look like a web address. It should look like https://your-copy.amplify.app' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, message: 'Use the https:// address you open DashLamp at.' };
  }
  if (url.username || url.password) return { ok: false, message: 'Leave out any user name or password in the address.' };
  if (!url.hostname) return { ok: false, message: 'That address has no site name in it.' };
  return { ok: true, origin: url.origin };
}

/**
 * The match patterns this build may request, straight from the manifest.
 * @param {{ optional_host_permissions?: string[] }} [manifest]
 * @returns {string[]}
 */
export function allowedPatterns(manifest = chrome.runtime.getManifest()) {
  const chat = new Set(chatPatterns());
  return (manifest.optional_host_permissions ?? []).filter((p) => !chat.has(p));
}

/**
 * True when `origin` falls inside a Chrome match pattern such as "https://*.amplify.app/*" or
 * "http://localhost/*" (no port in the pattern means any port).
 * @param {string} origin
 * @param {string} pattern
 */
export function originMatches(origin, pattern) {
  if (pattern === '<all_urls>') return /^https?:\/\//.test(origin);
  const m = /^(\*|https?):\/\/(\*|\*\.[^/:*]+|[^/:*]+)(?::(\*|\d+))?\/.*$/.exec(pattern);
  if (!m) return false;
  const [, scheme, host, port] = m;
  /** @type {URL} */
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const urlScheme = url.protocol.slice(0, -1);
  if (scheme === '*' ? urlScheme !== 'http' && urlScheme !== 'https' : urlScheme !== scheme) return false;
  const name = url.hostname.toLowerCase();
  if (host !== '*') {
    if (host.startsWith('*.')) {
      const base = host.slice(2).toLowerCase();
      if (name !== base && !name.endsWith(`.${base}`)) return false;
    } else if (name !== host.toLowerCase()) {
      return false;
    }
  }
  if (port !== undefined && port !== '*') {
    const actual = url.port || (urlScheme === 'https' ? '443' : '80');
    if (actual !== port) return false;
  }
  return true;
}

/**
 * Whether this build may ask for access to `origin`.
 * @param {string} origin
 * @param {string[]} [patterns]
 */
export function mayAsk(origin, patterns = allowedPatterns()) {
  return patterns.some((p) => originMatches(origin, p));
}

/** The plain words for the list of sites this build can connect to, e.g. "addresses ending in .amplify.app". */
export function describePatterns(patterns = allowedPatterns()) {
  const parts = patterns.map((p) => {
    const m = /^(\*|https?):\/\/([^/]+)\//.exec(p);
    if (!m) return p;
    const host = m[2];
    if (host === '*') return 'any address';
    if (host.startsWith('*.')) return `addresses ending in ${host.slice(1)}`;
    return host;
  });
  return parts.join(' or ');
}

/** The one permission pattern asked for: this origin, any path. */
export const permissionPattern = (/** @type {string} */ origin) => `${origin}/*`;

/** "name.amplify.app" from "https://name.amplify.app". */
export const hostOf = (/** @type {string} */ origin) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};
