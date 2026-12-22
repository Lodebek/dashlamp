/**
 * The toolbar button: its badge, its icon and its tooltip, from one reading.
 *
 *   ok, some need you   amber badge with the number, lit icon
 *   ok, none            no badge, lit icon
 *   not set up          grey "?", icon off
 *   access turned off   grey "?", icon off
 *   signed out          grey "!", icon off
 *   cannot reach site   grey "–", icon off   (never the last number: it may be out of date)
 *
 * The icon is "off" whenever the light has no current reading, so a number is only ever shown
 * next to a lit lamp. The manifest's default icon is the "off" one, so a browser that has just
 * started shows nothing until the first read succeeds.
 */
import { tooltip } from './words.js';

const AMBER = '#f0b43f';
const AMBER_INK = '#2b1d02';
const GREY = '#6b7079';
const GREY_INK = '#ffffff';

const LIT = { 16: 'icons/lamp-16.png', 32: 'icons/lamp-32.png' };
const OFF = { 16: 'icons/lamp-off-16.png', 32: 'icons/lamp-off-32.png' };

/** The badge text for a reading (exported for the tests and the popup). */
export function badgeFor(/** @type {import('./store.js').Reading} */ r) {
  switch (r.kind) {
    case 'ok': {
      const n = r.items.length;
      return n === 0 ? '' : n > 99 ? '99+' : String(n);
    }
    case 'not_set_up':
    case 'no_access':
      return '?';
    case 'signed_out':
      return '!';
    case 'unreachable':
      return '\u2013';
  }
}

/** @param {import('./store.js').Reading} r */
export async function show(r) {
  const live = r.kind === 'ok';
  const text = badgeFor(r);
  await Promise.all([
    chrome.action.setBadgeText({ text }),
    chrome.action.setBadgeBackgroundColor({ color: live ? AMBER : GREY }),
    chrome.action.setBadgeTextColor({ color: live ? AMBER_INK : GREY_INK }),
    chrome.action.setIcon({ path: live ? LIT : OFF }),
    chrome.action.setTitle({ title: tooltip(r) }),
  ]);
}
