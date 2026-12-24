/**
 * A real Chrome or Edge with the DashLamp extension loaded, for the extension's workflow
 * tests (test/extension.test.ts).
 *
 * How the extension gets in: Google Chrome no longer honours --load-extension (removed from branded
 * builds in 2025), so both browsers get it the way DevTools does: the CDP command
 * Extensions.loadUnpacked over Playwright's pipe, with --enable-unsafe-extension-debugging. The
 * browser runs headless with a throwaway profile; nothing touches the owner's own browsers.
 *
 * The toolbar popup is the real one: Extensions.triggerAction opens it as Chrome would on a click,
 * and it is driven over its own DevTools connection (Playwright does not list popups as pages).
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type CDPSession, type Page, type Worker } from 'playwright-core';
import { sleep, until } from './claude.js';

/** The extension APIs, inside functions that run in the extension's own worker or pages. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any;

export interface ExtBrowser {
  context: BrowserContext;
  /** Browser-level DevTools session. */
  cdp: CDPSession;
  id: string;
  channel: 'chrome' | 'msedge';
  profile: string;
  /** The extension's service worker as it is now (a stopped worker comes back as a new one). */
  worker(): Promise<Worker>;
  close(): Promise<void>;
}

export async function launchWithExtension(channel: 'chrome' | 'msedge', extDir: string): Promise<ExtBrowser> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `dashlamp-ext-${channel}-`));
  const context = await chromium.launchPersistentContext(profile, {
    channel,
    headless: true,
    viewport: { width: 1280, height: 800 },
    ignoreDefaultArgs: ['--disable-extensions'],
    // Chrome's own notification centre, which has no screen when headless: never a Windows toast.
    args: ['--enable-unsafe-extension-debugging', '--remote-debugging-port=0', '--disable-features=NativeNotifications,SystemNotifications'],
  });
  const browser = context.browser();
  if (!browser) throw new Error('No browser object for the persistent context');
  const cdp = await browser.newBrowserCDPSession();
  const { id } = (await cdp.send('Extensions.loadUnpacked' as never, { path: extDir } as never)) as unknown as { id: string };
  const prefix = `chrome-extension://${id}/`;
  const worker = async (): Promise<Worker> => {
    const found = context.serviceWorkers().find((w) => w.url().startsWith(prefix));
    if (found) return found;
    return context.waitForEvent('serviceworker', { predicate: (w) => w.url().startsWith(prefix), timeout: 20_000 });
  };
  await worker();
  return {
    context,
    cdp,
    id,
    channel,
    profile,
    worker,
    async close() {
      await context.close().catch(() => {});
      try {
        fs.rmSync(profile, { recursive: true, force: true });
      } catch {
        /* Windows may still hold a handle; the OS temp cleaner gets it later. */
      }
    },
  };
}

/** Runs a function in the extension's service worker. */
export async function inWorker<T, A = undefined>(b: ExtBrowser, fn: (arg: A) => Promise<T> | T, arg?: A): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      return await (await b.worker()).evaluate(fn as (arg: unknown) => Promise<T> | T, arg as unknown);
    } catch (e) {
      lastError = e;
      await sleep(500);
    }
  }
  throw lastError;
}

export interface Light {
  text: string;
  title: string;
  color: number[];
}

/** What the toolbar button shows: badge text, tooltip, badge colour. */
export function light(b: ExtBrowser): Promise<Light> {
  return inWorker(b, async () => ({
    text: await chrome.action.getBadgeText({}),
    title: await chrome.action.getTitle({}),
    color: await chrome.action.getBadgeBackgroundColor({}),
  }));
}

export function notificationIds(b: ExtBrowser): Promise<string[]> {
  return inWorker(b, async () => Object.keys(await chrome.notifications.getAll()).sort());
}

export function stored(b: ExtBrowser): Promise<Record<string, unknown>> {
  return inWorker(b, () => chrome.storage.local.get(null));
}

/**
 * Records the notifications the worker shows from now on (title and message included, which the
 * notifications API cannot read back). Lives in the worker's memory, so a restarted worker starts
 * without it.
 */
export function recordNotifications(b: ExtBrowser): Promise<void> {
  return inWorker(b, () => {
    const g = globalThis as unknown as { __made: unknown[]; __wrapped?: boolean };
    g.__made = [];
    if (!g.__wrapped) {
      const original = chrome.notifications.create.bind(chrome.notifications);
      (chrome.notifications as unknown as { create: unknown }).create = (...args: unknown[]) => {
        g.__made.push(args);
        return (original as (...a: unknown[]) => unknown)(...args);
      };
      g.__wrapped = true;
    }
  });
}

/** What recordNotifications saw: [id, { title, message, ... }] per notification shown. */
export function recordedNotifications(b: ExtBrowser): Promise<Array<[string, { title: string; message: string }]> | null> {
  return inWorker(b, () => {
    const g = globalThis as unknown as { __made?: Array<[string, { title: string; message: string }]> };
    return g.__made ?? null;
  });
}

/** Stops the extension's service worker, as the browser does when it is idle. */
export async function stopWorker(b: ExtBrowser, page: Page): Promise<void> {
  const s = await b.context.newCDPSession(page);
  await s.send('ServiceWorker.enable');
  await s.send('ServiceWorker.stopAllWorkers');
  await s.detach().catch(() => {});
  await until(async () => {
    const { targetInfos } = await b.cdp.send('Target.getTargets');
    return !targetInfos.some((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${b.id}/`));
  }, 'the service worker to stop', 15_000);
}

/**
 * Lets the extension's own permissions.request for `pattern` succeed without the browser's
 * prompt, which a test cannot click. It uses the browser's own extensions page (chrome://extensions,
 * "Site access"), the same switch a person can flip by hand. The extension still has to ask: until
 * it calls permissions.request, it has no access.
 */
export async function approveSiteAccess(b: ExtBrowser, pattern: string): Promise<void> {
  const page = await b.context.newPage();
  try {
    await page.goto('chrome://extensions');
    const r = await page.evaluate(
      async ([id, host]) => {
        try {
          await (chrome as unknown as { developerPrivate: { addHostPermission(id: string, host: string): Promise<void> } }).developerPrivate.addHostPermission(id, host);
          return 'ok';
        } catch (e) {
          return String(e);
        }
      },
      [b.id, pattern] as const,
    );
    if (r !== 'ok') throw new Error(`Could not approve site access: ${r}`);
  } finally {
    await page.close();
  }
}

interface Target {
  id: string;
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

/** The real toolbar popup, opened as a click on the toolbar button opens it. */
export class Popup {
  private n = 0;
  private pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  private constructor(private ws: WebSocket) {
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (m.id !== undefined) {
        this.pending.get(m.id)?.(m);
        this.pending.delete(m.id);
      }
    });
    ws.addEventListener('close', () => {
      for (const resolve of this.pending.values()) resolve({ error: { message: 'popup closed' } });
      this.pending.clear();
    });
  }

  static async open(b: ExtBrowser): Promise<Popup> {
    const port = fs.readFileSync(path.join(b.profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const list = async (): Promise<Target[]> => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[];
    const isPopup = (t: Target) => t.type === 'page' && t.url === `chrome-extension://${b.id}/popup.html`;
    await until(async () => !(await list()).some(isPopup), 'an earlier popup to close', 10_000);
    const { targetInfos } = (await b.cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] } as never)) as { targetInfos: Array<{ targetId: string; url: string }> };
    const tab = targetInfos.find((t) => !t.url.startsWith('chrome')) ?? targetInfos[0];
    if (!tab) throw new Error('No tab to open the popup on');
    await b.cdp.send('Extensions.triggerAction' as never, { id: b.id, targetId: tab.targetId } as never);
    const target = await until(async () => (await list()).find(isPopup), 'the popup to open', 10_000);
    const ws = new WebSocket(target.webSocketDebuggerUrl!);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', () => reject(new Error('could not connect to the popup')));
    });
    const p = new Popup(ws);
    await p.send('Runtime.enable');
    return p;
  }

  send(method: string, params: object = {}): Promise<{ result?: unknown; error?: { message: string } }> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.resolve({ error: { message: 'popup closed' } });
    const id = ++this.n;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.error) throw new Error(r.error.message);
    const res = r.result as { result?: { value?: T }; exceptionDetails?: { text: string } };
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
    return res.result?.value as T;
  }

  /** Waits until the popup has finished its own check, then returns its text. */
  async settled(): Promise<string> {
    await until(
      async () => this.eval<boolean>(`!!document.getElementById('main')?.childElementCount && !/Checking/.test(document.getElementById('checked')?.textContent ?? '')`),
      'the popup to finish checking',
      20_000,
    );
    return this.text();
  }

  text(): Promise<string> {
    return this.eval<string>(`document.body.innerText.replace(/\\s+/g, ' ').trim()`);
  }

  size(): Promise<{ width: number; height: number }> {
    return this.eval(`({ width: innerWidth, height: innerHeight })`);
  }

  /** Clicks the first element matching `selector` whose text contains `withText`, if given. */
  async click(selector: string, withText?: string): Promise<void> {
    const ok = await this.eval<boolean>(
      `(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => ${JSON.stringify(withText ?? '')} === '' || e.textContent.includes(${JSON.stringify(withText ?? '')})); if (!el) return false; el.click(); return true; })()`,
    ).catch((e: Error) => (/closed/.test(e.message) ? true : Promise.reject(e)));
    if (!ok) throw new Error(`Nothing in the popup matches ${selector}${withText ? ` with "${withText}"` : ''}`);
  }

  /** Saves what the popup shows, at its real size, in the light or dark theme. */
  async screenshot(file: string, scheme: 'light' | 'dark' = 'light'): Promise<void> {
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await sleep(150);
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    if (r.error) throw new Error(r.error.message);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from((r.result as { data: string }).data, 'base64'));
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  }

  async close(): Promise<void> {
    await this.eval('window.close()').catch(() => {});
    this.ws.close();
  }
}

/**
 * A plain TCP relay to the web app, on its own port. Stopping it makes the site unreachable from
 * the browser (connections refused) while the real web app keeps running; starting it again on the
 * same port brings the site back. Cookies do not depend on the port, so the sign-in carries over.
 */
export class Relay {
  port = 0;
  private servers: net.Server[] = [];
  private sockets = new Set<net.Socket>();
  constructor(private targetPort: number) {}

  private serve(host: string): Promise<net.Server> {
    const server = net.createServer((client) => {
      const upstream = net.connect({ port: this.targetPort, host: 'localhost', autoSelectFamily: true });
      for (const s of [client, upstream]) {
        this.sockets.add(s);
        s.on('close', () => this.sockets.delete(s));
        s.on('error', () => {
          client.destroy();
          upstream.destroy();
        });
      }
      client.pipe(upstream);
      upstream.pipe(client);
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, host, () => {
        this.port = (server.address() as net.AddressInfo).port;
        resolve(server);
      });
    });
  }

  async start(): Promise<void> {
    this.servers.push(await this.serve('127.0.0.1'));
    // Browsers may try ::1 for "localhost" first; answer there too, on the same port.
    try {
      this.servers.push(await this.serve('::1'));
    } catch {
      /* no IPv6 loopback on this machine */
    }
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await Promise.all(this.servers.map((s) => new Promise((r) => s.close(() => r(null)))));
    this.servers = [];
  }
}
