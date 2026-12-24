/**
 * Runs in a chat tab on a site the person switched on (registered at run time, after the browser
 * gave access). It reports two things: whether a reply is being written, and the tab's title. It
 * looks only for the site's Stop button and reads document.title. It never reads the conversation
 * and never changes the page.
 *
 * Detection adapted from Amberlight for browser chats (Amberlight/extension/content.js),
 * Copyright (c) 2026 Lodebek Computer Services LLC. MIT License.
 */
(() => {
  'use strict';
  // Injected again (after an update, or switched off and on): the new copy replaces the old one.
  const w = /** @type {any} */ (window);
  if (typeof w.__dashlampStop === 'function') w.__dashlampStop();

  const sites = Object.values(/** @type {any} */ (globalThis).DASHLAMP_SITES ?? {});
  const site = /** @type {any} */ (sites.find((/** @type {any} */ s) => s.hosts.includes(location.hostname)));
  if (!site) return;

  // While a reply is being written, these sites swap Send for a Stop button.
  const CANDIDATES =
    ['aria-label', 'title', 'data-testid'].map((a) => `button[${a}*="stop" i], [role="button"][${a}*="stop" i], button[${a}*="interrupt" i]`).join(', ') +
    (site.stop ? `, ${site.stop}` : '');
  // Other things these pages can stop, which say nothing about a reply.
  const NOT_A_REPLY = /record|dictat|listen|sharing|speak|playback|playing|audio|voice|read aloud|reading|timer|window|stopped|buying|waiting/i;
  /** A Stop button that blinks away between two steps of one reply does not end it. */
  const SETTLE_MS = 1500;

  // Really on screen: laid out with a size, and not hidden by visibility or opacity on it or anything above it.
  function shown(/** @type {Element} */ el) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.opacity !== '0';
  }

  function busy() {
    for (const el of document.querySelectorAll(CANDIDATES)) {
      const label = ['aria-label', 'title', 'data-testid'].map((a) => el.getAttribute(a) || '').join(' ');
      if (NOT_A_REPLY.test(label)) continue;
      if (/** @type {HTMLButtonElement} */ (el).disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if (shown(el)) return true;
    }
    return false;
  }

  // "Trip plan - Claude" -> "Trip plan". A bare site name means a chat with no title yet, and then
  // the tab's own title is what is sent (the same choice Amberlight's copy of the row ends up with).
  const BRAND = `(${site.brand})`;
  const BRAND_AFTER = new RegExp(`\\s*[-|\u2013\u2014]\\s*${BRAND}\\s*$`, 'i');
  const BRAND_BEFORE = new RegExp(`^${BRAND}\\s*[-|\u2013\u2014:]\\s*`, 'i');
  const BRAND_ONLY = new RegExp(`^${BRAND}$`, 'i');
  function title() {
    const whole = document.title.replace(/^\u200e/, '').trim();
    const cut = whole.replace(BRAND_AFTER, '').replace(BRAND_BEFORE, '').trim();
    return (BRAND_ONLY.test(cut) ? '' : cut) || document.title.trim() || site.name;
  }

  let last = '';
  let timer = 0;
  let stopped = false;
  let working = false;
  let quietSince = 0;

  function report(/** @type {boolean} */ force = false) {
    timer = 0;
    if (stopped) return;
    if (!chrome.runtime?.id) return stop(); // the extension went away: this copy is orphaned
    if (busy()) {
      working = true;
      quietSince = 0;
    } else if (working) {
      quietSince ||= Date.now();
      const left = quietSince + SETTLE_MS - Date.now();
      if (left > 0) timer = setTimeout(report, left);
      else working = false;
    }
    const state = { type: 'chat-state', site: site.id, busy: working, title: title().slice(0, 300), focused: document.visibilityState === 'visible' && document.hasFocus() };
    const key = JSON.stringify(state);
    if (!force && key === last) return;
    last = key;
    try {
      chrome.runtime.sendMessage(state).catch(() => {});
    } catch {
      stop();
    }
  }

  // Mutations arrive many times a second while a reply streams in: look at most five times a second.
  // A settle timer already running is left to run.
  const soon = () => {
    if (!timer && !stopped) timer = setTimeout(report, 200);
  };
  const observer = new MutationObserver(soon);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-label', 'aria-disabled', 'class', 'disabled', 'title', 'data-testid', 'hidden', 'style'],
  });
  // The title is text inside <head>, which the observer above does not see change in every browser.
  const head = document.querySelector('title');
  const titles = new MutationObserver(soon);
  if (head) titles.observe(head, { childList: true, characterData: true, subtree: true });
  const onFocus = () => report();
  const onAsk = (/** @type {any} */ msg) => {
    if (msg?.type === 'chat-report') report(true);
  };
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onFocus);
  document.addEventListener('visibilitychange', onFocus);
  chrome.runtime.onMessage.addListener(onAsk);

  function stop() {
    stopped = true;
    observer.disconnect();
    titles.disconnect();
    clearTimeout(timer);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onFocus);
    document.removeEventListener('visibilitychange', onFocus);
    try {
      chrome.runtime.onMessage.removeListener(onAsk);
    } catch {
      /* orphaned */
    }
    if (w.__dashlampStop === stop) delete w.__dashlampStop;
  }
  w.__dashlampStop = stop;

  report(true);
})();
