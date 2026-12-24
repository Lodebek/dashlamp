/**
 * The public pages a contest judge opens, on the built web app: the landing page's words, the guided
 * demo walked by tapping only the ringed thing at phone and laptop width, the demo playing by
 * itself, and the forged-answer proof. No model calls, no API server, no database.
 *
 *   npm run build
 *   npm run e2e -w @dashlamp/e2e -- test/demo.test.ts
 *
 * Set DASHLAMP_SHOTS to a folder to save a picture of each step.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';

const ON = process.env.DASHLAMP_E2E === '1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const WEB = 'http://localhost:3210';
const SHOTS = process.env.DASHLAMP_SHOTS;
const PHONE = { width: 412, height: 915 };
const LAPTOP = { width: 1366, height: 768 };
const REPO = 'https://github.com/Lodebek/dashlamp';
/** How the demo is made is not the demo's business. */
const HOW_IT_IS_MADE = /throwaway|pretend PC|same code the real|simulated|milliseconds/i;
/** Other companies' names that must not appear (the platform it is built on aside). */
const OTHERS =
  /\b(claude|anthropic|chatgpt|openai|gpt|gemini|google|antigravity|cursor ai|copilot|codex|github|visual studio|vs code|microsoft|windows|apple|iphone|ipad|ios|macos|android|chrome|safari|firefox|stripe|slack)\b/i;

const LINES = [
  'You need a deck for tomorrow. Tap New session.',
  'Done already. Too small to judge on a phone.',
  'Pick it up on the laptop. Give it the real numbers.',
  'Big screen. Give it a proper look.',
  'You moved three times. The conversation never noticed.',
] as const;
const MARKER = 'This is a demo with made-up work. Nothing here touches a real computer.';

let web: ChildProcess;
let browser: Browser;

async function answers(): Promise<boolean> {
  try {
    return (await fetch(`${WEB}/`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

/** The words in a page's HTML as a reader that runs no scripts gets them. */
function words(html: string): string {
  return html
    .replace(/^[\s\S]*?<body[^>]*>/i, '')
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?(a|span|strong|em|code)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

async function open(viewport: { width: number; height: number }, url = '/demo') {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  // A visitor's device must never be asked for a passkey, and the demo never opens the real share sheet.
  await context.addInitScript(() => {
    const w = window as unknown as { asked: string[] };
    w.asked = [];
    const note = (what: string) => () => {
      (window.top as unknown as { asked: string[] }).asked.push(what);
      return Promise.reject(new Error(what));
    };
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: { create: note('passkey'), get: note('passkey') } });
    Object.defineProperty(navigator, 'share', { configurable: true, value: note('share') });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  });
  const page = await context.newPage();
  const served: string[] = [];
  const errors: string[] = [];
  page.on('request', (r) => served.push(new URL(r.url()).pathname));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${WEB}${url}`);
  return { context, page, served, errors };
}

const screen = (page: Page) => page.frameLocator('[data-demo-frame]');
const instruction = (page: Page) => page.locator('[data-demo-instruction]');

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await sleep(350);
  const v = page.viewportSize()!;
  await page.screenshot({ path: path.join(SHOTS, `${name}-${v.width}x${v.height}.png`) });
}

/** Everything a person can read right now, on the page and in the device. */
async function read(page: Page): Promise<string> {
  return `${await page.locator('body').innerText()}\n${await screen(page).locator('body').innerText()}`;
}

/**
 * Waits for the next ring, then clicks the middle of it with the mouse: whatever is under the ring
 * gets the click. Returns the ring's number.
 */
async function ringTap(page: Page, last: number, name: string): Promise<number> {
  const ring = screen(page).locator('[data-demo-ring]');
  let n = 0;
  let box: { x: number; y: number; width: number; height: number } | null = null;
  await until(
    async () => {
      n = Number(await ring.getAttribute('data-demo-ring', { timeout: 500 }).catch(() => 0));
      if (!n || n === last) return false;
      const a = await ring.boundingBox({ timeout: 500 }).catch(() => null);
      await sleep(350);
      box = await ring.boundingBox({ timeout: 500 }).catch(() => null);
      return !!a && !!box && Math.abs(a.x - box.x) < 2 && Math.abs(a.y - box.y) < 2;
    },
    `the ring for ${name}`,
    30_000,
  );
  const said = await read(page);
  expect(said).not.toMatch(HOW_IT_IS_MADE);
  expect(said).not.toMatch(OTHERS);
  await shot(page, name);
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  return n;
}

/** The six-step walk: by the ring only. */
async function walk(page: Page): Promise<void> {
  let n = 0;
  const tap = async (name: string) => {
    n = await ringTap(page, n, name);
  };
  const line = (i: number) => until(async () => (await instruction(page).innerText()) === LINES[i], `instruction ${i + 1}`, 30_000);
  const device = () => screen(page).locator('[data-demo-screen]').getAttribute('data-demo-device');

  await line(0);
  expect(await page.getByText(MARKER).isVisible()).toBe(true);
  expect(await device()).toBe('phone');

  // A tap anywhere else does nothing but nudge the ring.
  await screen(page).locator('[data-demo-ring]').waitFor();
  const queue = screen(page).getByRole('heading', { name: 'Queue' });
  await queue.waitFor();
  await screen(page).getByText('Plan the team offsite').click({ force: true });
  await screen(page).locator('.demo-nudge').waitFor();
  expect(await queue.isVisible()).toBe(true);
  expect(await screen(page).getByText('Sort the holiday photos').isVisible()).toBe(true);

  await tap('1a-queue');
  await screen(page).getByRole('textbox', { name: 'What should it do?' }).waitFor();
  expect(await screen(page).getByRole('textbox', { name: 'What should it do?' }).inputValue()).toBe('I need a quarterly review deck for tomorrow morning.');
  await tap('1b-new-session');
  await line(1);
  await screen(page).getByText('Quarterly review: new results').waitFor();
  await tap('2a-buzz');
  await tap('2b-deck-card');
  await screen(page).locator('[data-file-viewer] canvas[data-drawn="1"]').waitFor();
  await tap('2c-too-small');

  await line(2);
  expect(await device()).toBe('laptop');
  await tap('3a-paperclip');
  await screen(page).getByRole('list', { name: 'Files to add' }).waitFor();
  expect(await screen(page).getByRole('list', { name: 'Files to add' }).getByRole('listitem').count()).toBe(3);
  await until(async () => (await screen(page).getByRole('textbox', { name: 'Note to go with the files' }).inputValue()) === 'These may change some of your numbers.', 'the note to be filled in', 10_000);
  await tap('3b-files');
  await screen(page).getByText('Replace the old ones?').first().waitFor({ timeout: 30_000 });
  await screen(page).getByRole('button', { name: 'Deny', exact: true }).waitFor();
  await tap('3c-allow');

  await line(3);
  expect(await device()).toBe('desktop');
  await tap('4a-deck-card');
  await tap('4b-page-1');
  await tap('4c-page-2');
  await tap('4d-page-3');
  await until(async () => (await screen(page).getByRole('textbox', { name: 'Your reply' }).inputValue()) === 'Redo it in the company colors.', 'the box to be filled in', 10_000);
  await tap('4e-colors');
  await screen(page).getByText('Done. Same six slides, now in the company colors.').waitFor({ timeout: 30_000 });
  await tap('4f-recolored');
  await tap('4g-share');
  await screen(page).getByText('team@example.com').waitFor();
  await tap('4h-share-sheet');
  await screen(page).getByText('Sent to team@example.com').waitFor();

  await line(4);
  expect(await device()).toBe('laptop');
  await page.locator('[data-demo-ring]').getByRole('link', { name: 'Set it up for yourself' }).waitFor();
  expect(await page.getByRole('link', { name: 'See the code' }).getAttribute('href')).toBe(REPO);
  expect(await page.getByRole('link', { name: 'Set it up for yourself' }).getAttribute('href')).toBe('/app/setup');
  await screen(page).locator('[data-made-card] canvas[data-drawn]').last().waitFor();
  await shot(page, '5-end');
}

describe.skipIf(!ON)('the public pages of the built app', () => {
  beforeAll(async () => {
    if (await answers()) throw new Error('Port 3210 is in use. Stop what is on it first.');
    web = spawn(process.execPath, [path.join(ROOT, 'node_modules/next/dist/bin/next'), 'start', '--port', '3210'], {
      cwd: path.join(ROOT, 'apps/web'),
      windowsHide: true,
      stdio: 'ignore',
    });
    await until(answers, 'the built web app to start (run `npm run build` first)', 60_000);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  });
  afterAll(async () => {
    await browser?.close().catch(() => {});
    if (web?.pid && process.platform === 'win32') spawnSync('taskkill', ['/PID', String(web.pid), '/T', '/F'], { stdio: 'ignore' });
    else web?.kill('SIGKILL');
  });

  it('the landing page has exactly the agreed words, without running any script', async () => {
    const res = await fetch(`${WEB}/`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('href="/demo"');
    expect(html).toContain(`href="${REPO}"`);
    expect(html).toContain('href="/privacy"');
    expect(html).not.toMatch(/name="robots" content="noindex/);
    const text = words(html);
    for (const said of [
      'Approve anywhere.',
      'Your AI agents stop and wait for you. DashLamp lets them reach you wherever you are.',
      'Try it',
      '1 minute, no sign-up',
      'Sign in',
      'It tells you.',
      'Your phone buzzes when an agent has a question or has finished.',
      'You see what it did.',
      'Read the conversation and open what it made, on whatever screen you have.',
      'You answer, it keeps going.',
      'Type, talk or tap Allow. The work carries on at your desk as if you were sitting there.',
      'Start on your phone. Check it on your laptop. Finish at your desk. It is one conversation the whole way.',
      'Works with the AI coding tools already on your computer · Setup takes about two minutes · Open source · Built on AWS Amplify for the Amplify Your Ideas Competition',
      'Never let your location stop your momentum.',
    ])
      expect(text).toContain(said);
    for (const gone of [
      'you do not have to be sitting at it',
      'Pick a folder you offered',
      'A trusted device',
      'No device is the main one',
      'one small program',
      'How it stays safe',
      'sign it',
      'signed',
      'trust',
    ])
      expect(text).not.toContain(gone);
    const meta = [...html.matchAll(/content="([^"]*)"/g)].map((m) => m[1]).join(' ');
    for (const said of [text, meta]) expect(said).not.toMatch(OTHERS);
  });

  it('shows the code to scan on a wide screen', async () => {
    for (const [name, viewport] of [['phone', PHONE], ['laptop', LAPTOP]] as const) {
      const s = await open(viewport, '/');
      try {
        if (name === 'laptop') await s.page.getByText('Try it on your phone').waitFor();
        await s.page.getByRole('link', { name: 'Try it' }).waitFor();
        expect(await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
        await shot(s.page, '0-landing');
      } finally {
        await s.context.close();
      }
    }
  });

  it('robots may read the public pages and not the app or the API', async () => {
    const robots = await (await fetch(`${WEB}/robots.txt`)).text();
    expect(robots).toMatch(/Allow: \/\s/);
    expect(robots).toContain('Disallow: /app/');
    expect(robots).toContain('Disallow: /api/');
    expect(robots).not.toContain('Disallow: /demo');
  });

  for (const [label, viewport] of [['phone', PHONE], ['laptop', LAPTOP]] as const) {
    it(`walks the whole demo at ${label} width by tapping only the ringed thing, asking the account API for nothing`, async () => {
      const s = await open(viewport);
      try {
        await walk(s.page);
        expect(await s.page.getByText('Pretend this is your').count()).toBe(label === 'phone' ? 1 : 0);
        expect(await s.page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual([]);
        expect(await s.page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toEqual([]);
        expect(s.served.filter((p) => p.startsWith('/api') || p.startsWith('/app') || p.startsWith('/dev'))).toEqual([]);
        expect(s.errors).toEqual([]);
      } finally {
        await s.context.close();
      }
    });
  }

  it('goes on with Skip and returns with Back', async () => {
    const s = await open(LAPTOP);
    const { page } = s;
    const at = (i: number) => until(async () => (await instruction(page).innerText()) === LINES[i], `instruction ${i + 1}`, 15_000);
    try {
      await screen(page).locator('[data-demo-ring]').waitFor();
      for (const i of [1, 2, 3, 4]) {
        await page.getByRole('button', { name: 'Skip' }).click();
        await at(i);
        if (i < 4) await screen(page).locator('[data-demo-ring]').waitFor({ timeout: 20_000 });
      }
      expect(await page.getByRole('button', { name: 'Skip' }).isDisabled()).toBe(true);
      await page.getByRole('button', { name: 'Back' }).click();
      await at(3);
      await screen(page).locator('[data-demo-ring]').waitFor({ timeout: 20_000 });
      expect(s.errors).toEqual([]);
    } finally {
      await s.context.close();
    }
  });

  it('plays by itself from start to end at a readable pace', async () => {
    const s = await open(LAPTOP, '/demo?play=1');
    try {
      await screen(s.page).locator('[data-demo-pointer]').waitFor({ state: 'attached' });
      const began = Date.now();
      await s.page.locator('body[data-demo-done="true"]').waitFor({ timeout: 120_000 });
      const seconds = (Date.now() - began) / 1000;
      console.log(`played in ${seconds.toFixed(1)} s`);
      expect(seconds).toBeGreaterThanOrEqual(58);
      expect(seconds).toBeLessThanOrEqual(78);
      expect(await instruction(s.page).innerText()).toBe(LINES[4]);
      expect(await s.page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual([]);
      expect(s.errors).toEqual([]);
    } finally {
      await s.context.close();
    }
  });

  it('the clean view for video has the screen and the pointer and nothing else', async () => {
    const s = await open({ width: 1080, height: 1920 }, '/demo?play=1&device=phone&clean=1');
    try {
      await screen(s.page).locator('[data-demo-pointer]').waitFor({ state: 'attached' });
      expect(await screen(s.page).locator('[data-demo-ring]').count()).toBe(0);
      expect(await instruction(s.page).count()).toBe(0);
      expect(await s.page.getByText(MARKER).count()).toBe(0);
      const box = (await s.page.locator('[data-demo-frame]').boundingBox())!;
      expect([Math.round(box.width), Math.round(box.height)]).toEqual([1080, 1920]);
    } finally {
      await s.context.close();
    }
  });

  it('the proof page refuses the forged answer and accepts the real one, with no passkey', async () => {
    for (const viewport of [PHONE, LAPTOP]) {
      const s = await open(viewport, '/demo/proof');
      const { page } = s;
      try {
        await shot(page, '6a-proof');
        await page.getByRole('button', { name: 'Pretend you broke into our servers.' }).click();
        await page.getByRole('button', { name: 'Send a fake Allow' }).click();
        await page.getByText('Refused. This did not come from one of your devices.').waitFor();
        await shot(page, '6b-proof-refused');
        await page.getByRole('button', { name: 'Now answer from your own phone' }).click();
        await page.getByText('Accepted.', { exact: true }).waitFor();
        await shot(page, '6c-proof-accepted');
        const text = await page.locator('body').innerText();
        expect(text).toContain(
          'Every answer is signed by the device in your hand and checked by the computer running the work. Our servers only pass it along, so even we cannot answer for you.',
        );
        expect(text).not.toMatch(OTHERS);
        expect(await page.getByRole('link', { name: 'How it works, in detail' }).getAttribute('href')).toBe(`${REPO}/blob/main/docs/ARCHITECTURE.md`);
        expect(await page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual([]);
        expect(s.served.filter((p) => p.startsWith('/api') || p.startsWith('/app'))).toEqual([]);
        expect(s.errors).toEqual([]);
      } finally {
        await s.context.close();
      }
    }
  });

  it('a signed-out visitor to the app is offered sign-in and the demo', async () => {
    const context = await browser.newContext({ viewport: PHONE });
    const page = await context.newPage();
    await page.route('**/api/v1/**', (route) =>
      route.fulfill({ status: 401, json: { ok: false, errorCode: 'unauthorized', message: 'Sign in first.' } }),
    );
    try {
      for (const url of ['/app', '/app/devices', '/app/settings']) {
        await page.goto(`${WEB}${url}`);
        await page.getByRole('link', { name: 'Sign in' }).waitFor({ timeout: 20_000 });
        expect(await page.getByRole('link', { name: 'Watch the demo' }).getAttribute('href')).toBe('/demo');
      }
    } finally {
      await context.close();
    }
  });
});
