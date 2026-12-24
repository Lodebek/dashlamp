/**
 * Text shared into the app from elsewhere on the device. It arrives after the `#` of the address
 * (the service worker puts it there), which is never sent to any server, is kept in this tab's
 * storage and is taken out of the address at once. Nothing is sent until the person signs it.
 */
const KEY = 'dashlamp.shared';
const MARK = '#shared=';
const MAX = 4000;

/** If `href` carries shared text, keeps it for the New session page and returns the address without it. */
export function stashShared(href: string): string {
  const at = href.indexOf(MARK);
  if (at === -1) return href;
  try {
    const words = decodeURIComponent(href.slice(at + MARK.length)).slice(0, MAX);
    if (words) window.sessionStorage.setItem(KEY, words);
  } catch {
    // A damaged address or no storage: the page opens with an empty box.
  }
  return href.slice(0, at);
}

/** Moves shared text out of the address bar, if there is any there. */
export function stashSharedFromAddress(): void {
  const clean = stashShared(window.location.href);
  if (clean !== window.location.href) window.history.replaceState(window.history.state, '', clean);
}

export function sharedText(): string {
  try {
    return window.sessionStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

export function forgetShared(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // nothing to forget
  }
}
