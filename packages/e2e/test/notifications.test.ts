/**
 * Notifications, both ends real: the real hook and companion on the PC side, a real Chrome on the
 * web app, the real API (dev server, throwaway database and throwaway VAPID keys), and a stand-in
 * push service on this machine in place of Google's, Apple's, Mozilla's or Microsoft's. The dev
 * server is told, on its command line, that it may send to the stand-in.
 *
 * The stand-in checks every push independently of the server's code: the VAPID token verifies
 * against the server's public key, and the body decrypts with the private key of the address it
 * was sent to (packages/e2e/src/pushservice.ts).
 *
 * ONE STAND-IN IN THE BROWSER. Chrome started by a test refuses to make a push address
 * (pushManager.subscribe fails with "AbortError: Registration failed - permission denied", headless
 * and headed alike; test 1 tries it and prints the answer). So the test replaces only
 * PushManager.subscribe and getSubscription in the page: they hand out an address on the stand-in
 * push service, with a key pair and auth secret the test made the way a browser makes them.
 * Everything else is the real thing: the button, Chrome's permission check, the service worker,
 * the signature with the device's own key, the API, the database, and the sending.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e` (needs Chrome and free ports 3210/3211).
 */
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { devices, webkit, type CDPSession, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportPublicJwk, generateSigningKeyPair, notifyRegistrationText, signCanonical } from '../../core/dist/index.js';
import { sleep, until } from '../src/claude.js';
import { decryptPush, startPushService, verifyVapid, type ReceivedPush, type StandinPushService, type StandinSubscription } from '../src/pushservice.js';
import { askingSession, hookCall, type HookCall } from '../src/standin.js';
import { openSession, pick, startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const SHOTS = process.env.DASHLAMP_NOTIFY_SHOTS_DIR ?? path.join(os.tmpdir(), 'dashlamp-notify-shots');
const PHONE = { width: 412, height: 780 };
/**
 * Chrome's own notification centre instead of the operating system's: a Chrome started by a test
 * shows nothing and lists nothing through the system's (getNotifications() stays empty, headless
 * or not), so the worker's notifications could not be checked.
 */
const CHROME_ARGS = ['--disable-features=NativeNotifications,SystemNotifications'];

/** Facts worth reading after a run (timings, which path was taken), also kept in SHOTS/results.txt. */
function note(line: string): void {
  console.log(`[notify] ${line}`);
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.appendFileSync(path.join(SHOTS, 'results.txt'), `${new Date().toISOString()} ${line}\n`);
}

// -------------------------------------------------------------------------------------------
// The browser's push address, stood in (see the note at the top). Runs inside the page.
// -------------------------------------------------------------------------------------------

function standInPushManager(): void {
  const NOW = 'e2e-push-current';
  const NEXT = 'e2e-push-next';
  const dec = (s: string): ArrayBuffer => {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  };
  const enc = (src: BufferSource | string | null | undefined): string => {
    if (!src || typeof src === 'string') return src ?? '';
    const bytes = ArrayBuffer.isView(src) ? new Uint8Array(src.buffer, src.byteOffset, src.byteLength) : new Uint8Array(src);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  type Saved = { endpoint: string; p256dh: string; auth: string; serverKey: string };
  const read = (k: string): Saved | null => {
    try {
      return JSON.parse(localStorage.getItem(k) ?? 'null') as Saved | null;
    } catch {
      return null;
    }
  };
  const wrap = (saved: Saved) => ({
    endpoint: saved.endpoint,
    expirationTime: null,
    options: { userVisibleOnly: true, applicationServerKey: dec(saved.serverKey) },
    getKey: (name: string) => (name === 'p256dh' ? dec(saved.p256dh) : name === 'auth' ? dec(saved.auth) : null),
    toJSON: () => ({ endpoint: saved.endpoint, expirationTime: null, keys: { p256dh: saved.p256dh, auth: saved.auth } }),
    unsubscribe: async () => {
      localStorage.removeItem(NOW);
      return true;
    },
  });
  const proto = PushManager.prototype as unknown as Record<string, unknown>;
  proto['getSubscription'] = async () => {
    const saved = read(NOW);
    return saved ? wrap(saved) : null;
  };
  proto['subscribe'] = async (options: PushSubscriptionOptionsInit) => {
    // As in a browser: no address without permission, the same address for the same server key.
    if (Notification.permission !== 'granted') throw new DOMException('Registration failed - permission denied', 'NotAllowedError');
    const serverKey = enc(options.applicationServerKey);
    const saved = read(NOW);
    if (saved && saved.serverKey === serverKey) return wrap(saved);
    const next = read(NEXT);
    if (!next) throw new DOMException('Registration failed - the test prepared no address', 'AbortError');
    localStorage.removeItem(NEXT);
    const made = { ...next, serverKey };
    localStorage.setItem(NOW, JSON.stringify(made));
    return wrap(made);
  };
}

// -------------------------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------------------------

let s: Stack;
let service: StandinPushService;
let serverKey = '';
const hooks: HookCall[] = [];

interface ApiAnswer {
  status: number;
  body: any;
}

/** A call to the API from the signed-in browser (its cookie), with a plain JSON body. */
function api(page: Page, method: string, p: string, body?: unknown): Promise<ApiAnswer> {
  return page.evaluate(
    async ([m, url, b]) => {
      const r = await fetch(url as string, {
        method: m as string,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: b === undefined ? {} : { 'content-type': 'application/json' },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    [method, `/api/v1${p}`, body] as const,
  );
}

/** The browser gets this address the next time the app asks for one. */
async function prepareAddress(page: Page, sub: StandinSubscription): Promise<void> {
  await page.evaluate((v) => localStorage.setItem('e2e-push-next', v), JSON.stringify({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth }));
}

/** The browser loses its address (as when a push service drops it). */
async function loseAddress(page: Page): Promise<void> {
  await page.evaluate(() => {
    localStorage.removeItem('e2e-push-current');
    localStorage.removeItem('e2e-push-next');
  });
}

const browserAddress = (page: Page): Promise<string | null> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem('e2e-push-current') ?? 'null') as { endpoint?: string } | null)?.endpoint ?? null);

const open = (r: ReceivedPush, sub: StandinSubscription): any => JSON.parse(decryptPush(r.body, sub).toString('utf8'));

/** A pretend session, started and given a prompt (which counts as the person being at the desk). */
async function startSession(name: string): Promise<{ id: string; common: Record<string, string> }> {
  const id = randomUUID();
  const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: `C:\\work\\${name}` };
  await hookCall(s.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
  await hookCall(s.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: `${name}: notify test` }).done;
  return { id, common };
}

function askQuestion(name: string, common: Record<string, string>): HookCall {
  const call = hookCall(s.home, 'PermissionRequest', {
    ...common,
    permission_mode: 'auto',
    hook_event_name: 'PermissionRequest',
    tool_name: 'AskUserQuestion',
    tool_use_id: `toolu_${randomUUID().slice(0, 8)}`,
    tool_input: { questions: [{ question: `${name}: which option? SECRET-QUESTION-TEXT`, header: 'Notify', options: [{ label: 'Left' }, { label: 'Right' }], multiSelect: false }] },
  });
  hooks.push(call);
  return call;
}

/** A session that asks while the PC says the person is away. */
async function askWhileAway(name: string): Promise<HookCall> {
  const { common } = await startSession(name);
  expect(s.cli('away', 'on')).toMatch(/away/i);
  return askQuestion(name, common);
}

/** The session as the queue shows it (its id there, and its title). */
async function queued(name: string): Promise<{ session_id: string; title: string }> {
  return until(
    async () => {
      const q = await api(s.page, 'GET', '/me/queue');
      return (q.body?.sessions as Array<{ session_id: string; title: string }> | undefined)?.find((x) => x.title.startsWith(name));
    },
    `${name} to reach the queue`,
    60_000,
  );
}

async function shot(name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  await s.page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const wider = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wider, `${name}: the page is wider than a ${PHONE.width} px screen`).toBeLessThanOrEqual(0);
}

async function gotoSettings(page: Page): Promise<void> {
  await page.goto(`${WEB}/app/settings`);
  await page.getByRole('heading', { name: 'Settings' }).first().waitFor({ timeout: 60_000 });
}

/** Notifications the service worker is showing, as Chrome reports them. */
function shown(page: Page, tag?: string): Promise<Array<{ title: string; body: string; tag: string; url: string }>> {
  return page.evaluate(async (t) => {
    const reg = await navigator.serviceWorker.ready;
    const list = await reg.getNotifications(t ? { tag: t } : {});
    return list.map((n) => ({ title: n.title, body: n.body, tag: n.tag, url: (n.data as { url?: string } | null)?.url ?? '' }));
  }, tag);
}

// What earlier tests saw, for later ones.
let mine: StandinSubscription;
const seen: { wait2?: any; wait3?: any; clear2?: any; session2?: string; session3?: string } = {};

describe.skipIf(!ON)('notifications, both ends real', () => {
  beforeAll(async () => {
    service = await startPushService();
    s = await startStack({ apiArgs: ['--push-allow-origin', service.origin], browserArgs: CHROME_ARGS });
    await s.context.grantPermissions(['notifications'], { origin: WEB });
    await s.page.setViewportSize(PHONE);
    const info = await api(s.page, 'GET', '/me/notifications');
    expect(info.body.available).toBe(true);
    serverKey = info.body.public_key;
  });

  afterAll(async () => {
    for (const h of hooks) h.kill();
    await s?.stop();
    await service?.close();
  });

  it('0. the worker file is never kept by the browser, uses no cache, and answers only the share request', async () => {
    const res = await fetch(`${WEB}/sw.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/no-store/);
    const src = await res.text();
    expect(src).toMatch(/addEventListener\('push'/);
    // It answers exactly one request: the POST that "Share into DashLamp" sends to /app/share.
    // Every other request must fall through to the network untouched, or pages could go stale.
    expect(src.match(/respondWith/g)?.length).toBe(1);
    expect(src).toMatch(/request\.method !== 'POST'\) return;/);
    expect(src).toMatch(/url\.pathname !== '\/app\/share'\) return;/);
    expect(src).not.toMatch(/\bcaches\b/);
  });

  it('1. turning notifications on with the real button (and the Queue offers it once)', async () => {
    // First, the real thing: can this Chrome make a push address at all?
    await gotoSettings(s.page);
    const real = await s.page.evaluate(async (key) => {
      const bin = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (key.length % 4)) % 4));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then(() => navigator.serviceWorker.ready);
      try {
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
        const host = new URL(sub.endpoint).host;
        await sub.unsubscribe(); // never registered with the server: pushes here go to the stand-in
        return `worked (${host}); unsubscribed again`;
      } catch (e) {
        return `refused: ${(e as Error).name}: ${(e as Error).message}`;
      }
    }, serverKey);
    note(`real pushManager.subscribe in this Chrome: ${real}`);
    note('path taken: PushManager.subscribe/getSubscription stood in (stand-in address, test-made keys); everything else real');

    await s.context.addInitScript(standInPushManager);
    // The Queue offers it once, as a small line that can be dismissed.
    await s.page.goto(`${WEB}/app`);
    const offer = s.page.getByRole('complementary', { name: 'Notifications' });
    await offer.waitFor({ timeout: 30_000 });
    expect(await offer.innerText()).toMatch(/Get a notification when a session needs you\?/);
    await shot('1-queue-offer');
    await offer.getByRole('button', { name: 'Not now' }).click();
    await s.page.reload();
    await s.page.getByRole('heading', { name: 'Queue' }).first().waitFor();
    await sleep(2000);
    expect(await s.page.getByRole('complementary', { name: 'Notifications' }).count()).toBe(0);

    // The Settings page: off, then on with one tap.
    await gotoSettings(s.page);
    const button = s.page.getByRole('button', { name: 'Turn on notifications' });
    await button.waitFor({ timeout: 30_000 });
    await shot('1-devices-off');
    mine = service.newSubscription();
    await prepareAddress(s.page, mine);
    await button.click();
    await s.page.getByRole('button', { name: 'Turn off' }).waitFor({ timeout: 30_000 });
    expect(await text(s.page)).toMatch(/This phone is subscribed\. It gets a notification when a session needs you while you are away from your PC/);
    expect(await text(s.page)).not.toMatch(/subscription/i);
    await shot('1-devices-on');

    // The server holds exactly this browser's address, for this device.
    const info = await api(s.page, 'GET', '/me/notifications');
    expect(info.body.subscriptions).toHaveLength(1);
    const { createHash } = await import('node:crypto');
    expect(info.body.subscriptions[0].endpoint_hash).toBe(createHash('sha256').update(mine.endpoint).digest('hex'));
    expect(await browserAddress(s.page)).toBe(mine.endpoint);
    // After a reload it still says on.
    await gotoSettings(s.page);
    await s.page.getByRole('button', { name: 'Turn off' }).waitFor({ timeout: 30_000 });

    // Turning on sent one test notification the person can see; it is checked here and then set aside
    // so the tests below count only what they cause.
    await until(() => service.for(mine).length >= 1, 'the test notification', 30_000);
    const testMsg = open(service.for(mine)[0]!, mine);
    expect(testMsg).toMatchObject({ type: 'test', url: '/app' });
    expect(testMsg).toMatchObject({ title: 'Test: a session needs you', level: 1 });
    expect(String(testMsg.body)).toMatch(/This is what you will see/);
    expect(await s.page.getByRole('button', { name: 'Send a test notification' }).count()).toBe(1);
    service.received.splice(0, service.received.length);
  });

  it('2. PC away, a session asks: exactly one push, signed for this push service, decrypting to a short message', async () => {
    const before = service.received.length;
    const asked = Date.now();
    await askWhileAway('NOTIFY2');
    await until(() => service.for(mine).length === 1, 'the push for NOTIFY2', 30_000);
    note(`away: the push arrived ${Date.now() - asked} ms after the question`);
    // Later syncs say the same wait again: still one push.
    await sleep(2000);
    s.cli('sync');
    await sleep(2000);
    s.cli('sync');
    await sleep(2000);
    expect(service.received.length - before).toBe(1);

    const r = service.for(mine)[0]!;
    expect(r.headers['content-encoding']).toBe('aes128gcm');
    expect(r.headers['content-type']).toBe('application/octet-stream');
    expect(r.headers['urgency']).toBe('high');
    expect(r.headers['ttl']).toBe(String(4 * 3600));
    expect(r.headers['topic']).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const vapid = verifyVapid(r.headers['authorization'], service.origin, Math.floor(Date.now() / 1000));
    expect(vapid.publicKey).toBe(serverKey);
    expect(vapid.claims.sub).toBe('https://localhost');

    const q = await queued('NOTIFY2');
    const msg = open(r, mine);
    expect(msg).toMatchObject({
      v: 1,
      type: 'wait',
      session_id: q.session_id,
      url: `/app/session/${q.session_id}`,
      tag: `session-${q.session_id}`,
      level: 1,
      badge: 1,
    });
    // The title carries the news, never the product name; no large picture is sent.
    expect(msg.title).toMatch(/ needs you$/);
    expect(msg.title.length).toBeLessThanOrEqual(30);
    expect(msg.title).not.toContain('DashLamp');
    expect(typeof msg.body).toBe('string');
    expect(msg.body.length).toBeGreaterThan(0);
    expect(msg).not.toHaveProperty('icon');
    expect(msg).not.toHaveProperty('image');
    // The question's structured detail is not part of a notification.
    expect(decryptPush(r.body, mine).toString('utf8')).not.toContain('multiSelect');
    seen.wait2 = msg;
    seen.session2 = q.session_id;
  });

  it('3. at the desk: no push; "away on": the push comes at once, and only once', async () => {
    expect(s.cli('away', 'off')).toBeTruthy();
    const count = () => service.for(mine).length;
    const before = count();
    const { ask } = await askingSession(s.home, 'NOTIFY3', 'NOTIFY3: which option? SECRET-QUESTION-TEXT', ['Left', 'Right']);
    hooks.push(ask);
    const q = await queued('NOTIFY3');
    await sleep(3000);
    s.cli('sync');
    await sleep(3000);
    expect(count(), 'a push while the PC says the person is at the desk').toBe(before);

    const t0 = Date.now();
    s.cli('away', 'on');
    await until(() => count() === before + 1, 'the push after away on', 30_000);
    const ms = Date.now() - t0;
    note(`at the desk then "away on": the push arrived ${ms} ms after "away on" (the heartbeat is 120 s)`);
    expect(ms).toBeLessThan(15_000);
    const msg = open(service.for(mine)[before]!, mine);
    expect(msg.session_id).toBe(q.session_id);
    expect(msg.title).toMatch(/ needs you$/);
    seen.wait3 = msg;
    seen.session3 = q.session_id;

    // More syncs, away and back: never a second push for either wait.
    s.cli('sync');
    await sleep(2000);
    s.cli('away', 'off');
    await sleep(2000);
    s.cli('away', 'on');
    await sleep(4000);
    const perSession = new Map<string, number>();
    for (const r of service.for(mine)) {
      const m = open(r, mine);
      if (m.type === 'wait') perSession.set(m.session_id, (perSession.get(m.session_id) ?? 0) + 1);
    }
    expect([...perSession.values()]).toEqual([1, 1]);
  });

  it('4. answering from the browser: a clear push withdraws the notification; an Apple address gets a quiet replacement, never a silent clear', async () => {
    // A second phone, on an Apple address, registered through the API with its own key.
    await s.page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/devices`)}`); // adding a device needs a fresh sign-in
    await s.page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 60_000 });
    const keys = await generateSigningKeyPair();
    const added = await api(s.page, 'POST', '/me/devices', { name: 'E2E iPhone stand-in', public_key_jwk: await exportPublicJwk(keys.publicKey) });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const appleDevice: string = added.body.device.device_id;
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const reg = {
      device_id: appleDevice,
      endpoint: `https://web.push.apple.com/e2e-${randomUUID()}`,
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
      issued_at: Math.floor(Date.now() / 1000),
    };
    const on = await api(s.page, 'POST', '/me/notifications', { ...reg, signature: await signCanonical(notifyRegistrationText(reg), keys.privateKey) });
    expect(on.status, JSON.stringify(on.body)).toBe(201);

    try {
      const before = service.for(mine).length;
      const logMark = s.logs.length;
      await openSession(s.page, 'NOTIFY2');
      await pick(s.page, /^Left/);
      await s.page.getByRole('button', { name: /Sign and send answer/ }).first().click();
      await until(() => service.for(mine).length > before, 'the clear push', 60_000);
      await sleep(3000);
      const after = service.for(mine).slice(before).map((r) => open(r, mine));
      expect(after).toEqual([{ v: 1, type: 'clear', session_id: seen.session2, tag: `session-${seen.session2}`, badge: expect.any(Number) }]);
      seen.clear2 = after[0];
      // Same Topic as the wait push for that session, so a queued one is replaced.
      expect(service.for(mine)[before]!.headers['topic']).toBe(service.for(mine)[0]!.headers['topic']);
      // The server's own account of that send: one sent, nothing failed (an attempt at the Apple
      // address would show as a second send or a failure).
      const pushLines = s.logs.slice(logMark).filter((l) => /\[info\] push\b/.test(l));
      note(`server log after the answer: ${pushLines.join(' | ').replace(/\s+/g, ' ')}`);
      expect(pushLines.length).toBeGreaterThan(0);
      expect(pushLines.join('\n')).toMatch(/sent: 1/);
      // The Apple stand-in's host refuses every push (it is not the real service); what matters is that
      // the only push that succeeded is the one clear to the first phone, and that the Apple address
      // was sent a replacement that shows something, never a silent clear (see test words.test.ts).
      expect(pushLines.join('\n')).not.toMatch(/sent: [2-9]/);
      expect(pushLines.filter((l) => /apple/.test(l)).join('\n')).not.toMatch(/failed: [3-9]/);
    } finally {
      // Revoking that phone removes its address (checked properly in test 7).
      expect((await api(s.page, 'DELETE', `/me/devices/${appleDevice}`)).status).toBe(200);
    }
  });

  it('8b. a changed worker takes over without closing the tab', async () => {
    await gotoSettings(s.page);
    // The app asks the browser to check for a new worker by itself, once the page has come alive
    // (components/app/AppKeeper.tsx). That check can be the one that finds the changed file, so the
    // test listens before the file changes; and it lets any check already under way finish first,
    // or its own request could be folded into one that read the old file.
    await s.page.waitForLoadState('networkidle');
    const first = await s.page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      await reg.update();
      (window as unknown as { __kept: string }).__kept = 'same page';
      return { controlled: !!navigator.serviceWorker.controller };
    });
    expect(first.controlled).toBe(true);
    const file = path.resolve(import.meta.dirname, '../../../apps/web/public/sw.js');
    const original = fs.readFileSync(file, 'utf8');
    /** Puts `body` on disk and reports whether the browser handed this same page to the new worker. */
    const change = async (body: string): Promise<boolean> => {
      await s.page.evaluate(() => {
        (window as unknown as { __taken: Promise<boolean> }).__taken = new Promise<boolean>((resolve) => {
          navigator.serviceWorker.addEventListener(
            'controllerchange',
            () => {
              const worker = navigator.serviceWorker.controller!;
              const done = () => worker.state === 'activated' && resolve(true);
              worker.addEventListener('statechange', done);
              done();
            },
            { once: true },
          );
          setTimeout(() => resolve(false), 30_000);
        });
      });
      fs.writeFileSync(file, body);
      return s.page.evaluate(async () => {
        await (await navigator.serviceWorker.ready).update();
        return (window as unknown as { __taken: Promise<boolean> }).__taken;
      });
    };
    let restored = false;
    try {
      expect(await change(`${original}\n// changed ${Date.now()}\n`), 'the changed worker became the controller').toBe(true);
      // Same document: nothing was reloaded or closed.
      expect(await s.page.evaluate(() => (window as unknown as { __kept: string }).__kept)).toBe('same page');
      // Back to the real file, and wait until it is the one running. Otherwise the next page load
      // swaps workers in the middle of the next test, and pushes handed to the old one are lost.
      restored = await change(original);
      expect(restored, 'the real worker took over again').toBe(true);
    } finally {
      if (!restored) fs.writeFileSync(file, original);
    }
  });

  it('8. the service worker in real Chrome: shows the notification, one per session, closes it on a clear, and a tap opens the session', async () => {
    const cdp: CDPSession = await s.context.newCDPSession(s.page);
    const regs = new Map<string, string>();
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e: { registrations: Array<{ registrationId: string; scopeURL: string; isDeleted: boolean }> }) => {
      for (const r of e.registrations) if (!r.isDeleted) regs.set(r.scopeURL, r.registrationId);
    });
    await cdp.send('ServiceWorker.enable');
    const registrationId = await until(() => regs.get(`${WEB}/`), 'the worker registration', 15_000);
    const deliver = (payload: unknown) => cdp.send('ServiceWorker.deliverPushMessage', { origin: WEB, registrationId, data: JSON.stringify(payload) });

    await gotoSettings(s.page);
    // Opening the app tidies notifications on its first read of the list; let that happen before
    // old messages are replayed, one of them for a session answered since.
    await sleep(3000);
    // The exact messages the server sent in tests 2, 3 and 4, as the stand-in decrypted them.
    await deliver(seen.wait3);
    await deliver(seen.wait3);
    await deliver(seen.wait2);
    const tag3 = `session-${seen.session3}`;
    const tag2 = `session-${seen.session2}`;
    await until(async () => (await shown(s.page)).length === 2, 'two notifications', 15_000);
    const three = await shown(s.page, tag3);
    expect(three).toEqual([{ title: seen.wait3.title, body: seen.wait3.body, tag: tag3, url: `/app/session/${seen.session3}` }]);
    expect(await shown(s.page, tag2)).toHaveLength(1);

    await deliver(seen.clear2);
    await until(async () => (await shown(s.page, tag2)).length === 0, 'the clear to close the notification', 15_000);
    expect(await shown(s.page, tag3)).toHaveLength(1);

    // Something that is not JSON still shows a notification (Safari revokes for pushes that show nothing).
    await cdp.send('ServiceWorker.deliverPushMessage', { origin: WEB, registrationId, data: 'not json' });
    await until(async () => (await shown(s.page)).some((n) => n.title === 'DashLamp' && n.body === 'A session needs you.'), 'the fallback notification', 15_000);

    // A tap on the notification for NOTIFY3. Chrome has no way to tap one from a test, so the
    // click event is dispatched inside the worker; that also means the browser does not let the
    // worker focus a window (it needs a real tap), so this checks the page is moved to the session.
    const worker = await until(() => s.context.serviceWorkers().find((w) => w.url().endsWith('/sw.js')), 'the worker', 15_000);
    const dispatched = await worker.evaluate(async (tag) => {
      const sw = self as unknown as { registration: ServiceWorkerRegistration; dispatchEvent(e: Event): boolean };
      const [n] = await sw.registration.getNotifications({ tag });
      if (!n) return 'no notification';
      const Ev = (self as unknown as { NotificationEvent: new (type: string, init: { notification: Notification }) => Event }).NotificationEvent;
      sw.dispatchEvent(new Ev('notificationclick', { notification: n }));
      return 'dispatched';
    }, tag3);
    expect(dispatched).toBe('dispatched');
    await s.page.waitForURL(`**/app/session/${seen.session3}`, { timeout: 30_000 });
    await until(async () => (await shown(s.page, tag3)).length === 0, 'the tapped notification to close', 15_000);
    await cdp.detach();
  });

  it('8c. Settings lists what the real worker received, and opening the app takes down a stale notification', async () => {
    const cdp: CDPSession = await s.context.newCDPSession(s.page);
    const regs = new Map<string, string>();
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e: { registrations: Array<{ registrationId: string; scopeURL: string; isDeleted: boolean }> }) => {
      for (const r of e.registrations) if (!r.isDeleted) regs.set(r.scopeURL, r.registrationId);
    });
    await cdp.send('ServiceWorker.enable');
    const registrationId = await until(() => regs.get(`${WEB}/`), 'the worker registration', 15_000);
    await gotoSettings(s.page);
    const card = s.page.locator('section[aria-labelledby="push-record-h"]');
    await card.getByText('Take-down · closed 1').first().waitFor({ timeout: 15_000 });

    // A notification for a session the list does not have: what a take-down that never arrived leaves.
    const gone = randomUUID();
    const tag = `session-${gone}`;
    await cdp.send('ServiceWorker.deliverPushMessage', { origin: WEB, registrationId, data: JSON.stringify({ ...seen.wait3, session_id: gone, tag, url: `/app/session/${gone}` }) });
    await until(async () => (await shown(s.page, tag)).length === 1, 'the stale notification', 15_000);
    const untagged = (await shown(s.page)).filter((n) => n.tag === '').length;
    await s.page.goto(`${WEB}/app`);
    await until(async () => (await shown(s.page, tag)).length === 0, 'opening the app to close it', 30_000);
    expect((await shown(s.page)).filter((n) => n.tag === '')).toHaveLength(untagged);
    await gotoSettings(s.page);
    await card.getByText(/Tidied on open · closed \d/).first().waitFor({ timeout: 15_000 });
    fs.mkdirSync(SHOTS, { recursive: true });
    await card.screenshot({ path: path.join(SHOTS, 'notification-record-card.png') });
    note(`card: ${(await card.innerText()).replace(/\s+/g, ' ')}`);
    await cdp.detach();
  });

  it('5. the push service says 410: the address is deleted, and later waits do not try it', async () => {
    service.answer(mine.path, 410);
    await loseAddress(s.page); // the browser lost it too, as it would have
    const before = service.for(mine).length;
    await askWhileAway('NOTIFY5');
    await until(() => service.for(mine).length === before + 1, 'the push that gets 410', 30_000);
    expect(service.for(mine)[before]!.status).toBe(410);
    await until(async () => (await api(s.page, 'GET', '/me/notifications')).body.subscriptions.length === 0, 'the address to be deleted', 15_000);

    await askWhileAway('NOTIFY5B');
    await queued('NOTIFY5B');
    s.cli('sync');
    await sleep(5000);
    expect(service.for(mine).length).toBe(before + 1);
    // The Settings page now says off.
    await gotoSettings(s.page);
    await s.page.getByRole('button', { name: 'Turn on notifications' }).waitFor({ timeout: 30_000 });
  });

  it('6. an address on a host that is not a known push service is refused', async () => {
    const evil = { ...service.newSubscription(), endpoint: 'https://push.evil.example/e2e/abc' };
    await gotoSettings(s.page);
    await prepareAddress(s.page, evil);
    await s.page.getByRole('button', { name: 'Turn on notifications' }).click();
    const banner = s.page.getByRole('alert').filter({ hasText: 'Notifications not changed' });
    await banner.waitFor({ timeout: 30_000 });
    expect(await banner.innerText()).toMatch(/notification service this app does not send to/);
    await shot('6-devices-refused');
    expect((await api(s.page, 'GET', '/me/notifications')).body.subscriptions).toEqual([]);
    await loseAddress(s.page);
  });

  it('7. signing out turns this device\'s notifications off; revoking the device removes its address', async () => {
    // On again, with a new address.
    const second = service.newSubscription();
    await gotoSettings(s.page);
    await prepareAddress(s.page, second);
    await s.page.getByRole('button', { name: 'Turn on notifications' }).click();
    await s.page.getByRole('button', { name: 'Turn off' }).waitFor({ timeout: 30_000 });
    expect((await api(s.page, 'GET', '/me/notifications')).body.subscriptions).toHaveLength(1);

    // Sign out (on a phone-sized screen it is on the Settings page), then sign in again.
    await s.page.getByRole('button', { name: 'Sign out' }).click();
    await s.page.waitForURL((u) => !u.pathname.startsWith('/app/settings'), { timeout: 30_000 });
    await s.page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/settings`)}`);
    await s.page.getByRole('heading', { name: 'Settings' }).first().waitFor({ timeout: 60_000 });
    expect((await api(s.page, 'GET', '/me/notifications')).body.subscriptions).toEqual([]);
    expect(await browserAddress(s.page)).toBeNull();

    // On once more, then revoke this device.
    const third = service.newSubscription();
    await prepareAddress(s.page, third);
    await s.page.getByRole('button', { name: 'Turn on notifications' }).click();
    await s.page.getByRole('button', { name: 'Turn off' }).waitFor({ timeout: 30_000 });
    expect((await api(s.page, 'GET', '/me/notifications')).body.subscriptions).toHaveLength(1);
    // Revoking is on the Devices page.
    await s.page.goto(`${WEB}/app/devices`);
    await s.page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 60_000 });
    await s.page.getByRole('button', { name: 'Revoke this device' }).click();
    await s.page.getByRole('button', { name: 'Revoke access' }).click();
    await until(async () => (await api(s.page, 'GET', '/me/notifications')).body.subscriptions.length === 0, 'the address to go with the device', 30_000);
    // The browser drops its own subscription a moment after the server does, so wait for it rather
    // than reading it in the same instant (that race failed about one full run in four).
    await until(async () => (await browserAddress(s.page)) === null, 'the browser to drop its own subscription', 30_000);
    // And no further waits reach it.
    const before = service.for(third).length;
    await askWhileAway('NOTIFY7');
    await queued('NOTIFY7');
    await sleep(4000);
    expect(service.for(third).length).toBe(before);
  });

  it("10. iPhone (Safari's engine): a Safari tab is told to add the app to the Home Screen first; Chrome on iPhone is told to use Safari", async () => {
    // Playwright's WebKit with the iPhone 15 profile. It runs as a Safari tab, not from the Home
    // Screen, which is exactly the case where an iPhone cannot get notifications.
    const wk = await webkit.launch({ headless: true });
    try {
      const phone = devices['iPhone 15']!;
      const chromeOnIphone = phone.userAgent.replace(/Version\/[\d.]+/, 'CriOS/131.0.6778.73');
      expect(chromeOnIphone).toContain('CriOS/');
      const cases = [
        { name: '10-iphone-safari-devices', ua: phone.userAgent, says: 'Tap Share, then Add to Home Screen.' },
        { name: '10-iphone-chrome-devices', ua: chromeOnIphone, says: 'On iPhone and iPad, notifications need Safari.' },
      ];
      for (const c of cases) {
        const ctx = await wk.newContext({ ...phone, userAgent: c.ua });
        try {
          const page = await ctx.newPage();
          await page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/settings`)}`);
          await page.getByRole('heading', { name: 'Settings' }).first().waitFor({ timeout: 60_000 });
          await page.getByText(c.says, { exact: false }).waitFor({ timeout: 30_000 });
          expect(await page.getByRole('button', { name: /Turn on notifications/ }).count()).toBe(0);
          fs.mkdirSync(SHOTS, { recursive: true });
          await page.screenshot({ path: path.join(SHOTS, `${c.name}.png`) });
          const wider = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(wider, `${c.name}: sideways scrolling`).toBeLessThanOrEqual(0);
          if (c.ua === phone.userAgent) {
            // The Queue's one-line offer points a Safari tab at the same instructions.
            await page.goto(`${WEB}/app`);
            const offer = page.getByRole('complementary', { name: 'Notifications' });
            await offer.waitFor({ timeout: 30_000 });
            await offer.getByRole('link', { name: /Add the app to your Home Screen first/ }).waitFor({ timeout: 10_000 });
            expect(await offer.getByRole('button', { name: /^Turn on/ }).count()).toBe(0);
            await page.screenshot({ path: path.join(SHOTS, '10-iphone-safari-queue.png') });
          }
        } finally {
          await ctx.close().catch(() => {});
        }
      }
    } finally {
      await wk.close().catch(() => {});
    }
  });
});

describe.skipIf(!ON)('notifications on a server without VAPID keys', () => {
  let t: Stack;
  beforeAll(async () => {
    t = await startStack({ apiArgs: ['--no-push'], browserArgs: CHROME_ARGS });
    await t.context.grantPermissions(['notifications'], { origin: WEB });
    await t.page.setViewportSize(PHONE);
  });
  afterAll(async () => {
    await t?.stop();
  });

  it('9. no button anywhere, a short reason on Settings, and the PC still syncs', async () => {
    expect((await api(t.page, 'GET', '/me/notifications')).body).toMatchObject({ available: false, public_key: null, subscriptions: [] });
    await gotoSettings(t.page);
    await t.page.getByText('Pushes start once this server has its push keys.').waitFor({ timeout: 30_000 });
    expect(await t.page.getByRole('button', { name: /Turn on notifications/ }).count()).toBe(0);
    fs.mkdirSync(SHOTS, { recursive: true });
    await t.page.screenshot({ path: path.join(SHOTS, '9-devices-no-keys.png') });

    const { ask } = await askingSession(t.home, 'NOKEYS9', 'NOKEYS9: which option?', ['Left', 'Right']);
    try {
      await t.page.goto(`${WEB}/app`);
      await until(async () => (await text(t.page)).includes('NOKEYS9'), 'the session to reach the queue', 60_000);
      await sleep(2000);
      expect(await t.page.getByRole('complementary', { name: 'Notifications' }).count()).toBe(0);
      expect(await t.page.getByRole('button', { name: /Turn on/ }).count()).toBe(0);
    } finally {
      ask.kill();
    }
  });
});
