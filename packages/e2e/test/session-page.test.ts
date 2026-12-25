/**
 * The session page on a phone, both ends real: the code window only after a tap; a sent message as
 * your bubble with one status line; made files large, with previews that load by themselves; paths
 * as file names; one row at the bottom; and one answer for one message.
 *
 * The companion runs in this process so that its code window is a recorder: no window is ever
 * shown. Every folder, name and word here is invented. Four short AI turns in the whole file.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/session-page.test.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { Daemon, ensurePipePath } from '../../companion/dist/index.js';
import { sleep, startClaude, until, type ClaudeRun } from '../src/claude.js';
import { openSession, startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const SHOTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../notes/session-page-pass4-shots');
const PHONE = { width: 412, height: 915 };
const LAPTOP = { width: 1280, height: 800 };
const DECK = 'zebra-plan-deck.pdf';
const SECOND_PDF = 'zebra-second-sheet.pdf';
const SECOND_PNG = 'zebra-second-chart.png';
const THIRD_PNG = 'zebra-third-picture.png';

/** Writers of made-up pictures and PDFs, shared by the three scripts the session runs. */
const LIB = `
import fs from 'node:fs';
import zlib from 'node:zlib';
export function png(name, W, H, colour) {
  const raw = Buffer.alloc((W * 3 + 1) * H, 255);
  for (let y = 0; y < H; y++) raw[y * (W * 3 + 1)] = 0;
  const box = (x0, y0, x1, y1, c) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) raw.set(c, y * (W * 3 + 1) + 1 + x * 3);
  };
  [0.3, 0.6, 0.45, 0.8, 0.95].forEach((h, i) => box(Math.round(W * (0.08 + i * 0.18)), Math.round(H * (0.92 - h * 0.8)), Math.round(W * (0.2 + i * 0.18)), Math.round(H * 0.92), colour));
  box(0, 0, W, 6, colour); box(0, H - 6, W, H, colour);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  fs.writeFileSync(name, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
export function pdf(name, titles) {
  const text = (t, size, x, y) => 'BT /F1 ' + size + ' Tf ' + x + ' ' + y + ' Td (' + t + ') Tj ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (const t of titles) {
    const content = '0.15 0.39 0.92 rg 0 300 720 105 re f 1 g ' + text(t, 40, 60, 335) + ' 0 g ' + text('A made-up page for a test.', 24, 60, 220) + ' 0.95 0.62 0.07 rg 60 40 240 120 re f';
    const n = objs.length + 1;
    kids.push(n + ' 0 R');
    objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 405] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + (n + 1) + ' 0 R >>');
    objs.push('<< /Length ' + content.length + ' >>\\nstream\\n' + content + '\\nendstream');
  }
  objs[1] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + kids.length + ' >>';
  let out = '%PDF-1.4\\n';
  const offsets = objs.map((o, i) => { const at = out.length; out += (i + 1) + ' 0 obj\\n' + o + '\\nendobj\\n'; return at; });
  const xref = out.length;
  out += 'xref\\n0 ' + (objs.length + 1) + '\\n0000000000 65535 f \\n' + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \\n').join('');
  out += 'trailer\\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\\nstartxref\\n' + xref + '\\n%%EOF\\n';
  fs.writeFileSync(name, out);
}
`;
const SCRIPTS: Record<string, string> = {
  'lib.mjs': LIB,
  'make1.mjs': `import { pdf } from './lib.mjs';\npdf('${DECK}', ['Invented Plan: Page One', 'Page Two']);\n`,
  'make2.mjs': `import { pdf, png } from './lib.mjs';\npdf('${SECOND_PDF}', ['Second Sheet']);\npng('${SECOND_PNG}', 640, 420, [37, 99, 235]);\n`,
  'make3.mjs': `import { png } from './lib.mjs';\npng('${THIRD_PNG}', 600, 750, [30, 138, 74]);\n`,
};

let s: Stack;
let run: ClaudeRun | null = null;
let daemon: InstanceType<typeof Daemon> | null = null;
let phone: Page;
let allowing: ReturnType<typeof setInterval> | null = null;
let sessionUrl = '';
const contexts: BrowserContext[] = [];
/** What the PC would have put in its code window. No window is shown. */
const codeWindows: [string, string][] = [];
/** Requests the phone made: asks of the PC, and askings for a file. */
const asks: string[] = [];
const fileAsks: string[] = [];

async function startPc(): Promise<void> {
  daemon = new Daemon({
    home: s.home,
    pipe: ensurePipePath({ DASHLAMP_HOME: s.home }),
    showCode: async (device: string, code: string) => (codeWindows.push([device, code]), true),
    notify: () => undefined,
    amberlight: { dirs: [s.amberlightDir] },
  });
  await daemon.start();
  daemon.setAway(true);
}
const stopPc = async (): Promise<void> => {
  await daemon?.stop();
  daemon = null;
};

/** The same page at phone width and at laptop width. */
async function shot(name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  await phone.screenshot({ path: path.join(SHOTS, `${name}-phone.png`) });
  await phone.setViewportSize(LAPTOP);
  await sleep(700);
  await phone.screenshot({ path: path.join(SHOTS, `${name}-laptop.png`) });
  await phone.setViewportSize(PHONE);
  await sleep(500);
}

const main = () => phone.locator('main');
const conversation = () => phone.locator('section[aria-labelledby="conversation-h"]');
const dock = () => phone.locator('section[aria-labelledby="answer-h"]');
const card = (name: string): Locator => main().locator('[data-made-card]').filter({ hasText: name });
const viewer = () => phone.locator('[data-file-viewer]');
const closeViewer = () => viewer().getByRole('button', { name: 'Close' }).click();
const drawn = (at: Locator) => until(async () => (await at.locator('canvas[data-drawn="1"]').count()) === 1, 'the first page to be drawn', 60_000);
const pictureShown = (name: string) =>
  until(async () => card(name).locator('img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0, undefined, { timeout: 1000 }).catch(() => false), `the preview of ${name}`, 60_000);
const sentLine = () => main().locator('[data-sent-line]');
const results = () => run!.all('result').length;

/** Sends words from the box and waits for the line to say delivered. */
async function say(words: string): Promise<void> {
  const box = phone.getByRole('textbox', { name: 'Your reply' });
  const button = phone.getByRole('button', { name: 'Sign and send' });
  await box.fill(words);
  await until(async () => button.isEnabled(), 'the send button', 90_000);
  await button.click();
}
const delivered = () => until(async () => (await sentLine().getAttribute('data-sent-line').catch(() => null)) === 'delivered', 'the line to say delivered', 90_000);

/** Turns by the agent the phone shows that carry `word`, inside the conversation and outside it. */
const agentSays = async (word: string) => ({
  inConversation: await conversation().locator('ol > li:not(.items-end)').filter({ hasText: word }).count(),
  onPage: await main().getByText(word, { exact: false }).count(),
});

/** The desk answers anything Claude Code asks that the allow list did not cover. */
function allowAll(): void {
  let n = 0;
  allowing = setInterval(() => {
    const asked = run!.all('asked');
    while (n < asked.length) run!.allowAtDesk(asked[n++]!);
  }, 300);
}

describe.skipIf(!ON)('the session page on a phone, both ends real', () => {
  beforeAll(async () => {
    s = await startStack();

    const context = await s.browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    contexts.push(context);
    phone = await context.newPage();
    await phone.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/devices`)}`);
    await phone.getByRole('button', { name: 'Pair this device' }).first().click({ timeout: 90_000 });
    await phone.getByRole('button', { name: 'Create signing key' }).click();
    const fingerprint = await until(async () => (await phone.locator('body').innerText()).match(/\b[0-9a-f]{4}(?:[ -][0-9a-f]{4}){4}\b/)?.[0], 'the phone to get its key', 30_000);
    const fp = fingerprint.replace(/ /g, '-');
    await until(() => (s.cli('sync'), s.cli('phones').includes(fp)), 'the PC to learn of the new key', 30_000);
    expect(s.cli('trust', fp)).toMatch(/Trusted/);
    // Only now: a command of the PC program cannot be answered by one running inside this test.
    await s.stopCompanion();
    await startPc();
    phone.on('request', (req) => {
      const p = new URL(req.url()).pathname;
      if (req.method() !== 'POST') return;
      if (p === '/api/v1/me/asks') asks.push(p);
      if (/\/api\/v1\/me\/sessions\/[^/]+\/files\//.test(p)) fileAsks.push(p);
    });

    const dir = s.project('pass4');
    for (const [name, text] of Object.entries(SCRIPTS)) fs.writeFileSync(path.join(dir, name), text);
    const settingsFile = path.join(dir, '.claude', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, permissions: { allow: ['Bash(node make1.mjs)', 'Bash(node make2.mjs)', 'Bash(node make3.mjs)'] } }, null, 2));
    await sleep(2500); // the scripts themselves must be older than the turn
    run = startClaude(
      dir,
      s.home,
      `PASS4-S1. Run exactly this command and nothing else: node make1.mjs . Do not read any file. Then reply with exactly this one sentence, keeping the backquotes: The plan is ready at \`${path.join(dir, DECK)}\``,
      { keepOpen: true },
    );
    allowAll();
    await until(() => results() >= 1, 'the first turn to finish', 150_000);
    await openSession(s.page, 'PASS4-S1');
    sessionUrl = s.page.url();
  });
  afterAll(async () => {
    if (allowing) clearInterval(allowing);
    run?.stop();
    for (const c of contexts) await c.close().catch(() => {});
    await stopPc();
    await s?.stop();
  });

  it('the PC is asked for its code only after a tap', async () => {
    // Neither page has been confirmed: opening them asks the PC for nothing.
    await phone.goto(sessionUrl);
    await dock().getByRole('button', { name: 'Add files' }).waitFor({ timeout: 90_000 });
    await sleep(8000);
    await phone.goto(`${WEB}/app/devices`);
    const compare = phone.getByRole('button', { name: 'Compare codes with E2E PC' });
    await compare.waitFor({ timeout: 60_000 });
    await sleep(8000);
    expect(asks).toEqual([]);
    expect(codeWindows).toEqual([]);
    await compare.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await shot('devices-compare-button');

    await compare.click();
    await phone.getByText('Look at E2E PC. A window there is showing its code.').waitFor({ timeout: 60_000 });
    await sleep(3000);
    expect(asks).toHaveLength(1);
    expect(codeWindows).toHaveLength(1);
    const log = fs.readFileSync(path.join(s.home, 'companion.log'), 'utf8');
    expect(log).toContain('code_window_shown');
  });

  it('one PDF is a large card with its first page, loaded by itself; its path is a link; the turn is shown once', async () => {
    await phone.goto(sessionUrl);
    await card(DECK).waitFor({ timeout: 90_000 });
    await drawn(card(DECK));
    expect(await card(DECK).innerText()).toContain('1 of 2');
    expect((await card(DECK).innerText()).replace(/\s+/g, ' ')).toMatch(/zebra-plan-deck\.pdf PDF · 2 pages/);
    const box = (await card(DECK).boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(PHONE.height * 0.55);
    expect(box.width).toBeGreaterThan(PHONE.width * 0.85);

    // The agent may name the file more than once; the link to check is the one that carries its path.
    const link = conversation().locator('[data-file-link][title*="pass4"]').first();
    await link.waitFor();
    expect(await link.innerText()).toBe(DECK);
    expect(await link.getAttribute('title')).toContain('pass4');
    // The sentence with the path: once, in the conversation, and nowhere else on the page.
    await until(async () => (await agentSays('The plan is ready at')).inConversation === 1, 'the answer', 60_000);
    await sleep(4000);
    const agentBubbles = conversation().locator('ol > li:not(.items-end)').filter({ hasText: 'The plan is ready at' });
    expect(await agentBubbles.count()).toBe(1);
    const yours = await conversation().locator('ol > li.items-end').filter({ hasText: 'The plan is ready at' }).count();
    expect((await main().innerText()).split('The plan is ready at').length - 1).toBe(1 + yours);
    await shot('single-pdf-card');

    // Already in memory: the card opens at once, and nothing is asked for again.
    const before = fileAsks.length;
    await card(DECK).getByRole('button').first().click();
    await drawn(viewer());
    await closeViewer();
    await link.click();
    await drawn(viewer());
    await closeViewer();
    expect(fileAsks.length).toBe(before);
  });

  it('the bottom of the page is one row, and the rest is in the "..." menu', async () => {
    const clip = dock().getByRole('button', { name: 'Add files' });
    const box = phone.getByRole('textbox', { name: 'Your reply' });
    const send = phone.getByRole('button', { name: 'Sign and send' });
    const [a, b, c] = [(await clip.boundingBox())!, (await box.boundingBox())!, (await send.boundingBox())!];
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1);
    expect(b.x + b.width).toBeLessThanOrEqual(c.x + 1);
    expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(12);
    expect((await dock().boundingBox())!.height).toBeLessThan(90);
    expect(await main().getByText(/Signed on|checked on|End this session/).filter({ visible: true }).count()).toBe(0);
    await shot('composer-row');

    await phone.getByRole('button', { name: 'More actions' }).click();
    const menu = phone.getByRole('dialog');
    await menu.getByRole('button', { name: 'How replies are protected' }).waitFor();
    await sleep(600);
    await shot('more-menu');
    await menu.getByRole('button', { name: 'How replies are protected' }).click();
    await phone.getByRole('dialog').getByText('This device signs it').waitFor();
    await phone.keyboard.press('Escape');
  });

  it('a sent message is your bubble and one line; two files scroll sideways; one message, one answer', async () => {
    const words = 'PASS4-S2. Run exactly this command and nothing else: node make2.mjs . Then reply with only the word SECONDDONE.';
    await say(words);
    const bubble = main().locator('[data-sent]');
    await bubble.waitFor({ timeout: 10_000 });
    expect(await bubble.innerText()).toContain('node make2.mjs');
    expect(await phone.getByRole('textbox', { name: 'Your reply' }).inputValue()).toBe('');
    // The box stays usable while the message is on its way.
    await phone.getByRole('textbox').first().fill('typed while waiting');
    await delivered();
    expect((await sentLine().innerText()).replace(/\s+/g, ' ')).toMatch(/^Delivered \d{1,2}:\d{2}.*· checked on E2E PC$/);
    await phone.getByRole('textbox').first().fill('');
    expect(await main().locator('[data-sent]').count()).toBe(1);
    expect(await main().getByRole('button', { name: /Dismiss|Back to Queue/ }).count()).toBe(0);

    await until(() => results() >= 2, 'the second turn', 150_000);
    await until(async () => (await card(SECOND_PNG).count()) === 1, 'both files', 90_000);
    await pictureShown(SECOND_PNG);
    await drawn(card(SECOND_PDF));
    await until(async () => (await agentSays('SECONDDONE')).inConversation === 1, 'the answer on the phone', 90_000);
    // One message, one answer: nothing wakes the session a second time.
    await sleep(25_000);
    expect(results()).toBe(2);
    expect(run!.all('said').filter((e) => e.text?.includes('SECONDDONE'))).toHaveLength(1);
    expect((await agentSays('SECONDDONE')).inConversation).toBe(1);
    expect(await conversation().locator('ol > li.items-end').filter({ hasText: 'PASS4-S2' }).count()).toBe(1);

    const row = main().locator('[data-made-files]').filter({ hasText: SECOND_PNG }).locator('ul').first();
    const list = (await row.boundingBox())!;
    const first = (await row.locator('li').first().boundingBox())!;
    expect(first.width / list.width).toBeGreaterThan(0.72);
    expect(first.width / list.width).toBeLessThan(0.82);
    expect(await row.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await row.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await shot('two-file-row');

    await sentLine().evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await shot('sent-collapsed');
    await sentLine().click();
    await sleep(500); // the arrow turns
    const steps = main().locator('[data-steps] li');
    expect(await steps.count()).toBe(4);
    expect(await steps.allInnerTexts()).toEqual([
      expect.stringContaining('Signed on this device'),
      expect.stringContaining('Relayed by the cloud'),
      expect.stringContaining('Checked on E2E PC'),
      expect.stringContaining('The agent has it'),
    ]);
    await main().locator('[data-steps]').evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await shot('sent-expanded');
    await sentLine().click();
  });

  it('a problem is a red alert under the bubble, and "Try again" sends it', async () => {
    await phone.context().setOffline(true);
    await say('PASS4-S3. Run exactly this command and nothing else: node make3.mjs . Then reply with only the word THIRDDONE.');
    const alert = main().locator('[data-sent-problem]');
    await alert.waitFor({ timeout: 30_000 });
    expect(await alert.innerText()).toContain("You're offline. Nothing was sent.");
    await alert.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await shot('problem-alert');
    await phone.context().setOffline(false);
    expect(results()).toBe(2);
    await alert.getByRole('button', { name: 'Try again' }).click();
    await delivered();
    expect(await alert.count()).toBe(0);
    await until(() => results() >= 3, 'the third turn', 150_000);
  });

  it('a visit loads three previews, newest first; the rest show Open; the switch turns loading off', async () => {
    await phone.reload();
    await card(THIRD_PNG).waitFor({ timeout: 90_000 });
    await pictureShown(THIRD_PNG);
    expect((await card(THIRD_PNG).boundingBox())!.height).toBeLessThanOrEqual(PHONE.height * 0.55);
    await card(THIRD_PNG).evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await shot('picture-card');
    const before = new Set(fileAsks).size;
    // Scroll to the oldest: it is past the three, so it is not loaded.
    await card(SECOND_PNG).scrollIntoViewIfNeeded();
    await sleep(3000);
    await card(DECK).scrollIntoViewIfNeeded();
    await sleep(3000);
    expect(new Set(fileAsks).size - before).toBeLessThanOrEqual(2);
    expect(await card(DECK).locator('canvas').count()).toBe(0);
    expect(await card(DECK).innerText()).toContain('Open');

    await phone.goto(`${WEB}/app/settings`);
    const toggle = phone.getByRole('switch', { name: 'Preview files automatically' });
    await until(async () => (await toggle.getAttribute('aria-checked')) === 'true', 'the switch, on by default', 30_000);
    await toggle.click();
    const count = fileAsks.length;
    await phone.goto(sessionUrl);
    await card(THIRD_PNG).waitFor({ timeout: 90_000 });
    await sleep(5000);
    expect(fileAsks.length).toBe(count);
    expect(await card(THIRD_PNG).innerText()).toContain('Open');
    await card(THIRD_PNG).getByRole('button').first().click();
    await until(async () => (await viewer().locator('img').count()) === 1, 'the picture, opened by a tap', 60_000);
    await closeViewer();
    await phone.goto(`${WEB}/app/settings`);
    await toggle.click({ timeout: 30_000 });
  });

  it('with the PC off the card says so and offers "Try again"', async () => {
    await phone.goto(sessionUrl);
    await card(THIRD_PNG).waitFor({ timeout: 90_000 });
    await stopPc();
    await phone.reload();
    await card(THIRD_PNG).getByText('E2E PC is not reachable').waitFor({ timeout: 90_000 });
    await startPc();
    await card(THIRD_PNG).getByRole('button', { name: 'Try again' }).click();
    await pictureShown(THIRD_PNG);
  });
});
