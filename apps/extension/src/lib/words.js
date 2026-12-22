/**
 * Plain words shared by the toolbar, the popup and the settings page.
 */
import { hostOf } from './site.js';

/** "just now", "4 min", "1 h 5 min", "3 h", "2 days" (the web app's formatDuration). */
export function duration(/** @type {number} */ seconds) {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 6) return rem ? `${h} h ${rem} min` : `${h} h`;
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/** "just now", "3 min ago", "2 h ago" for a time in ms on this computer. */
export function ago(/** @type {number} */ atMs, now = Date.now()) {
  const d = duration((now - atMs) / 1000);
  return d === 'just now' ? d : `${d} ago`;
}

/** "14:02" or "2:02 PM", in the reader's own format. */
export function clock(/** @type {number} */ atMs) {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(atMs);
}

export const sessions = (/** @type {number} */ n) => (n === 1 ? '1 session' : `${n} sessions`);

/**
 * The toolbar tooltip for a reading.
 * @param {import('./store.js').Reading} r
 */
export function tooltip(r) {
  switch (r.kind) {
    case 'not_set_up':
      return 'DashLamp: not set up yet. Click to connect your site.';
    case 'no_access':
      return `DashLamp: access to ${hostOf(r.site)} is turned off. Click to fix.`;
    case 'signed_out':
      return `DashLamp: signed out of ${hostOf(r.site)}. Click to sign in.`;
    case 'unreachable':
      return `DashLamp: cannot reach ${hostOf(r.site)} (tried at ${clock(r.at)}). No current count.`;
    case 'ok': {
      const n = r.items.length;
      const head = n ? `DashLamp: ${sessions(n)} ${n === 1 ? 'needs' : 'need'} you` : 'DashLamp: nothing needs you';
      return `${head} (checked ${clock(r.at)})`;
    }
  }
}
