/**
 * Settings and first run: the person enters their site's address, the browser asks them to allow
 * access to that one site, the service worker checks it is a DashLamp site and saves it.
 *
 * The disclosure above the form says what is read and kept before anything is read. Nothing is
 * fetched until the person presses "Allow access and connect" and the browser grants access.
 */
import { permissionsFor } from './lib/chat-access.js';
import { browserName, chatSettings, lastSent } from './lib/chat-store.js';
import { SEND_TROUBLE_TEXT } from './lib/chat-upload.js';
import { h, icon, mark } from './lib/dom.js';
import { SIGN_IN_PATH } from './lib/open.js';
import { TROUBLE_TEXT } from './lib/queue.js';
import { describePatterns, hostOf, mayAsk, parseSiteAddress, permissionPattern } from './lib/site.js';
import { load } from './lib/store.js';
import { SITES } from './sites/index.js';
import { ago, sessions } from './lib/words.js';

/** @typedef {import('./lib/store.js').Reading} Reading */

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const form = /** @type {HTMLFormElement} */ ($('connect'));
const input = /** @type {HTMLInputElement} */ ($('address'));
const connectBtn = /** @type {HTMLButtonElement} */ ($('connect-btn'));
const result = $('result');
const connected = $('connected');
const change = /** @type {HTMLDetailsElement} */ ($('change'));
const summary = $('change-summary');

$('brand').prepend(mark(26));
for (const li of document.querySelectorAll('.facts li')) {
  li.prepend(icon(/** @type {any} */ (li.getAttribute('data-icon')), 18));
}
$('address-hint').textContent = `The address you open DashLamp at. This version can connect to ${describePatterns()}.`;
$('version').textContent = `DashLamp ${chrome.runtime.getManifest().version}`;

/** @param {string} text @param {'info' | 'good' | 'bad'} [tone] */
function say(text, tone = 'info') {
  result.className = `result ${tone}`;
  result.replaceChildren(icon(tone === 'good' ? 'checkCircle' : tone === 'bad' ? 'alert' : 'clock', 18), h('span', {}, text));
  // The result sits below the disclosure; on a short window it would otherwise be out of sight.
  result.scrollIntoView({ block: 'nearest' });
}

/** One sentence about a reading. @param {Reading} r */
function describe(r) {
  switch (r.kind) {
    case 'ok': {
      const n = r.items.length;
      const what = n ? `${sessions(n)} ${n === 1 ? 'needs' : 'need'} you right now.` : 'Nothing needs you right now.';
      return `You're signed in. ${what} (Checked ${ago(r.at)}.)`;
    }
    case 'signed_out':
      return "You're signed out there. Sign in on the site, and the light picks it up within a minute.";
    case 'unreachable':
      return `It could not be read just now. ${TROUBLE_TEXT[r.reason]} (Tried ${ago(r.at)}.)`;
    case 'no_access':
      return "The browser's access to the site is turned off. Connect again below to allow it.";
    case 'not_set_up':
      return '';
  }
}

async function paint() {
  const saved = await load();
  if (saved.site) {
    connected.hidden = false;
    $('connected-host').textContent = hostOf(saved.site);
    $('connected-state').textContent = saved.reading && saved.reading.kind !== 'not_set_up' ? describe(saved.reading) : 'Checking\u2026';
    $('sign-in').hidden = saved.reading?.kind !== 'signed_out';
    summary.hidden = false;
    connectBtn.textContent = 'Allow access and connect instead';
  } else {
    connected.hidden = true;
    summary.hidden = true;
    change.open = true;
    connectBtn.textContent = 'Allow access and connect';
  }
}

/** @param {boolean} on */
function busy(on) {
  for (const b of document.querySelectorAll('button')) /** @type {HTMLButtonElement} */ (b).disabled = on;
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const parsed = parseSiteAddress(input.value);
  if (!parsed.ok) {
    say(parsed.message, 'bad');
    return;
  }
  const { origin } = parsed;
  const host = hostOf(origin);
  if (!mayAsk(origin)) {
    say(`This version can connect only to ${describePatterns()}, and ${host} is not one of them.`, 'bad');
    return;
  }
  busy(true);
  say(`Waiting for your browser to allow access to ${host}\u2026`);
  // Asked straight from the click: the browser shows its own prompt naming this one site.
  chrome.permissions
    .request({ origins: [permissionPattern(origin)] })
    .then(async (granted) => {
      if (!granted) {
        say('Access was not allowed, so nothing was saved and nothing was read.', 'bad');
        return;
      }
      say(`Checking ${host}\u2026`);
      /** @type {any} */
      const res = await chrome.runtime.sendMessage({ type: 'connect', origin });
      if (!res?.ok) {
        say(res?.message ?? 'Something went wrong. Please try again.', 'bad');
        return;
      }
      input.value = '';
      change.open = false;
      await paint(); // lay the page out as connected first, so the message is scrolled to where it ends up
      say(`Connected to ${host}. ${describe(res.reading)}`, res.reading?.kind === 'ok' ? 'good' : 'info');
    })
    .catch((/** @type {unknown} */ err) => say(err instanceof Error ? err.message : String(err), 'bad'))
    .finally(() => {
      busy(false);
      void paint();
    });
});

$('check-now').addEventListener('click', async () => {
  busy(true);
  say('Checking\u2026');
  /** @type {any} */
  const r = await chrome.runtime.sendMessage({ type: 'refresh' }).catch(() => null);
  busy(false);
  await paint();
  if (r?.kind) say(describe(r), r.kind === 'ok' ? 'good' : 'info');
});

$('sign-in').addEventListener('click', () => {
  void chrome.runtime.sendMessage({ type: 'open', path: SIGN_IN_PATH });
});

$('remove').addEventListener('click', async () => {
  busy(true);
  /** @type {any} */
  const res = await chrome.runtime.sendMessage({ type: 'forget' }).catch(() => null);
  busy(false);
  await paint();
  if (!res?.ok) {
    say('Something went wrong. Please try again.', 'bad');
    return;
  }
  say(
    res.permissionDropped
      ? 'Access removed. The address and the saved list are gone from this browser, and the browser no longer lets this extension read the site.'
      : "The address and the saved list are gone. The browser still lists access to the site; you can take it away in the browser's extension settings.",
    'good',
  );
});

// Chat tabs: one checkbox per site, checked while that site's tabs are shown.
const siteBoxes = new Map();
for (const site of SITES) {
  const box = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', id: `site-${site.id}` }));
  siteBoxes.set(site.id, box);
  $('chat-sites').append(h('label', { class: 'site' }, box, h('span', {}, `Show ${site.name} tabs in my Queue`, h('span', { class: 'hint' }, ` ${site.hosts[0]}`))));
  box.addEventListener('change', () => {
    const on = box.checked;
    // Asked straight from the click: the browser shows its own prompt naming the site.
    const asked = on ? chrome.permissions.request(/** @type {any} */ (permissionsFor(site))) : Promise.resolve(true);
    box.disabled = true;
    void asked
      .then(async (granted) => {
        if (!granted) return { ok: false, message: `Access was not allowed, so ${site.name} stays off.` };
        return chrome.runtime.sendMessage({ type: on ? 'chat-on' : 'chat-off', site: site.id });
      })
      .catch((/** @type {unknown} */ err) => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
      .then(async (/** @type {any} */ res) => {
        box.disabled = false;
        await paintChat();
        if (!res?.ok) $('chat-status').textContent = res?.message ?? 'Something went wrong. Please try again.';
      });
  });
}

const nameInput = /** @type {HTMLInputElement} */ ($('device-name'));
$('name-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  /** @type {any} */
  const res = await chrome.runtime.sendMessage({ type: 'chat-name', name: nameInput.value }).catch(() => null);
  await paintChat();
  $('chat-status').textContent = res?.ok ? 'Name saved.' : (res?.message ?? 'Something went wrong. Please try again.');
});

async function paintChat() {
  const [saved, chat, sent] = await Promise.all([load(), chatSettings(), lastSent()]);
  $('chat-first').hidden = !!saved.site;
  let on = 0;
  for (const site of SITES) {
    const box = siteBoxes.get(site.id);
    box.checked = !!chat.sites[site.id];
    box.disabled = !saved.site;
    if (box.checked) on++;
  }
  if (document.activeElement !== nameInput) nameInput.value = chat.deviceName;
  $('name-hint').textContent = `Rows read "${browserName()} on ${chat.deviceName}".`;
  $('chat-status').textContent = !on || !sent
    ? ''
    : sent.ok
      ? `Sent to your Queue ${ago(sent.at)}: ${sent.count === 1 ? '1 tab' : `${sent.count} tabs`}.`
      : `Not sent ${ago(sent.at)}: ${SEND_TROUBLE_TEXT[sent.reason ?? 'unreachable']}.`;
}

chrome.storage.onChanged.addListener((_, area) => {
  if (area !== 'local') return;
  void paint();
  void paintChat();
});
void paintChat();
void paint().then(() => {
  if (connected.hidden) input.focus();
});
