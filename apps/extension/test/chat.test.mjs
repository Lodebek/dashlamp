// Chat tabs without a browser: the state of each tab, what is sent, and how access is asked for,
// used and given back.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { SRC } from '../scripts/files.mjs';
import { vendoredScrub } from '../scripts/vendor-scrub.mjs';
import { permissionsFor, startSite, stopSite } from '../src/lib/chat-access.js';
import { applyReport, removeTabs } from '../src/lib/chat-tabs.js';
import { browserName } from '../src/lib/chat-store.js';
import { IDLE_BEAT_MS, needsSend, postTabs, uploadBody, WORKING_BEAT_MS } from '../src/lib/chat-upload.js';
import * as worker from '../src/lib/chat-worker.js';
import { allowedPatterns } from '../src/lib/site.js';
import { chatPatterns, SITES } from '../src/sites/index.js';

const claude = SITES.find((s) => s.id === 'claude');
const chatgpt = SITES.find((s) => s.id === 'chatgpt');
const SITE = 'https://preview-ab12--my-desk.amplify.app';

test('the copied scrubber is the one in packages/core today', () => {
  assert.equal(readFileSync(join(SRC, 'lib', 'scrub.js'), 'utf8').replace(/\r\n/g, '\n'), vendoredScrub(), 'run: npm run vendor -w @dashlamp/extension');
});

test('a chat site is never a place a DashLamp site may be', () => {
  const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));
  assert.deepEqual(allowedPatterns(manifest), ['https://*.amplify.app/*']);
  for (const p of chatPatterns()) assert.ok(manifest.optional_host_permissions.includes(p), p);
});

const report = (over) => ({ site: 'claude', title: 'Paper boats', busy: false, focused: false, ...over });
let n = 0;
const id = () => `id-${++n}`;

test('a tab goes ready, working, finished, then seen when looked at', () => {
  let r = applyReport({}, 7, report(), 1000, id);
  assert.equal(r.tabs['7'].state, 'ready');
  const tab = r.tabs['7'].id;
  assert.equal(applyReport(r.tabs, 7, report(), 2000, id).changed, false);
  r = applyReport(r.tabs, 7, report({ busy: true }), 3000, id);
  assert.deepEqual([r.tabs['7'].state, r.tabs['7'].since, r.changed], ['working', 3000, true]);
  r = applyReport(r.tabs, 7, report(), 45_000, id);
  assert.deepEqual([r.tabs['7'].state, r.tabs['7'].ran, r.tabs['7'].seen, r.tabs['7'].id], ['finished', 42, false, tab]);
  r = applyReport(r.tabs, 7, report({ focused: true }), 50_000, id);
  assert.deepEqual([r.tabs['7'].seen, r.tabs['7'].since, r.changed], [true, 45_000, true]);
  r = applyReport(r.tabs, 7, report({ busy: true }), 60_000, id);
  assert.deepEqual([r.tabs['7'].state, r.tabs['7'].seen, r.tabs['7'].ran], ['working', false, undefined]);
  // Another site in the same tab is another row.
  assert.notEqual(applyReport(r.tabs, 7, report({ site: 'chatgpt' }), 61_000, id).tabs['7'].id, tab);
  assert.deepEqual(removeTabs(r.tabs, () => true), { tabs: {}, changed: true });
});

test('what is sent: the agreed fields only, secrets in a title replaced, sites switched off left out', () => {
  const secret = `sk-ant-${'a1'.repeat(20)}`;
  const tabs = {
    1: { id: 'a', site: 'claude', title: `Fix ${secret}`, state: 'finished', since: 10_000, ran: 5, seen: false },
    2: { id: 'b', site: 'grok', title: 'Switched off', state: 'ready', since: 10_000, seen: false },
    3: { id: 'c', site: 'claude', title: 'x'.repeat(300), state: 'working', since: 20_000, seen: false },
  };
  const body = uploadBody({ browserId: 'b-1', browserName: 'Chrome', deviceName: 'Desk\nPC', tabs, siteName: (s) => (s === 'claude' ? 'Claude' : undefined), now: 70_000 });
  assert.deepEqual(Object.keys(body), ['browser_id', 'browser_name', 'device_name', 'tabs']);
  assert.equal(body.device_name, 'Desk PC');
  assert.equal(body.tabs.length, 2);
  assert.deepEqual(body.tabs[1], { tab_id: 'a', site: 'Claude', state: 'finished', title: 'Fix [REDACTED:anthropic-key]', state_seconds_ago: 60, ran_seconds: 5, seen: false });
  assert.equal(body.tabs[0].title.length <= 100, true);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(secret));
  const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [i, { ...tabs[1], id: `t${i}` }]));
  assert.equal(uploadBody({ browserId: 'b', browserName: 'Edge', deviceName: 'PC', tabs: many, siteName: () => 'Claude', now: 0 }).tabs.length, 30);
});

test('the upload: the light\'s sign-in, a wrapped body, and each answer named', async () => {
  let seen;
  const answer = (status) => async (url, init) => {
    seen = { url, init };
    return new Response('{}', { status });
  };
  assert.deepEqual(await postTabs(SITE, { a: '../../é' }, answer(200)), { ok: true });
  assert.equal(seen.url, `${SITE}/api/v1/me/browser-tabs`);
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.credentials, 'include');
  assert.equal(seen.init.redirect, 'error');
  assert.equal(seen.init.headers['x-dashlamp-client'], 'light/1');
  assert.equal(seen.init.headers['content-type'], 'application/json');
  assert.equal(Buffer.from(JSON.parse(seen.init.body).$b64, 'base64url').toString('utf8'), JSON.stringify({ a: '../../é' }));
  for (const [status, reason] of [[401, 'signed_out'], [404, 'outdated_site'], [409, 'outdated_site'], [429, 'unreachable'], [503, 'unreachable'], [400, 'refused']]) {
    assert.deepEqual(await postTabs(SITE, {}, answer(status)), { ok: false, reason }, String(status));
  }
  assert.deepEqual(await postTabs(SITE, {}, async () => { throw new TypeError('Failed to fetch'); }), { ok: false, reason: 'unreachable' });
});

test('repeating: a failed send, and a quiet time while tabs are open', () => {
  const tabs = (state) => ({ 1: { state } });
  assert.equal(needsSend({ at: 0, ok: false }, {}, 1), true);
  assert.equal(needsSend({ at: 0, ok: true }, {}, 10 ** 9), false);
  assert.equal(needsSend({ at: 0, ok: true }, tabs('working'), WORKING_BEAT_MS), true);
  assert.equal(needsSend({ at: 0, ok: true }, tabs('ready'), WORKING_BEAT_MS), false);
  assert.equal(needsSend({ at: 0, ok: true }, tabs('ready'), IDLE_BEAT_MS), true);
});

test('the browser is named from its own brand list', () => {
  const of = (...brands) => browserName({ userAgentData: { brands: brands.map((brand) => ({ brand })) } });
  assert.equal(of('Chromium', 'Microsoft Edge'), 'Edge');
  assert.equal(of('Google Chrome', 'Chromium'), 'Chrome');
  assert.equal(browserName({}), 'Browser');
});

/** A stand-in for the parts of chrome.* Chat tabs uses. */
function fakeChrome({ granted = [], site = SITE } = {}) {
  const have = new Set(granted);
  const calls = [];
  const scripts = new Map();
  const area = (data) => ({
    data,
    get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, structuredClone(data[k])])),
    set: async (values) => void Object.assign(data, structuredClone(values)),
  });
  const all = (p) => [...(p.permissions ?? []), ...(p.origins ?? [])];
  return {
    calls,
    scripts,
    have,
    storage: { local: area({ site }), session: area({}) },
    runtime: { getPlatformInfo: async () => ({ os: 'win' }) },
    permissions: {
      contains: async (p) => all(p).every((x) => have.has(x)),
      remove: async (p) => {
        calls.push(['remove', all(p).join(' ')]);
        for (const x of all(p)) have.delete(x);
        return true;
      },
    },
    scripting: {
      getRegisteredContentScripts: async ({ ids }) => ids.filter((i) => scripts.has(i)).map((i) => scripts.get(i)),
      registerContentScripts: async (list) => list.forEach((s) => scripts.set(s.id, s)),
      unregisterContentScripts: async ({ ids }) => ids.forEach((i) => scripts.delete(i)),
      executeScript: async (o) => void calls.push(['inject', o.target.tabId, o.files.join(' ')]),
    },
    tabs: { query: async () => [{ id: 5 }, { id: 6, discarded: true }], sendMessage: async () => {} },
  };
}

test('one site asks for its own host and scripting, nothing else', () => {
  assert.deepEqual(permissionsFor(claude), { permissions: ['scripting'], origins: ['https://claude.ai/*'] });
});

test('without access nothing is registered or injected; with it, open tabs are watched too', async () => {
  const none = fakeChrome();
  assert.equal(await startSite(none, claude), false);
  assert.equal(none.scripts.size + none.calls.length, 0);
  const api = fakeChrome({ granted: ['scripting', 'https://claude.ai/*'] });
  assert.equal(await startSite(api, claude), true);
  assert.equal(await startSite(api, claude), true);
  assert.deepEqual([...api.scripts.keys()], ['chat-claude']);
  assert.deepEqual(api.scripts.get('chat-claude').js, ['sites/claude.js', 'chat/watch.js']);
  assert.deepEqual(api.calls[0], ['inject', 5, 'sites/claude.js chat/watch.js']);
});

test('giving access back: the host at once, scripting with the last site', async () => {
  const api = fakeChrome({ granted: ['scripting', 'https://claude.ai/*', 'https://chatgpt.com/*'] });
  await stopSite(api, claude, [chatgpt]);
  assert.ok(api.have.has('scripting'));
  assert.ok(!api.have.has('https://claude.ai/*'));
  await stopSite(api, chatgpt, []);
  assert.deepEqual([...api.have], []);
});

let sent;
beforeEach(() => {
  sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(Buffer.from(JSON.parse(init.body).$b64, 'base64url').toString('utf8')));
    return new Response('{}', { status: 200 });
  };
});

test('off by default: a report from a tab is ignored and nothing is sent', async () => {
  globalThis.chrome = fakeChrome({ granted: [`${SITE}/*`] });
  await worker.onReport({ site: 'claude', title: 'Paper boats', busy: true }, 5);
  await worker.onAlarm();
  await worker.onStart();
  assert.equal(sent.length, 0);
});

test('switched on without the access: stays off. With it: rows are sent, and switching off removes them', async () => {
  globalThis.chrome = fakeChrome({ granted: [`${SITE}/*`] });
  assert.equal((await worker.turnOn('claude')).ok, false);
  assert.equal(sent.length, 0);
  chrome.have.add('scripting').add('https://claude.ai/*');
  assert.equal((await worker.turnOn('claude')).ok, true);
  await worker.onReport({ site: 'claude', title: 'Paper boats', busy: true }, 5);
  assert.deepEqual([sent.at(-1).tabs[0].site, sent.at(-1).tabs[0].state, sent.at(-1).device_name], ['Claude', 'working', 'Windows PC']);
  const browserId = sent.at(-1).browser_id;
  await worker.rename('  Study   laptop ');
  assert.deepEqual([sent.at(-1).device_name, sent.at(-1).browser_id], ['Study laptop', browserId]);
  await worker.onMoved(5, 'https://claude.ai/chat/2');
  assert.equal(sent.at(-1).tabs.length, 1, 'moving within the site keeps the row');
  await worker.onMoved(5, undefined);
  assert.deepEqual(sent.at(-1).tabs, [], 'gone somewhere we may not see');
  await worker.onReport({ site: 'claude', title: 'Paper boats', busy: false }, 5);
  await worker.turnOff('claude');
  assert.deepEqual(sent.at(-1).tabs, []);
  assert.deepEqual([...chrome.have], [`${SITE}/*`]);
  assert.equal(chrome.scripts.size, 0);
});

test('access taken away in the browser switches the site off', async () => {
  globalThis.chrome = fakeChrome({ granted: [`${SITE}/*`, 'scripting', 'https://claude.ai/*'] });
  await worker.turnOn('claude');
  await worker.onReport({ site: 'claude', title: 'Paper boats', busy: false }, 5);
  chrome.have.delete('https://claude.ai/*');
  await worker.reconcile();
  assert.deepEqual(chrome.storage.local.data.chat.sites, {});
  assert.deepEqual(sent.at(-1).tabs, []);
});
