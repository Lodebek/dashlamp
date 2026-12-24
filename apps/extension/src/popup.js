/**
 * The popup: the sessions that need the person, or why the light cannot say.
 *
 * It shows the last reading at once (marked "Checking..."), asks the service worker for a fresh
 * one, and shows that. A count is only ever shown from a read that just succeeded; when the site
 * cannot be read, the popup says so and gives the last good time, in the past tense.
 */
import { chatSettings, lastSent } from './lib/chat-store.js';
import { SEND_TROUBLE_TEXT } from './lib/chat-upload.js';
import { h, icon, mark } from './lib/dom.js';
import { QUEUE_PATH, SIGN_IN_PATH, sessionPath } from './lib/open.js';
import { KIND_LABEL, TROUBLE_TEXT } from './lib/queue.js';
import { hostOf } from './lib/site.js';
import { load } from './lib/store.js';
import { SITES } from './sites/index.js';
import { ago, clock, duration, sessions } from './lib/words.js';

/** @typedef {import('./lib/store.js').Reading} Reading */

const main = /** @type {HTMLElement} */ (document.getElementById('main'));
const checked = /** @type {HTMLElement} */ (document.getElementById('checked'));
const queueLink = /** @type {HTMLAnchorElement} */ (document.getElementById('open-queue'));
const settingsLink = /** @type {HTMLAnchorElement} */ (document.getElementById('open-settings'));
document.getElementById('brand')?.prepend(mark(22));

/** Waits longer than this are shown in amber, as on the Queue page. */
const LONG_WAIT_S = 10 * 60;

/** Opens a page of the person's site (the service worker brings an open tab forward). */
function open(/** @type {string} */ path) {
  void chrome.runtime
    .sendMessage({ type: 'open', path })
    .catch(() => {})
    .finally(() => window.close());
}

function openSettings() {
  void chrome.runtime.openOptionsPage().finally(() => window.close());
}

settingsLink.addEventListener('click', (e) => {
  e.preventDefault();
  openSettings();
});
queueLink.addEventListener('click', (e) => {
  e.preventDefault();
  open(QUEUE_PATH);
});

/**
 * @param {string} glyph
 * @param {'' | 'green' | 'accent'} tone
 * @param {string} title
 * @param {Array<string | null>} lines
 * @param {HTMLElement[]} actions
 */
function state(glyph, tone, title, lines, actions) {
  return h(
    'section',
    { class: 'state' },
    h('span', { class: `glyph ${tone}` }, icon(/** @type {any} */ (glyph), 18)),
    h('h1', {}, title),
    ...lines.filter((l) => l).map((l) => h('p', {}, /** @type {string} */ (l))),
    actions.length ? h('div', { class: 'actions' }, actions) : null,
  );
}

const button = (/** @type {string} */ label, /** @type {() => void} */ onclick, primary = false) =>
  h('button', { type: 'button', class: primary ? 'btn primary' : 'btn', onclick }, label);

/**
 * @param {Extract<Reading, { kind: 'ok' }>} r
 * @param {import('./lib/queue.js').Item} item
 */
function itemLink(r, item) {
  const waited = Math.max(0, Date.now() / 1000 - r.skew - item.since);
  const age = waited < 45 ? 'just now' : duration(waited);
  const path = sessionPath(item.id);
  return h(
    'a',
    {
      class: 'item',
      href: new URL(path, r.site).href,
      'data-session': item.id,
      onclick: (/** @type {Event} */ e) => {
        e.preventDefault();
        open(path);
      },
    },
    h(
      'span',
      { class: 'meta' },
      h('span', { class: 'where' }, h('b', {}, item.project || 'No project'), ' \u00b7 ', item.pc),
      h('span', { class: `age tabular${waited > LONG_WAIT_S ? ' long' : ''}`, title: `Waiting since ${clock((item.since + r.skew) * 1000)}` }, icon('clock', 13), h('span', { class: 'sr-only' }, 'waiting '), age),
    ),
    h('span', { class: 'title' }, item.title),
    h('span', { class: 'kind' }, h('span', { class: 'pill amber' }, KIND_LABEL[item.status]), icon('chevronRight', 16)),
  );
}

const atDeskNote = (/** @type {number} */ n) =>
  n === 1 ? '1 more session is waiting that can only be answered at your desk.' : `${n} more sessions are waiting that can only be answered at your desk.`;

/**
 * @param {Reading} r
 * @param {{ at: number, count: number } | undefined} lastOk
 * @param {boolean} checking
 */
function render(r, lastOk, checking) {
  document.body.dataset.state = r.kind;
  queueLink.hidden = r.kind === 'not_set_up';
  checked.textContent = checking ? 'Checking\u2026' : r.kind === 'not_set_up' ? '' : `Checked ${ago(r.at)}`;

  switch (r.kind) {
    case 'not_set_up':
      main.replaceChildren(
        state('link', 'accent', 'Connect your DashLamp site', ["Enter your site's address once. Then this button shows how many of your AI sessions are waiting for you."], [
          button('Set up', openSettings, true),
        ]),
      );
      return;
    case 'no_access':
      main.replaceChildren(
        state('lock', '', `Access to ${hostOf(r.site)} is turned off`, ["The browser's extension settings took away this light's access to your site, so it cannot read anything."], [
          button('Open settings', openSettings, true),
        ]),
      );
      return;
    case 'signed_out':
      main.replaceChildren(
        state('lock', '', `You're signed out of ${hostOf(r.site)}`, ['Sign in on your site. This light picks it up within a minute.'], [
          button('Sign in', () => open(SIGN_IN_PATH), true),
        ]),
      );
      return;
    case 'unreachable': {
      const status = r.status && r.reason === 'server_error' ? ` (${r.status})` : '';
      const last = lastOk
        ? `Last reached at ${clock(lastOk.at)}${lastOk.count ? `, when ${sessions(lastOk.count)} needed you` : ''}. That may have changed since.`
        : null;
      main.replaceChildren(
        state('signalOff', '', `Can't reach ${hostOf(r.site)}`, [`${TROUBLE_TEXT[r.reason]}${status}`, last], [
          button('Try again', () => void check(), true),
        ]),
      );
      return;
    }
    case 'ok': {
      const n = r.items.length;
      if (n === 0) {
        main.replaceChildren(
          state('checkCircle', 'green', 'Nothing needs you', [r.atDesk ? atDeskNote(r.atDesk) : 'When a session asks for you, a number appears on this button.'], []),
        );
        return;
      }
      main.replaceChildren(
        h('h1', { class: 'head' }, 'Needs you', h('span', { class: 'count tabular' }, String(n))),
        h('ul', { class: 'list' }, r.items.map((item) => h('li', {}, itemLink(r, item)))),
        ...(r.atDesk ? [h('p', { class: 'note' }, atDeskNote(r.atDesk))] : []),
      );
      return;
    }
  }
}

async function check() {
  const before = await load();
  if (!before.site) {
    render({ kind: 'not_set_up' }, undefined, false);
    return;
  }
  if (before.reading && before.reading.kind !== 'not_set_up') {
    render(before.reading, before.lastOk, true);
  } else {
    checked.textContent = 'Checking\u2026';
    main.replaceChildren(h('p', { class: 'muted' }, `Checking ${hostOf(before.site)}\u2026`));
  }
  /** @type {any} */
  const fresh = await chrome.runtime.sendMessage({ type: 'refresh' }).catch(() => null);
  const after = await load();
  render(fresh && typeof fresh.kind === 'string' ? fresh : (after.reading ?? { kind: 'not_set_up' }), after.lastOk, false);
}

/** One line on Chat tabs, once a site is connected: what is shown, or where to switch it on. */
async function chatLine() {
  const line = /** @type {HTMLElement} */ (document.getElementById('chatline'));
  const [saved, chat, sent] = await Promise.all([load(), chatSettings(), lastSent()]);
  line.hidden = !saved.site;
  const on = SITES.filter((s) => chat.sites[s.id]).map((s) => s.name);
  if (on.length === 0) {
    const link = h('a', { href: '#', onclick: (/** @type {Event} */ e) => (e.preventDefault(), openSettings()) }, 'Show chat tabs in your Queue');
    line.replaceChildren(link);
    return;
  }
  const trouble = sent && !sent.ok ? ` Not sent: ${SEND_TROUBLE_TEXT[sent.reason ?? 'unreachable']}.` : '';
  line.replaceChildren(`Chat tabs in your Queue: ${on.join(', ')}.${trouble}`);
}

chrome.storage.onChanged.addListener((_, area) => {
  if (area === 'local') void chatLine();
});
void chatLine();
void check();
