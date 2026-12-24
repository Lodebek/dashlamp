/**
 * The DashLamp browser extension (apps/extension): the toolbar light and Chat tabs, in real browsers against the real
 * web app, API and PC program of the private stack (src/stack.ts). Pretend sessions ask questions
 * through the real hook (src/standin.ts); nothing calls a model.
 *
 * Which build each step loads:
 *   1      the store package: the zip from apps/extension/store/build-zip.mjs, unpacked
 *   2 - 8  the dev build (apps/extension/scripts/dev-build.mjs): the same files, with
 *          "http://localhost/*" added to the manifest's optional_host_permissions
 *   9      the dev build with a stand-in chat site on http://127.0.0.1, a page this test serves
 *          itself (no real chat site is contacted)
 *
 * The site is reached through a relay on its own port (src/extension.ts Relay), so step 6 can take
 * the site away and bring it back while the web app keeps running.
 *
 * What a test cannot do, and how it is covered:
 *   - Click the browser's own "Allow access?" prompt. Step 2 switches on access for localhost in
 *     the browser's extensions page first (approveSiteAccess); the extension's real
 *     permissions.request then succeeds without a prompt. The prompt itself needs a manual check.
 *   - Click a desktop notification. Step 4 calls the function the click listener calls.
 *
 * Screenshots of every popup state and the settings page go to notes/extension-shots/ (or
 * DASHLAMP_EXTENSION_SHOTS). Runs only through `npm run e2e -w @dashlamp/e2e -- test/extension.test.ts`.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDev } from '../../../apps/extension/scripts/dev-build.mjs';
import { buildZip } from '../../../apps/extension/store/build-zip.mjs';
import { sleep, until } from '../src/claude.js';
import {
  approveSiteAccess,
  inWorker,
  launchWithExtension,
  light,
  notificationIds,
  Popup,
  recordedNotifications,
  recordNotifications,
  Relay,
  stopWorker,
  stored,
  type ExtBrowser,
} from '../src/extension.js';
import { askingSession, type HookCall } from '../src/standin.js';
import { pick, startStack, type Stack } from '../src/stack.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any;

const ON = process.env.DASHLAMP_E2E === '1';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const NOTES = path.resolve(REPO, '..', 'notes');
const SHOTS = process.env.DASHLAMP_EXTENSION_SHOTS ?? (fs.existsSync(NOTES) ? path.join(NOTES, 'extension-shots') : path.join(REPO, 'packages/e2e/gallery/extension'));
const shot = (name: string) => path.join(SHOTS, `${name}.png`);

/** startStack waits up to 20 minutes for another run to free ports 3210/3211; the hook must outlast that. */
const STACK_WAIT = 25 * 60_000;
/** Steps that sign in, wait for the minute alarm and answer on the site page take longer than the default. */
const LONG_STEP = 7 * 60_000;

const AMBER = [240, 180, 63, 255];
const GREY = [107, 112, 121, 255];

let s: Stack;
let tmp: string;
let devDir: string;
const relay = new Relay(3210);
let SITE = '';
let HOST = '';
const asks: HookCall[] = [];
const notes: string[] = [];
const note = (line: string) => {
  notes.push(line);
  console.log(`[extension] ${line}`);
};

function unzip(file: string, dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const win = process.platform === 'win32';
  const tool = win ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'unzip';
  const r = spawnSync(tool, win ? ['-xf', file, '-C', dir] : ['-q', file, '-d', dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`Could not unpack the store zip: ${r.stderr}`);
}

/** True when the element is wholly inside the visible part of the page (to within a pixel of rounding); else where it is. */
const inViewport = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return (r.top >= -1 && r.bottom <= window.innerHeight + 1) || `top ${r.top}, bottom ${r.bottom}, window ${window.innerHeight}, scrolled ${window.scrollY}`;
  });

/** The settings page the extension opened by itself on install. */
function settingsPage(b: ExtBrowser): Promise<Page> {
  const url = `chrome-extension://${b.id}/settings.html`;
  return until(() => b.context.pages().find((p) => p.url() === url), 'the settings page to open on install', 20_000);
}

/**
 * Opens the real popup, waits for its own check, and takes its pictures.
 *
 * Edge sometimes closes an open popup by itself a few seconds after it starts (seen with no
 * notification and nothing from the extension involved: a spike closed it about 5.2 s after launch
 * every time, with or without a notification). If that happens here, the popup is opened once more
 * and the close is written to run-notes.txt, so it stays visible.
 */
async function popup(b: ExtBrowser, name?: string, dark = false): Promise<{ p: Popup; text: string }> {
  for (let attempt = 1; ; attempt++) {
    const p = await Popup.open(b);
    try {
      const text = await p.settled();
      expect(text, 'nothing unfinished on show').not.toMatch(/\b(null|undefined|NaN)\b|\[object /);
      if (name) {
        await p.screenshot(shot(name));
        if (dark) await p.screenshot(shot(`${name}-dark`), 'dark');
        const size = await p.size();
        note(`${b.channel} popup "${name}": ${size.width}x${size.height}`);
      }
      return { p, text };
    } catch (e) {
      if (attempt >= 2 || !/popup closed/.test((e as Error).message)) throw e;
      note(`${b.channel} popup "${name ?? '(no picture)'}": closed by the browser before the test was done; opened again`);
    }
  }
}

async function signIn(page: Page): Promise<void> {
  await page.goto(`${SITE}/dev/sign-in?user=e2e&next=${encodeURIComponent('http://localhost:3210/app')}`);
  await page.waitForURL(/\/app$/, { timeout: 60_000 });
}

/** Gives this browser a signing key on the relay's origin and trusts it on the PC, as stack.ts does for its own browser. */
async function trustThisBrowser(page: Page): Promise<void> {
  await page.goto(`${SITE}/app/devices`);
  await page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Pair this device' }).first().click();
  await page.getByRole('button', { name: 'Create signing key' }).click();
  const dialog = page.getByRole('dialog');
  const fingerprint = await until(async () => (await dialog.innerText()).match(/\b[0-9a-f]{4}(?:[ -][0-9a-f]{4}){4}\b/)?.[0], 'the new key fingerprint', 30_000);
  const fp = fingerprint.replace(/ /g, '-');
  await until(() => (s.cli('sync'), s.cli('phones').includes(fp)), 'the PC to learn of the new key', 30_000);
  const trusted = s.cli('trust', fp);
  if (!/Trusted/.test(trusted)) throw new Error(`Could not trust this browser's key: ${trusted}`);
  await dialog.getByRole('button', { name: 'Done' }).click().catch(() => {});
}

interface ServerView {
  sessions: Array<{ session_id: string; title: string; status: string }>;
  waits: Array<{ session_id: string; answerable: boolean }>;
}
/**
 * One pretend session. The site gives it its own id (not the one the stand-in made up), so it is
 * found by its title, which the PC takes from the prompt "<name>: load test session"; onSite
 * fills in `id` and `title` from what the site lists.
 */
interface Asked {
  name: string;
  ask: HookCall;
  id: string;
  title: string;
}
const WAITING = ['NEEDS_YOU', 'PERMISSION', 'QUESTION'];
async function serverQueue(page: Page): Promise<ServerView> {
  const r = await page.request.get(`${SITE}/api/v1/me/queue`, { headers: { 'x-dashlamp-page': '99' } });
  return (await r.json()) as ServerView;
}
const isWaiting = (q: ServerView, id: string) =>
  q.sessions.some((x) => x.session_id === id && WAITING.includes(x.status)) && q.waits.some((w) => w.session_id === id && w.answerable);
async function serverNeeds(page: Page, id: string): Promise<boolean> {
  return isWaiting(await serverQueue(page), id);
}
/** Waits until the site lists every one of these sessions as waiting, and learns their ids and titles; says what it saw if not. */
async function onSite(page: Page, ones: Asked[], label: string): Promise<void> {
  try {
    await until(async () => {
      const q = await serverQueue(page);
      const found = ones.map((one) => q.sessions.find((x) => x.title.startsWith(`${one.name}:`) && isWaiting(q, x.session_id)));
      if (found.some((x) => !x)) return false;
      found.forEach((x, i) => Object.assign(ones[i]!, { id: x!.session_id, title: x!.title }));
      return true;
    }, label, 90_000);
  } catch (e) {
    const q = await serverQueue(page).catch((err: Error) => ({ error: err.message }));
    const seen = 'sessions' in q ? { sessions: q.sessions.map((x) => [x.session_id.slice(0, 8), x.status, x.title]), waits: q.waits.map((w) => [w.session_id.slice(0, 8), w.answerable]) } : q;
    const hooks = ones.map((o) => ({ name: o.name, finished: o.ask.finished, out: o.ask.out.slice(0, 300) }));
    throw new Error(`${(e as Error).message}\nsite: ${JSON.stringify(seen)}\nhooks: ${JSON.stringify(hooks)}\npc: ${s.cli('status').slice(0, 600)}`);
  }
}

async function ask(name: string): Promise<Asked> {
  const one = await askingSession(s.home, name, `Which colour for ${name}?`, ['Red', 'Blue']);
  asks.push(one.ask);
  return { name, ask: one.ask, id: '', title: '' };
}

/** Answers the question on the session's own page in this browser, as a person would. */
async function answerOnPage(page: Page, one: Asked): Promise<void> {
  if (!one.id) throw new Error(`${one.name} was never seen on the site`);
  await page.goto(`${SITE}/app/session/${one.id}`);
  await pick(page, /^Blue/);
  await page.getByRole('button', { name: /Sign and send answer/ }).first().click();
  const sentAt = Date.now();
  const done = await Promise.race([one.ask.done, sleep(90_000).then(() => null)]);
  if (!done) throw new Error('The PC never received the answer');
  // The PC looks for news every 3 seconds while a question is open. On December 20 one answer
  // took 23 seconds: the server's change counter had vouched for a reply it had not handed over.
  expect(Date.now() - sentAt, `seconds for ${one.name}'s answer to reach the PC`).toBeLessThan(12_000);
  await until(async () => !(await serverNeeds(page, one.id)), 'the site to stop listing the answered session', 60_000);
}

const refreshNow = (b: ExtBrowser) => inWorker(b, () => (globalThis as unknown as { dashlampLight: { refresh(): Promise<{ kind: string; items?: unknown[] }> } }).dashlampLight.refresh());
const openFromNotification = (b: ExtBrowser, id: string) =>
  inWorker(b, (nid: string) => (globalThis as unknown as { dashlampLight: { openFromNotification(id: string): Promise<void> } }).dashlampLight.openFromNotification(nid), `session:${id}`);
const hasAccess = (b: ExtBrowser, origin: string) => inWorker(b, (o: string) => chrome.permissions.contains({ origins: [`${o}/*`] }) as Promise<boolean>, origin);

async function connect(settings: Page): Promise<string> {
  await settings.bringToFront();
  await settings.getByLabel('Site address').fill(SITE);
  await settings.getByRole('button', { name: /^Allow access and connect/ }).click();
  return until(
    async () => {
      const t = await settings.locator('#result').innerText();
      return /Connected to|not allowed|did not answer|not a DashLamp|can connect only/.test(t) && t;
    },
    'the settings page to report the result',
    45_000,
  );
}

/** A store-sized (1280x800) picture: the real popup screenshot with one line of explanation. */
async function storePicture(b: ExtBrowser, popupPng: string, out: string, headline: string, sub: string): Promise<void> {
  const page = await b.context.newPage();
  const data = fs.readFileSync(popupPng).toString('base64');
  await page.setContent(`<!doctype html><html><body style="margin:0;width:1280px;height:800px;display:flex;align-items:center;justify-content:center;gap:72px;background:#f6f6f3;font-family:'Segoe UI Variable Text','Segoe UI',system-ui,sans-serif;color:#16181b">
    <div style="max-width:470px"><div style="font-size:44px;font-weight:650;letter-spacing:-0.02em;line-height:1.12">${headline}</div><div style="margin-top:18px;font-size:21px;color:#52575f;line-height:1.45">${sub}</div></div>
    <img src="data:image/png;base64,${data}" style="border-radius:12px;box-shadow:0 1px 2px rgb(22 24 27/.08),0 18px 48px -12px rgb(22 24 27/.28);border:1px solid #e2e2da">
  </body></html>`);
  await page.screenshot({ path: out });
  await page.close();
}

describe.skipIf(!ON)('DashLamp Light, the toolbar extension, in real browsers', () => {
  let B: ExtBrowser | undefined;
  let E: ExtBrowser | undefined;
  let settings: Page;
  let page: Page;
  let one: Asked;
  let two: Asked;
  let three: Asked;

  beforeAll(async () => {
    fs.mkdirSync(SHOTS, { recursive: true });
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-ext-e2e-'));
    devDir = buildDev(path.join(tmp, 'dev'));
    s = await startStack();
    await relay.start();
    SITE = `http://localhost:${relay.port}`;
    HOST = `localhost:${relay.port}`;
    note(`site under test: ${SITE} (relay to the web app on :3210)`);
  }, STACK_WAIT);

  afterAll(async () => {
    for (const a of asks) if (!a.finished) a.kill();
    await B?.close();
    await E?.close();
    await relay.stop();
    await s?.stop();
    if (notes.length) fs.writeFileSync(path.join(SHOTS, 'run-notes.txt'), `${new Date().toISOString()}\n${notes.join('\n')}\n`);
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* the OS temp cleaner gets it later */
    }
  });

  it('1. fresh install of the store package: the light says it is not set up, and the popup says what to do', async () => {
    const zip = buildZip(path.join(tmp, 'dashlamp-light.zip'));
    note(`store zip: ${zip.files.length} files, ${zip.bytes} bytes, sha256 ${zip.sha256}`);
    const dir = path.join(tmp, 'store');
    unzip(zip.file, dir);
    const A = await launchWithExtension('chrome', dir);
    try {
      const manifest = (await inWorker(A, () => chrome.runtime.getManifest())) as { optional_host_permissions: string[]; optional_permissions: string[]; host_permissions?: string[]; content_scripts?: unknown; permissions: string[] };
      expect(manifest.optional_host_permissions).toEqual([
        'https://*.amplify.app/*',
        'https://claude.ai/*',
        'https://chatgpt.com/*',
        'https://gemini.google.com/*',
        'https://grok.com/*',
        'https://www.meta.ai/*',
      ]);
      expect(manifest.optional_permissions).toEqual(['scripting']);
      expect(manifest.content_scripts).toBeUndefined();
      expect(manifest.host_permissions).toBeUndefined();
      expect(manifest.permissions).toEqual(['storage', 'alarms', 'notifications']);

      const page1 = await settingsPage(A);
      const l = await until(async () => {
        const x = await light(A);
        return x.text === '?' && x;
      }, 'the not-set-up badge', 20_000);
      expect(l.title).toMatch(/not set up/);
      expect(l.color).toEqual(GREY);
      expect(await stored(A)).toEqual({});

      const { p, text } = await popup(A, 'popup-1-not-set-up', true);
      expect(text).toContain('Connect your DashLamp site');
      expect(text).toContain('Set up');
      expect(text).not.toContain('Open queue');
      await p.close();

      await page1.bringToFront();
      await page1.screenshot({ path: shot('settings-1-first-run') });
      await page1.screenshot({ path: shot('settings-1-first-run-full'), fullPage: true });

      // The store build cannot be pointed at localhost: it says so, and asks the browser for nothing.
      await page1.getByLabel('Site address').fill('http://localhost:3210');
      await page1.getByRole('button', { name: 'Allow access and connect' }).click();
      await until(async () => (await page1.locator('#result').innerText()).includes('can connect only to addresses ending in .amplify.app'), 'the refusal', 10_000);
      expect(await stored(A)).toEqual({});
      expect(await inWorker(A, () => chrome.permissions.getAll())).toEqual({ origins: [], permissions: ['alarms', 'notifications', 'storage'] });
      expect(await page1.locator('#result').isVisible()).toBe(true);
      expect(await inViewport(page1, '#result'), 'the refusal is scrolled into view').toBe(true);
      await page1.screenshot({ path: shot('settings-1b-store-build-refuses-localhost') });
    } finally {
      await A.close();
    }
  });

  it('2. first run through the real settings page connects the local site (dev build)', async () => {
    B = await launchWithExtension('chrome', devDir);
    settings = await settingsPage(B);
    await until(async () => (await light(B!)).text === '?', 'the not-set-up badge', 20_000);
    expect(await hasAccess(B, SITE)).toBe(false);

    await approveSiteAccess(B, 'http://localhost/*');
    // Switched on in the browser, but the extension has no access until it asks.
    expect(await hasAccess(B, SITE)).toBe(false);

    const result = await connect(settings);
    expect(result).toContain(`Connected to ${HOST}`);
    expect(result).toContain('signed out');
    expect((await stored(B)).site).toBe(SITE);
    expect(await hasAccess(B, SITE)).toBe(true);
    const alarms = (await inWorker(B, () => chrome.alarms.getAll())) as Array<{ name: string; periodInMinutes: number }>;
    expect(alarms.map((a) => [a.name, a.periodInMinutes])).toEqual([['refresh', 1]]);
    await settings.screenshot({ path: shot('settings-2-connected-signed-out') });
  });

  it('3. signed out: the badge and the popup say so, and Sign in opens the site sign-in page', async () => {
    const l = await light(B!);
    expect(l.text).toBe('!');
    expect(l.color).toEqual(GREY);
    expect(l.title).toContain(`signed out of ${HOST}`);

    const { p, text } = await popup(B!, 'popup-2-signed-out', true);
    expect(text).toContain(`You're signed out of ${HOST}`);
    const before = new Set(B!.context.pages());
    await p.click('button', 'Sign in');
    const signInPage = await until(() => B!.context.pages().find((x) => !before.has(x)), 'the sign-in page to open', 15_000);
    await signInPage.waitForURL(`${SITE}/sign-in?next=%2Fapp`, { timeout: 30_000 });
    await signInPage.getByText(/Sign-in is not set up in this copy|Sign in/).first().waitFor({ timeout: 60_000 });
    note(`signed out: the popup button opened ${signInPage.url()}`);
    await signInPage.close();
  });

  it('4. signed in, one session asks: the minute alarm shows 1, it is notified once, the popup lists it and opens its page', async () => {
    page = await B!.context.newPage();
    await signIn(page);
    await trustThisBrowser(page);

    // The first good read after connecting: nothing waiting.
    const first = await refreshNow(B!);
    expect(first.kind).toBe('ok');
    expect(first.items).toHaveLength(0);
    expect((await light(B!)).text).toBe('');
    const { p: p0, text: t0 } = await popup(B!, 'popup-3-nothing-needs-you', true);
    expect(t0).toContain('Nothing needs you');
    await p0.close();

    await recordNotifications(B!);
    one = await ask('light-one');
    await onSite(page, [one], 'the session to reach the site');
    const title = one.title;

    // No clicks and no popup: the alarm alone has to pick it up, within one period.
    const waitStart = Date.now();
    const l = await until(async () => {
      const x = await light(B!);
      return x.text === '1' && x;
    }, 'the alarm to show 1 on the badge', 75_000);
    note(`badge went to 1 by the alarm ${Math.round((Date.now() - waitStart) / 1000)} s after the site had the session`);
    expect(l.color).toEqual(AMBER);
    expect(l.title).toMatch(/1 session needs you/);

    expect(await notificationIds(B!)).toEqual([`session:${one.id}`]);
    const made = await recordedNotifications(B!);
    expect(made, 'the worker kept running, so what it showed was recorded').not.toBeNull();
    expect(made!.map(([id, o]) => [id, o.title, o.message])).toEqual([[`session:${one.id}`, title, 'Has a question']]);
    expect(JSON.stringify(made)).not.toContain('Which colour');

    const { p, text } = await popup(B!, 'popup-4-one-waiting', true);
    expect(text).toContain(title);
    expect(text).toContain('Has a question');
    expect(text).toContain('E2E PC');
    expect(text).toContain('Open queue');
    expect(text).not.toContain('Which colour');

    // Clicking the session in the popup opens its page.
    const sessionUrl = `${SITE}/app/session/${one.id}`;
    await p.click('a.item');
    const tab = await until(() => B!.context.pages().find((x) => x.url() === sessionUrl), 'the session page to open from the popup', 20_000);
    await tab.getByRole('main').waitFor({ timeout: 60_000 });

    // A click on its notification brings that tab forward instead of opening another.
    await page.bringToFront();
    const count = B!.context.pages().length;
    await openFromNotification(B!, one.id);
    await sleep(1500);
    expect(B!.context.pages().length).toBe(count);
    const active = await inWorker(B!, async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url as string | undefined);
    expect(active).toBe(sessionUrl);
    expect(await notificationIds(B!), 'a clicked notification is cleared').toEqual([]);

    // With that tab closed, the same click opens the page in a new tab.
    await tab.close();
    await openFromNotification(B!, one.id);
    await until(() => B!.context.pages().find((x) => x.url() === sessionUrl), 'a new tab for the session', 20_000);
  }, LONG_STEP);

  it('5. three ask: badge 3; one answered on its page takes it to 2 and clears its notification; nobody is notified twice', async () => {
    await recordNotifications(B!);
    two = await ask('light-two');
    three = await ask('light-three');
    await onSite(page, [two, three], 'both sessions to reach the site');
    const titles = [one, two, three].map((x) => x.title);

    // Opening the popup reads at once.
    const { p, text } = await popup(B!, 'popup-5-three-waiting', true);
    for (const t of titles) expect(text).toContain(t);
    expect((await light(B!)).text).toBe('3');
    expect(await notificationIds(B!)).toEqual([`session:${three.id}`, `session:${two.id}`].sort());
    const made = (await recordedNotifications(B!))!;
    expect(made.map(([id]) => id).sort()).toEqual([`session:${three.id}`, `session:${two.id}`].sort());
    await p.close();
    await storePicture(B!, shot('popup-5-three-waiting'), shot('store-1-popup-1280x800'), 'See which AI sessions are waiting for you', 'A number on the toolbar button. One click lists them, and one more opens the session on your own DashLamp site, where you answer.');

    await answerOnPage(page, two);
    await recordNotifications(B!);
    const { p: p2, text: t2 } = await popup(B!, 'popup-6-two-left');
    expect((await light(B!)).text).toBe('2');
    expect(t2).not.toContain(titles[1]!);
    expect(await notificationIds(B!), 'the answered session has no notification; the other is untouched').toEqual([`session:${three.id}`]);
    expect(await recordedNotifications(B!), 'nobody notified again').toEqual([]);
    await p2.close();

    // The browser stops idle workers. A fresh one knows all this from storage alone.
    await inWorker(B!, () => {
      (globalThis as unknown as { __marker: number }).__marker = 1;
    });
    await stopWorker(B!, page);
    await settings.evaluate(() => chrome.runtime.sendMessage({ type: 'ping' }).catch(() => null));
    expect(await inWorker(B!, () => (globalThis as unknown as { __marker?: number }).__marker), 'a new worker, with nothing in memory').toBeUndefined();
    await recordNotifications(B!);
    const again = await refreshNow(B!);
    expect(again.items).toHaveLength(2);
    expect((await light(B!)).text).toBe('2');
    expect(await recordedNotifications(B!), 'a fresh worker does not notify again either').toEqual([]);
    expect(await notificationIds(B!)).toEqual([`session:${three.id}`]);
  }, LONG_STEP);

  it('6. the site goes away: the light says it cannot reach it, never the old number, and recovers', async () => {
    await relay.stop();
    try {
      const { p, text } = await popup(B!, 'popup-7-unreachable', true);
      const l = await light(B!);
      expect(l.text).toBe('\u2013');
      expect(l.color).toEqual(GREY);
      expect(l.title).toContain(`cannot reach ${HOST}`);
      expect(text).toContain(`Can't reach ${HOST}`);
      expect(text, 'the footer already opens the site').not.toContain('Open site');
      expect(text).toMatch(/Last reached at .+, when 2 sessions needed you\. That may have changed since\./);
      expect(await p.eval<number>(`document.querySelectorAll('a.item').length`)).toBe(0);
      expect(text).not.toContain('Needs you');
      await p.close();
    } finally {
      await relay.start();
    }

    const { p: p2, text: back } = await popup(B!);
    expect((await light(B!)).text).toBe('2');
    expect((await light(B!)).color).toEqual(AMBER);
    expect(back).toContain('Needs you');
    await p2.close();
  });

  it('7. Remove access forgets everything, and the site keeps working without the extension', async () => {
    await settings.bringToFront();
    await settings.reload();
    await until(async () => (await settings.locator('#connected-state').innerText()).includes('2 sessions need you'), 'the settings page to show the state', 20_000);
    await settings.screenshot({ path: shot('settings-3-connected-signed-in') });
    await settings.screenshot({ path: shot('store-2-settings-1280x800') });

    expect(await notificationIds(B!)).toEqual([`session:${three.id}`]);
    await settings.getByRole('button', { name: 'Remove access' }).click();
    await until(async () => (await settings.locator('#result').innerText()).includes('Access removed'), 'the removal to be confirmed', 20_000);
    expect(await inViewport(settings, '#result'), 'the confirmation is scrolled into view').toBe(true);
    expect(await stored(B!)).toEqual({});
    expect(await hasAccess(B!, SITE)).toBe(false);
    expect(await notificationIds(B!)).toEqual([]);
    expect(await inWorker(B!, () => chrome.alarms.getAll())).toEqual([]);
    const l = await light(B!);
    expect(l.text).toBe('?');
    expect(l.title).toMatch(/not set up/);
    await settings.screenshot({ path: shot('settings-4-access-removed') });
    const { p, text } = await popup(B!);
    expect(text).toContain('Connect your DashLamp site');
    await p.close();

    // The two still waiting are answered on the site; the extension stays silent.
    await answerOnPage(page, one);
    await answerOnPage(page, three);
    expect((await refreshNow(B!)).kind).toBe('not_set_up');
    expect(await notificationIds(B!)).toEqual([]);
  }, LONG_STEP);

  it('8. Edge: the same core flow (connect, one asks, three ask, one answered)', async () => {
    await B?.close();
    B = undefined;
    E = await launchWithExtension('msedge', devDir);
    const es = await settingsPage(E);
    const ep = await E.context.newPage();
    await signIn(ep);
    await trustThisBrowser(ep);
    await approveSiteAccess(E, 'http://localhost/*');
    const result = await connect(es);
    expect(result).toContain(`Connected to ${HOST}`);
    expect(result).toContain('Nothing needs you right now');
    await es.screenshot({ path: shot('edge-settings-connected') });

    await recordNotifications(E);
    const a = await ask('edge-one');
    await onSite(ep, [a], 'the session to reach the site');
    const titleA = a.title;
    const { p, text } = await popup(E, 'edge-popup-one-waiting');
    expect((await light(E)).text).toBe('1');
    expect((await light(E)).color).toEqual(AMBER);
    expect(text).toContain(titleA);
    expect(await notificationIds(E)).toEqual([`session:${a.id}`]);
    expect((await recordedNotifications(E))!.map(([id, o]) => [id, o.title, o.message])).toEqual([[`session:${a.id}`, titleA, 'Has a question']]);
    await p.click('a.item');
    await until(() => E!.context.pages().find((x) => x.url() === `${SITE}/app/session/${a.id}`), 'the session page to open in Edge', 20_000);

    const b = await ask('edge-two');
    const c = await ask('edge-three');
    await onSite(ep, [b, c], 'both sessions to reach the site');
    const { p: p3 } = await popup(E, 'edge-popup-three-waiting', true);
    expect((await light(E)).text).toBe('3');
    expect(await notificationIds(E)).toEqual([`session:${a.id}`, `session:${b.id}`, `session:${c.id}`].sort());
    await p3.close();

    await answerOnPage(ep, b);
    await recordNotifications(E);
    const { p: p2 } = await popup(E, 'edge-popup-two-left');
    expect((await light(E)).text).toBe('2');
    expect(await notificationIds(E)).toEqual([`session:${a.id}`, `session:${c.id}`].sort());
    expect(await recordedNotifications(E), 'nobody notified again').toEqual([]);
    await p2.close();
  }, LONG_STEP);

  it('9. Chat tabs: switched on for one site, its tab shows in the Queue as Working, then as finished, and leaves with the tab', async () => {
    await E?.close();
    E = undefined;
    // Our own tiny chat page: a title, and a Stop button while a "reply" is being written.
    const chat = http.createServer((_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><title>Paper boat folding - Stand-in</title><main>An invented chat.</main><form><button type="button" aria-label="Send message">Send</button></form>`);
    });
    await new Promise<void>((r) => chat.listen(0, '127.0.0.1', () => r()));
    const chatUrl = `http://127.0.0.1:${(chat.address() as { port: number }).port}/c/1`;
    const C = await launchWithExtension('chrome', buildDev(path.join(tmp, 'standin'), { standin: true }));
    try {
      const cs = await settingsPage(C);
      const queuePage = await C.context.newPage();
      await signIn(queuePage);
      await approveSiteAccess(C, 'http://localhost/*');
      const box = cs.getByRole('checkbox', { name: /^Show Stand-in chat tabs in my Queue/ });
      await until(() => box.isDisabled(), 'the site checkbox to wait for a connected site', 10_000);
      expect(await connect(cs)).toContain(`Connected to ${HOST}`);

      // Off by default: an open chat tab is not watched and nothing is registered.
      const chatPage = await C.context.newPage();
      await chatPage.goto(chatUrl);
      expect(await inWorker(C, () => chrome.permissions.contains({ permissions: ['scripting'] }))).toBe(false);
      expect(await stored(C)).not.toHaveProperty('chatSent');

      await approveSiteAccess(C, 'http://127.0.0.1/*');
      await cs.bringToFront();
      await box.check();
      await until(async () => (await cs.locator('#chat-status').innerText()).includes('Sent to your Queue'), 'the already open tab to be sent', 30_000);
      expect(await box.isChecked()).toBe(true);
      const scripts = (await inWorker(C, () => chrome.scripting.getRegisteredContentScripts())) as Array<{ id: string; matches: string[] }>;
      expect(scripts.map((x) => [x.id, x.matches])).toEqual([['chat-standin', ['http://127.0.0.1/*']]]);
      await cs.screenshot({ path: shot('settings-5-chat-tabs-on'), fullPage: true });

      const rows = async () => {
        const r = await queuePage.request.get(`${SITE}/api/v1/me/queue`, { headers: { 'x-dashlamp-page': '99' } });
        return ((await r.json()) as { browser_sessions?: Array<{ session_id: string; title: string; status: string; finished_at: number | null }> }).browser_sessions ?? [];
      };
      const queueText = async () => {
        await queuePage.bringToFront();
        await queuePage.goto(`${SITE}/app`);
        await queuePage.getByText('Paper boat folding').first().waitFor({ timeout: 60_000 });
        return (await queuePage.locator('main').innerText()).replace(/\s+/g, ' ');
      };
      /** The last group heading above the row. */
      const groupOf = (text: string) =>
        [...text.slice(0, text.indexOf('Paper boat folding')).matchAll(/Needs you|Failed|New results|Working|Idle/gi)].at(-1)?.[0].toLowerCase();

      // The reply starts: Working.
      await chatPage.bringToFront();
      await chatPage.evaluate(() => document.querySelector('form')!.insertAdjacentHTML('beforeend', '<button type="button" aria-label="Stop response">Stop</button>'));
      await until(async () => (await rows())[0]?.status === 'WORKING', 'the server to hear the reply is being written', 30_000);
      const working = await queueText();
      expect(working).toContain('Stand-in chat');
      expect(working).toMatch(/Chrome on (Windows PC|Mac|Linux PC)/);
      expect(groupOf(working)).toBe('working');

      // The reply ends.
      await chatPage.evaluate(() => document.querySelector('[aria-label="Stop response"]')!.remove());
      await until(async () => !!(await rows())[0]?.finished_at, 'the server to hear the reply finished', 30_000);
      const done = await queueText();
      note(`chat tab after the reply: group "${groupOf(done)}"`);
      expect(groupOf(done)).toMatch(/new results|idle/);
      expect(await rows()).toHaveLength(1);
      await queuePage.screenshot({ path: shot('queue-chat-tab') });

      const [row] = await rows();
      await queuePage.goto(`${SITE}/app/session/${row!.session_id}`);
      await queuePage.getByText('Shows state and title.').first().waitFor({ timeout: 60_000 });
      await queuePage.screenshot({ path: shot('queue-chat-tab-opened') });

      // The tab closes: the row goes.
      await chatPage.close();
      await until(async () => (await rows()).length === 0, 'the row to go with its tab', 30_000);

      // Switched off again: the access is given back.
      await cs.bringToFront();
      await box.uncheck();
      await until(async () => !(await inWorker(C, () => chrome.permissions.contains({ origins: ['http://127.0.0.1/*'] }))), 'the access to be given back', 20_000);
      expect(await inWorker(C, () => chrome.permissions.contains({ permissions: ['scripting'] }))).toBe(false);
      expect(await hasAccess(C, SITE), 'the light keeps its own').toBe(true);
    } finally {
      await C.close();
      await new Promise((r) => chat.close(() => r(null)));
    }
  }, LONG_STEP);
});
