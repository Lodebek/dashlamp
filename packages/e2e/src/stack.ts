/**
 * The whole product on this machine, private to the test: the API with a throwaway database, the
 * web app, a companion with its own settings folder, and a real Chrome signed in as a test user
 * with its own signing key, trusted on that companion. Nothing here touches a real account, a
 * real queue or the user's own companion.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import { installHooks } from '../../adapter-claude-code/install.mjs';
import { sleep, until } from './claude.js';
import { REAL_WINDOW } from './confirm-window.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
// DASHLAMP_E2E_CLI: a companion built elsewhere, for when dist/ is the copy this PC is running.
const CLI = process.env.DASHLAMP_E2E_CLI || path.join(ROOT, 'packages/companion/dist/cli.js');
const HOOK = path.join(ROOT, 'packages/adapter-claude-code/hook.mjs');
export const WEB = 'http://localhost:3210';
const API = 'http://localhost:3211';

export interface Stack {
  home: string;
  /** The folder this run's companion reads Amberlight status files from. Empty unless a scenario writes some. */
  amberlightDir: string;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  /**
   * The page's virtual WebAuthn world. Every page of the run has one, with no authenticator until a
   * scenario adds it, so a run can never raise a real Windows Hello window on this computer.
   */
  webauthn(page: Page): Promise<CDPSession>;
  /** A new scratch project with DashLamp's hooks installed, as `dashlamp install-hooks` writes them. */
  project(name: string): string;
  cli(...args: string[]): string;
  stopCompanion(): Promise<void>;
  /** `confirmWindow` lets the PC show its real "Is this device yours?" window; off unless a scenario asks. */
  startCompanion(opts?: { confirmWindow?: boolean }): Promise<void>;
  stop(): Promise<void>;
  /** The API's database folder when the run asked for one on disk, else null. */
  dataDir: string | null;
  /** Stops the API, so a scenario can open its database folder and look inside. */
  stopApi(): Promise<void>;
  /** What the API, the web app and the companion printed, as it arrived. */
  logs: readonly string[];
}

export interface StackOptions {
  /** Extra command-line arguments for the API dev server (e.g. --push-allow-origin, --no-push). */
  apiArgs?: string[];
  /** Extra command-line arguments for Chrome. */
  browserArgs?: string[];
  /** Keep the throwaway database on disk (in the run's temporary folder) instead of in memory. */
  databaseOnDisk?: boolean;
  /** A home folder for the companion alone, for a scenario with files a tool would keep under it. */
  userHome?: string;
}

async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

function killTree(child: ChildProcess | null): void {
  if (!child?.pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

export async function startStack(opts: StackOptions = {}): Promise<Stack> {
  const opts_ = opts; // startCompanion has options of its own, by the same name
  // Another run of this rig may be using the ports. Wait for it instead of failing, so two
  // workers can take turns. A small random delay keeps two waiters from starting together.
  const waitUntil = Date.now() + 20 * 60_000;
  while ((await answers(`${API}/api/health`)) || (await answers(`${WEB}/`))) {
    if (Date.now() > waitUntil) {
      throw new Error('Ports 3210/3211 stayed in use for 20 minutes. Stop the local dev servers first: the test starts its own, with a throwaway database.');
    }
    await new Promise((r) => setTimeout(r, 5000 + Math.floor(Math.random() * 5000)));
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-e2e-'));
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  const children: ChildProcess[] = [];
  const logs: string[] = [];
  const keep = (name: string, c: ChildProcess): ChildProcess => {
    c.stdout?.on('data', (d) => logs.push(`[${name}] ${String(d).slice(0, 400)}`));
    c.stderr?.on('data', (d) => logs.push(`[${name}!] ${String(d).slice(0, 400)}`));
    children.push(c);
    return c;
  };
  // The companion also lists what Amberlight sees. A run must never read this PC's real Amberlight
  // folder (the owner's own sessions), so it is pointed at an empty folder of its own.
  const amberlightDir = path.join(tmp, 'amberlight-status');
  fs.mkdirSync(amberlightDir);
  const env = { ...process.env, DASHLAMP_HOME: home, DASHLAMP_PIPE: '', DASHLAMP_AMBERLIGHT_DIRS: amberlightDir, DASHLAMP_SESSION_WINDOW: 'off', DASHLAMP_CONFIRM_WINDOW: 'off' };

  const dataDir = opts.databaseOnDisk ? path.join(tmp, 'database') : null;
  const api = keep(
    'api',
    spawn(process.execPath, [path.join(ROOT, 'packages/server/dist/dev-server.js'), ...(dataDir ? ['--data', dataDir] : ['--memory']), '--port', '3211', ...(opts.apiArgs ?? [])], { cwd: ROOT, env, windowsHide: true }),
  );
  keep(
    'web',
    spawn(process.execPath, [path.join(ROOT, 'node_modules/next/dist/bin/next'), 'dev', '--port', '3210'], { cwd: path.join(ROOT, 'apps/web'), env, windowsHide: true }),
  );
  try {
    await until(async () => (await answers(`${API}/api/health`)) && (await answers(`${WEB}/`)), 'the local API and web app to start', 120_000);
  } catch (e) {
    children.forEach(killTree);
    throw new Error(`${(e as Error).message}\n${logs.slice(-12).join('')}`);
  }

  const cli = (...args: string[]): string => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    return `${r.stdout ?? ''}${r.stderr ?? ''}`;
  };

  const browser = await chromium.launch({ channel: 'chrome', headless: true, ...(opts.browserArgs ? { args: opts.browserArgs } : {}) });
  const worlds = new Map<Page, CDPSession>();
  const webauthn = async (p: Page): Promise<CDPSession> => {
    let cdp = worlds.get(p);
    if (!cdp) {
      cdp = await p.context().newCDPSession(p);
      await cdp.send('WebAuthn.enable', { enableUI: false });
      worlds.set(p, cdp);
    }
    return cdp;
  };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const made = await newContext(options);
    const newPage = made.newPage.bind(made);
    made.newPage = async () => {
      const p = await newPage();
      await webauthn(p);
      return p;
    };
    return made;
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/devices`)}`);
  await page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 90_000 });

  // Pair the PC: the companion prints a code, the person types it into the web app.
  let pairOut = '';
  const pair = keep('pair', spawn(process.execPath, [CLI, 'pair', '--server', WEB, '--name', 'E2E PC', '--yes'], { env, windowsHide: true }));
  pair.stdout?.on('data', (d) => (pairOut += String(d)));
  const code = await until(() => pairOut.match(/Pairing code:\s+([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1], 'the pairing code', 30_000);
  await page.getByRole('button', { name: 'Pair a PC' }).first().click();
  await page.getByRole('dialog').getByRole('textbox').first().fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Yes, pair it' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await until(() => pair.exitCode !== null, 'the pairing command to finish', 30_000);

  let companion: ChildProcess | null = null;
  const startCompanion = async (opts: { confirmWindow?: boolean } = {}): Promise<void> => {
    // The real window is topmost on this desktop, so runs keep it off except where it is the thing under test.
    if (opts.confirmWindow && !REAL_WINDOW) throw new Error('The real window needs DASHLAMP_E2E_REAL_WINDOW=1.');
    const userHome = opts_.userHome ? { HOME: opts_.userHome, USERPROFILE: opts_.userHome } : {};
    const companionEnv = { ...env, ...userHome, DASHLAMP_CONFIRM_WINDOW: opts.confirmWindow ? '' : 'off' };
    companion = keep('companion', spawn(process.execPath, [CLI, 'start'], { env: companionEnv, windowsHide: true }));
    await until(() => /Paired: yes/.test(cli('status')) && !/not running/i.test(cli('status')), 'the companion to start', 30_000);
  };
  const stopCompanion = async (): Promise<void> => {
    killTree(companion);
    companion = null;
    await sleep(500);
  };
  await startCompanion();

  // Give this browser a signing key, then trust it on the PC by its fingerprint.
  await page.getByRole('button', { name: 'Pair this device' }).first().click();
  await page.getByRole('button', { name: 'Create signing key' }).click();
  const fingerprint = await until(
    async () => (await page.locator('body').innerText()).match(/\b[0-9a-f]{4}(?:[ -][0-9a-f]{4}){4}\b/)?.[0],
    'the fingerprint to be shown',
    30_000,
  );
  const fp = fingerprint.replace(/ /g, '-');
  await until(() => (cli('sync'), cli('phones').includes(fp)), 'the PC to learn of the new key', 30_000);
  const trusted = cli('trust', fp);
  if (!/Trusted/.test(trusted)) throw new Error(`Could not trust the browser key: ${trusted}`);
  const done = page.getByRole('button', { name: 'Done' });
  if (await done.isVisible().catch(() => false)) await done.click();

  let n = 0;
  return {
    home,
    amberlightDir,
    browser,
    context,
    page,
    webauthn,
    cli,
    startCompanion,
    stopCompanion,
    logs,
    dataDir,
    async stopApi() {
      killTree(api);
      await sleep(1000);
    },
    project(name) {
      const dir = path.join(tmp, `${String(++n).padStart(2, '0')}-${name}`);
      fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
      installHooks({ settingsFile: path.join(dir, '.claude', 'settings.json'), hookPath: HOOK, strategy: 'rewake' });
      return dir;
    },
    async stop() {
      await browser.close().catch(() => {});
      killTree(companion);
      children.forEach(killTree);
      await sleep(300);
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* Windows may still hold a handle; the OS temp cleaner gets it later. */
      }
    },
  };
}

/** Opens the Queue and then the session whose title contains `marker`. */
export async function openSession(page: Page, marker: string): Promise<void> {
  if (!page.url().endsWith('/app')) await page.goto(`${WEB}/app`);
  const link = page.locator('a[href^="/app/session/"]').filter({ hasText: marker }).first();
  await link.waitFor({ timeout: 60_000 });
  await link.click();
  await page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
}

/** Picks an option of the question on screen by its label. */
export async function pick(page: Page, label: RegExp): Promise<void> {
  const radio = page.getByRole('main').getByRole('radio', { name: label }).first();
  await radio.waitFor({ state: 'attached', timeout: 60_000 });
  await until(async () => radio.isEnabled(), `the option ${label} to be pickable`, 30_000);
  await radio.dispatchEvent('click');
}

export const text = async (page: Page): Promise<string> => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
