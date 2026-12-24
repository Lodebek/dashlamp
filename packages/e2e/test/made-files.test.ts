/**
 * Files a session made, opened from a phone and a laptop, both ends real: a real Claude Code session
 * runs a small script that writes a picture, a two-page PDF, a .env file and a text file; the real
 * companion lists them sealed; two trusted browsers open the picture and the PDF; a third, untrusted
 * one cannot; the database never holds a readable name or byte; and a PC that is off is said so.
 *
 * Every file and word here is invented. One AI turn in the whole file.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/made-files.test.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright-core';
import { sleep, startClaude, until, type ClaudeRun } from '../src/claude.js';
import { openSession, startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const PICTURE = 'zebra-sales-chart.png';
const DECK = 'zebra-plan-deck.pdf';
const PRIVATE_MARK = 'ZEBRA-PRIVATE-9931';
/** Set to a folder to save pictures of the viewer there. */
const SHOTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../notes/made-files-shots');

/** What the session runs: it writes the files, with contents made up here. */
const MAKE = `
import fs from 'node:fs';
import zlib from 'node:zlib';

const W = 640, H = 420;
const raw = Buffer.alloc((W * 3 + 1) * H, 255);
for (let y = 0; y < H; y++) raw[y * (W * 3 + 1)] = 0;
const box = (x0, y0, x1, y1, c) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) raw.set(c, y * (W * 3 + 1) + 1 + x * 3);
};
[90, 150, 130, 220, 300].forEach((h, i) => box(60 + i * 110, 370 - h, 140 + i * 110, 370, [37, 99, 235]));
box(40, 370, 610, 374, [30, 30, 30]);
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};
const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
fs.writeFileSync('${PICTURE}', Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));

const text = (t, size, x, y) => 'BT /F1 ' + size + ' Tf ' + x + ' ' + y + ' Td (' + t + ') Tj ET';
const pages = [
  ['0.15 0.39 0.92 rg 0 300 720 105 re f 1 g', text('Invented Plan: Page One', 40, 60, 335), '0 g', text('A made-up deck for a test.', 24, 60, 220)],
  [text('Page Two', 40, 60, 330), '0.15 0.39 0.92 rg 60 80 200 180 re f 0.95 0.62 0.07 rg 300 80 200 120 re f'],
].map((l) => l.join(' '));
const objs = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
];
for (const content of pages) {
  const n = objs.length + 1;
  objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 405] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + (n + 1) + ' 0 R >>');
  objs.push('<< /Length ' + content.length + ' >>\\nstream\\n' + content + '\\nendstream');
}
let pdf = '%PDF-1.4\\n';
const offsets = objs.map((o, i) => { const at = pdf.length; pdf += (i + 1) + ' 0 obj\\n' + o + '\\nendobj\\n'; return at; });
const xref = pdf.length;
pdf += 'xref\\n0 ' + (objs.length + 1) + '\\n0000000000 65535 f \\n' + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \\n').join('');
pdf += 'trailer\\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\\nstartxref\\n' + xref + '\\n%%EOF\\n';
fs.writeFileSync('${DECK}', pdf);
fs.writeFileSync('.env', 'SECRET=${PRIVATE_MARK}\\n');
fs.writeFileSync('zebra-notes.txt', 'invented notes\\n');
`;

let s: Stack;
let run: ClaudeRun | null = null;
let sessionUrl = '';
/** The test project the session wrote its files into. */
let madeDir = '';
const extra: BrowserContext[] = [];
/** Everything the server sent about conversations and files, to any browser here. */
const sent: string[] = [];

const conversation = (page: Page) => page.locator('section[aria-labelledby="conversation-h"]');
const strip = (page: Page) => conversation(page).locator('[data-made-files]');
const viewer = (page: Page) => page.locator('[data-file-viewer]');
const tile = (page: Page, name: string) => strip(page).getByRole('button').filter({ hasText: name });
const shot = async (page: Page, name: string): Promise<void> => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

function watch(page: Page): void {
  page.on('response', (res) => {
    if (!/\/api\/v1\/me\/sessions\/[^/]+\/(conversation|files)/.test(new URL(res.url()).pathname)) return;
    void res
      .text()
      .then((t) => sent.push(t))
      .catch(() => {});
  });
}

/** A second browser on the same account with a key of its own; trusted on the PC when asked. */
async function otherBrowser(options: Parameters<Stack['browser']['newContext']>[0], trust: boolean): Promise<Page> {
  const context = await s.browser.newContext(options);
  extra.push(context);
  const page = await context.newPage();
  await page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/devices`)}`);
  await page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Pair this device' }).first().click();
  await page.getByRole('button', { name: 'Create signing key' }).click();
  const fingerprint = await until(async () => (await page.locator('body').innerText()).match(/\b[0-9a-f]{4}(?:[ -][0-9a-f]{4}){4}\b/)?.[0], 'the new browser to get its key', 30_000);
  if (trust) {
    const fp = fingerprint.replace(/ /g, '-');
    await until(() => (s.cli('sync'), s.cli('phones').includes(fp)), 'the PC to learn of the new key', 30_000);
    expect(s.cli('trust', fp)).toMatch(/Trusted/);
  }
  return page;
}

async function openPicture(page: Page): Promise<void> {
  await tile(page, PICTURE).click();
  await until(async () => viewer(page).locator('img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth === 640).catch(() => false), 'the picture to be shown', 60_000);
}
const drawn = (page: Page, n: number) => until(async () => (await viewer(page).locator(`canvas[data-drawn="${n}"]`).count()) === 1, `page ${n} of the PDF to be drawn`, 60_000);
const close = (page: Page) => viewer(page).getByRole('button', { name: 'Close' }).click();

describe.skipIf(!ON)('files a session made, both ends real', () => {
  beforeAll(async () => {
    s = await startStack({ databaseOnDisk: true });
    const dir = s.project('made');
    madeDir = dir;
    fs.writeFileSync(path.join(dir, 'make.mjs'), MAKE);
    const settingsFile = path.join(dir, '.claude', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, permissions: { allow: ['Bash(node make.mjs)'] } }, null, 2));
    await sleep(2500); // the script itself must be older than the turn
    run = startClaude(dir, s.home, 'MADE-F1. Run exactly this command and nothing else: node make.mjs . Do not read or open any file. Then reply with only the word FINISHED.', { keepOpen: true });
    let answered = 0;
    await until(
      () => {
        const asked = run!.all('asked');
        while (answered < asked.length) run!.allowAtDesk(asked[answered++]!);
        return run!.find('result', 0);
      },
      'Claude to finish its turn',
      150_000,
    );
    expect(fs.existsSync(path.join(dir, DECK))).toBe(true);
    watch(s.page);
    await openSession(s.page, 'MADE-F1');
    sessionUrl = s.page.url();
  });
  afterAll(async () => {
    run?.stop();
    for (const c of extra) await c.close().catch(() => {});
    await s?.stop();
  });

  it('a phone-size browser sees both under the turn and opens them full screen', async () => {
    const phone = await otherBrowser({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, true);
    watch(phone);
    await phone.goto(sessionUrl);
    await tile(phone, DECK).waitFor({ timeout: 90_000 });
    await tile(phone, PICTURE).waitFor();
    const listed = await strip(phone).innerText();
    expect(listed).toContain('zebra-notes.txt');
    expect(listed).toContain('Open on E2E PC');
    expect(listed).toMatch(/PDF · 2 pages/);
    expect(await conversation(phone).innerText()).not.toContain('.env');
    await shot(phone, 'phone-conversation');

    await openPicture(phone);
    const box = (await viewer(phone).boundingBox())!;
    expect([box.width, box.height]).toEqual([412, 860]);
    // Pinch, with two real touch points.
    const cdp = await phone.context().newCDPSession(phone);
    const fingers = (d: number) => [
      { x: 206 - d, y: 430, id: 1 },
      { x: 206 + d, y: 430, id: 2 },
    ];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(40) });
    for (const d of [60, 80, 100]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(d) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await until(async () => Number(await viewer(phone).locator('[data-zoom]').getAttribute('data-zoom')) > 1.5, 'the pinch to zoom the picture', 10_000);
    await shot(phone, 'phone-picture-zoomed');
    await close(phone);
    expect(await tile(phone, PICTURE).locator('img').count()).toBe(1);

    await tile(phone, DECK).click();
    await drawn(phone, 1);
    await shot(phone, 'phone-pdf');
    // Swipe sideways to the second page.
    const swipe = (x: number) => [{ x, y: 430, id: 3 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: swipe(340) });
    for (const x of [280, 200, 100]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: swipe(x) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await drawn(phone, 2);
    expect(await viewer(phone).innerText()).toContain('Page 2 of 2');
    await close(phone);
    await phone.context().close();
  });

  it('a browser the PC does not trust sees no files', async () => {
    const page = await otherBrowser({ viewport: { width: 412, height: 780 } }, false);
    watch(page);
    await page.goto(sessionUrl);
    await conversation(page).waitFor({ timeout: 60_000 });
    await until(async () => /did not answer|not confirmed|cannot be read/i.test(await conversation(page).innerText()), 'the untrusted browser to be told it cannot read', 75_000);
    expect(await strip(page).count()).toBe(0);
    expect(await conversation(page).innerText()).not.toContain('zebra-');
    await page.context().close();
  });

  it('a laptop-size browser opens both, and is told plainly while the PC is off', async () => {
    // Previews would already hold the bytes here; this is about opening by a tap, so they are off.
    await s.page.evaluate(() => localStorage.setItem('dashlamp-preview-files', 'off'));
    await s.page.reload();
    await tile(s.page, DECK).waitFor({ timeout: 90_000 });
    await openPicture(s.page);
    await shot(s.page, 'laptop-picture');
    await close(s.page);

    await s.stopCompanion();
    await tile(s.page, DECK).click();
    await until(async () => (await viewer(s.page).innerText()).includes('E2E PC is not reachable. The file opens when it is back.'), 'the plain words about the PC', 60_000);
    await shot(s.page, 'laptop-pc-not-reachable');
    await s.startCompanion();
    await drawn(s.page, 1);
    await shot(s.page, 'laptop-pdf');
    await s.page.keyboard.press('ArrowRight');
    await drawn(s.page, 2);
    await s.page.keyboard.press('Escape');
    expect(await viewer(s.page).count()).toBe(0);
  });

  it('an opened file downloads under its own name, and Share is offered only where the browser can share it', async () => {
    /** Stands in for what the browser says about sharing files; the real sheet is never opened. */
    const sharing = (can: boolean) =>
      s.page.evaluate((offered) => {
        const shared: unknown[] = [];
        Object.assign(window, { shared });
        Object.defineProperty(navigator, 'canShare', { configurable: true, value: offered ? () => true : undefined });
        Object.defineProperty(navigator, 'share', {
          configurable: true,
          value: offered ? async (d: { files: File[] }) => void shared.push(...d.files.map((f) => ({ name: f.name, type: f.type, size: f.size }))) : undefined,
        });
      }, can);
    const written = fs.readFileSync(path.join(madeDir, DECK));
    const share = viewer(s.page).getByRole('button', { name: 'Share' });

    await sharing(false);
    await tile(s.page, DECK).click();
    await drawn(s.page, 1);
    expect(await share.count()).toBe(0);
    const [download] = await Promise.all([s.page.waitForEvent('download'), viewer(s.page).getByRole('link', { name: 'Download' }).click()]);
    expect(download.suggestedFilename()).toBe(DECK);
    expect(fs.readFileSync(await download.path()).equals(written)).toBe(true);
    await shot(s.page, 'laptop-pdf-download-only');
    await close(s.page);

    await sharing(true);
    await tile(s.page, DECK).click();
    await drawn(s.page, 1);
    await share.click();
    await until(async () => (await s.page.evaluate(() => (window as unknown as { shared: unknown[] }).shared.length)) === 1, 'the file to be handed to the share sheet', 10_000);
    expect(await s.page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)).toEqual([{ name: DECK, type: 'application/pdf', size: written.length }]);
    await shot(s.page, 'laptop-pdf-share');
    await close(s.page);
  });

  it('the server sent and stored nothing readable, and drops it all after its time', async () => {
    const readable = ['zebra-sales-chart', 'zebra-plan-deck', 'zebra-notes', PRIVATE_MARK, 'iVBORw0KGgo', 'JVBERi0x', 'Invented Plan'];
    expect(sent.some((b) => b.includes('"sealed"'))).toBe(true);
    for (const word of readable) expect(sent.filter((b) => b.includes(word)), word).toEqual([]);
    expect(s.logs.join('')).not.toContain(PRIVATE_MARK);

    run?.stop();
    await s.stopCompanion();
    await s.stopApi();
    const { createPgliteDb } = await import('../../server/dist/db/pglite.js');
    const { deleteStaleFiles } = await import('../../server/dist/data/maintenance.js');
    const db = await createPgliteDb({ dataDir: s.dataDir! });
    try {
      const tables = await db.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public'`);
      const counts = async (): Promise<number[]> => {
        const out: number[] = [];
        for (const t of ['made_lists', 'file_chunks']) out.push((await db.query(`select 1 from public.${t}`)).rows.length);
        return out;
      };
      let all = '';
      for (const { table_name } of tables.rows) all += JSON.stringify((await db.query(`select * from public.${table_name}`)).rows);
      for (const word of readable) expect(all.includes(word), word).toBe(false);
      const [lists, chunks] = await counts();
      expect(lists).toBeGreaterThan(0);
      expect(chunks).toBeGreaterThan(0);
      await deleteStaleFiles(db, Math.floor(Date.now() / 1000) + 3700);
      expect(await counts()).toEqual([0, 0]);
    } finally {
      await db.close();
    }
  });
});
