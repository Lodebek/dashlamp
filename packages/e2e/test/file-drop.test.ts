/**
 * Adding files to a session, both ends real: a real Claude Code session in a scratch folder; a
 * laptop-size browser drags two invented files onto the message box; a phone-size browser adds one
 * with "Add files"; the real companion checks the signature and writes them; a browser the PC does
 * not trust, a tampered piece and a PC that is off all leave the folder as it was; and the database
 * never holds a readable name or byte.
 *
 * Nothing here depends on what the AI says. Three AI turns in the whole file.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/file-drop.test.ts`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright-core';
import { sleep, startClaude, until, type ClaudeRun } from '../src/claude.js';
import { openSession, startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const PRIVATE_MARK = 'ZEBRA-PRIVATE-4417';
const BUDGET = 'zebra-budget.txt';
const PHOTO = 'zebra-photo.bin';
const SKETCH = 'zebra-sketch.csv';
const SHOTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../notes/file-drop-shots');

const files = {
  [BUDGET]: Buffer.from(`invented budget\n${PRIVATE_MARK}\n`),
  // Big enough to travel in several pieces.
  [PHOTO]: crypto.randomBytes(700_000),
  [SKETCH]: Buffer.from(`part,count\ninvented,3\n${PRIVATE_MARK}\n`),
};
const upload = (name: keyof typeof files) => ({ name, mimeType: 'application/octet-stream', buffer: files[name]! });

let s: Stack;
let run: ClaudeRun | null = null;
let dir = '';
let sessionUrl = '';
const extra: BrowserContext[] = [];
/** Everything any browser here sent about added files. */
const sent: string[] = [];

const area = (page: Page) => page.locator('section[aria-labelledby="answer-h"]');
const addButton = (page: Page) => area(page).getByRole('button', { name: /^Add (more )?files$/ });
const sheet = (page: Page) => page.getByRole('dialog');
const status = (page: Page, kind: string) => area(page).locator(`[data-drop-status="${kind}"]`);
const conversation = (page: Page) => page.locator('section[aria-labelledby="conversation-h"]');
const signAndSend = (page: Page) => area(page).getByRole('button', { name: /^(Sign and send|Try again)$/ }).last().click();
const shot = async (page: Page, name: string): Promise<void> => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const inbox = () => path.join(dir, 'dashlamp-inbox');
/** Every file under the inbox except its .gitignore, as paths from the inbox. */
const inInbox = (): string[] =>
  fs.existsSync(inbox())
    ? (fs.readdirSync(inbox(), { recursive: true }) as string[])
        .filter((p) => fs.statSync(path.join(inbox(), p)).isFile() && p !== '.gitignore')
        .sort()
    : [];

function watch(page: Page): void {
  page.on('request', (req) => {
    if (!new URL(req.url()).pathname.includes('/api/v1/me/drops')) return;
    const body = req.postData();
    if (body) sent.push(Buffer.from((JSON.parse(body) as { $b64: string }).$b64, 'base64url').toString('utf8'));
  });
}

/** Another browser on the same account with a key of its own; trusted on the PC when asked. */
async function otherBrowser(options: Parameters<Stack['browser']['newContext']>[0], trust: boolean): Promise<Page> {
  const context = await s.browser.newContext(options);
  extra.push(context);
  const page = await context.newPage();
  watch(page);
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

/** The computer's code, as `dashlamp fingerprint` prints it. */
const pcCode = (): string => s.cli('fingerprint').match(/This computer's code: ([0-9a-f-]+)/)![1]!;

/** Presses Add files, compares the code and says Yes. */
async function confirmCode(page: Page, shotName: string): Promise<void> {
  await until(async () => addButton(page).isEnabled().catch(() => false), 'Add files to be offered', 90_000);
  await addButton(page).click();
  await sheet(page).getByText('Does it match this one?').waitFor({ timeout: 30_000 });
  expect(await sheet(page).locator('[data-pc-code-value]').innerText()).toBe(pcCode());
  await shot(page, shotName);
  await sheet(page).getByRole('button', { name: 'Yes, it matches' }).click();
  await sheet(page).waitFor({ state: 'hidden' });
}

/** Drags files onto the message box, as from the desktop. */
async function dragOn(page: Page, names: (keyof typeof files)[]): Promise<void> {
  const data = await page.evaluateHandle(
    (list) => {
      const dt = new DataTransfer();
      for (const f of list) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name));
      return dt;
    },
    names.map((name) => ({ name, b64: files[name]!.toString('base64') })),
  );
  await area(page).dispatchEvent('dragover', { dataTransfer: data });
  await area(page).dispatchEvent('drop', { dataTransfer: data });
}

async function choose(page: Page, names: (keyof typeof files)[]): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await addButton(page).click();
  await (await chooser).setFiles(names.map(upload));
}

describe.skipIf(!ON)('adding files to a session, both ends real', () => {
  beforeAll(async () => {
    s = await startStack({ databaseOnDisk: true });
    dir = s.project('drop');
    run = startClaude(dir, s.home, 'DROP-F1. Reply with only the word READY. Do not use any tool, now or for anything sent later.', { keepOpen: true });
    await until(() => run!.find('result', 0), 'Claude to finish its first turn', 150_000);
    watch(s.page);
    await openSession(s.page, 'DROP-F1');
    sessionUrl = s.page.url();
  });
  afterAll(async () => {
    run?.stop();
    for (const c of extra) await c.close().catch(() => {});
    await s?.stop();
  });

  it('a laptop-size browser is asked about the code once; No leaves files unavailable, Yes pins', async () => {
    const page = s.page;
    await until(async () => addButton(page).isEnabled().catch(() => false), 'Add files to be offered', 90_000);
    await addButton(page).click();
    await sheet(page).getByText('Does it match this one?').waitFor({ timeout: 30_000 });
    expect(await sheet(page).locator('[data-pc-code-value]').innerText()).toBe(pcCode());
    await shot(page, 'laptop-code-question');
    await sheet(page).getByRole('button', { name: 'No, it is different' }).click();
    await sheet(page).getByText('You said the code of E2E PC did not match').waitFor();
    await page.keyboard.press('Escape');
    // Dragging files on while unconfirmed attaches nothing.
    await dragOn(page, [BUDGET]);
    await sheet(page).getByText('did not match').waitFor();
    expect(await area(page).getByRole('list', { name: 'Files to add' }).count()).toBe(0);
    await sheet(page).getByRole('button', { name: 'Compare again' }).click();
    await sheet(page).getByRole('button', { name: 'Yes, it matches' }).click();
    await sheet(page).waitFor({ state: 'hidden' });
    // The files that were waiting are attached; the question does not come back.
    await area(page).getByRole('list', { name: 'Files to add' }).waitFor();
    await area(page).getByRole('button', { name: `Remove ${BUDGET}` }).click();
    await page.reload();
    await until(async () => addButton(page).isEnabled().catch(() => false), 'Add files after a reload', 90_000);
    const chooser = page.waitForEvent('filechooser');
    await addButton(page).click();
    await chooser;
    expect(await sheet(page).count()).toBe(0);
  });

  it('two dragged files and a note arrive byte for byte, and the session is told', async () => {
    const page = s.page;
    await page.route('**/api/v1/me/drops/*/chunks', async (route) => {
      await sleep(900);
      await route.continue();
    });
    await dragOn(page, [BUDGET, PHOTO]);
    await area(page).getByRole('textbox', { name: 'Note to go with the files' }).fill('ZEBRA-NOTE these are invented. Reply with only the word GOT.');
    await signAndSend(page);
    await until(
      async () => Number(await area(page).locator('progress').nth(1).getAttribute('value').catch(() => 0)) > 0,
      'progress to show for the large file',
      30_000,
    );
    await shot(page, 'laptop-adding-progress');
    await status(page, 'added').waitFor({ timeout: 90_000 });
    expect(await status(page, 'added').innerText()).toMatch(/^Added to .*DROP-F1.* on E2E PC/s);
    await shot(page, 'laptop-added');
    await page.unroute('**/api/v1/me/drops/*/chunks');

    const written = inInbox();
    expect(written.map((p) => path.basename(p))).toEqual([BUDGET, PHOTO].sort());
    for (const p of written) expect(fs.readFileSync(path.join(inbox(), p)).equals(files[path.basename(p) as keyof typeof files]!)).toBe(true);
    expect(fs.readFileSync(path.join(inbox(), '.gitignore'), 'utf8').trim()).toBe('*');

    await until(() => run!.find('result', 1), 'the session to take a turn about the files', 150_000);
    // On the page that is already open: no reload, no reopening.
    await until(
      async () => {
        const t = await conversation(page).innerText();
        return t.includes('Files added to your working folder:') && t.includes(BUDGET) && t.includes('ZEBRA-NOTE');
      },
      'the open conversation to show the session was told',
      90_000,
    );
    await conversation(page).getByText('Files added to your working folder:').last().scrollIntoViewIfNeeded();
    await shot(page, 'laptop-session-told');
  });

  it('a phone-size browser adds a file with "Add files"', async () => {
    const phone = await otherBrowser({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, true);
    await phone.goto(sessionUrl);
    await confirmCode(phone, 'phone-code-question');
    await choose(phone, [SKETCH]);
    await area(phone).getByRole('textbox', { name: 'Note to go with the files' }).fill('Reply with only the word GOT.');
    await shot(phone, 'phone-files-picked');
    await signAndSend(phone);
    await status(phone, 'added').waitFor({ timeout: 90_000 });
    await shot(phone, 'phone-added');
    const written = inInbox();
    expect(written.map((p) => path.basename(p)).sort()).toEqual([BUDGET, PHOTO, SKETCH].sort());
    expect(fs.readFileSync(path.join(inbox(), written.find((p) => p.endsWith(SKETCH))!)).equals(files[SKETCH]!)).toBe(true);
    await until(() => run!.find('result', 2), 'the session to take a turn about the file', 150_000);
    await phone.context().close();
  });

  it('a browser the PC does not trust cannot add, and nothing is written', async () => {
    const before = inInbox();
    const page = await otherBrowser({ viewport: { width: 412, height: 780 } }, false);
    await page.goto(sessionUrl);
    await confirmCode(page, 'untrusted-code-question');
    await choose(page, [SKETCH]);
    await signAndSend(page);
    await status(page, 'refused').waitFor({ timeout: 90_000 });
    expect(await status(page, 'refused').innerText()).toContain('E2E PC does not trust this device');
    await shot(page, 'refused-untrusted');
    expect(inInbox()).toEqual(before);
    await page.context().close();
  });

  it('a piece changed on the way is refused and nothing is written', async () => {
    const before = inInbox();
    const page = s.page;
    await page.goto(sessionUrl);
    await until(async () => addButton(page).isEnabled().catch(() => false), 'Add files', 90_000);
    let changed = 0;
    await page.route('**/api/v1/me/drops/*/chunks', async (route) => {
      const body = JSON.parse(Buffer.from((JSON.parse(route.request().postData()!) as { $b64: string }).$b64, 'base64url').toString('utf8')) as { sealed: { ct: string } };
      const ct = body.sealed.ct;
      body.sealed.ct = `${ct.slice(0, 5)}${ct[5] === 'A' ? 'B' : 'A'}${ct.slice(6)}`;
      changed++;
      await route.continue({ postData: JSON.stringify({ $b64: Buffer.from(JSON.stringify(body)).toString('base64url') }) });
    });
    await dragOn(page, [BUDGET]);
    await signAndSend(page);
    await status(page, 'refused').waitFor({ timeout: 90_000 });
    expect(changed).toBeGreaterThan(0);
    expect(await status(page, 'refused').innerText()).toContain(`"${BUDGET}" did not arrive as it was sent`);
    await shot(page, 'refused-altered');
    await page.unroute('**/api/v1/me/drops/*/chunks');
    expect(inInbox()).toEqual(before);
  });

  it('with the PC off it says so and adds nothing', async () => {
    const before = inInbox();
    const page = s.page;
    await page.reload();
    await until(async () => addButton(page).isEnabled().catch(() => false), 'Add files', 90_000);
    await s.stopCompanion();
    await dragOn(page, [BUDGET]);
    await signAndSend(page);
    await status(page, 'unreachable').waitFor({ timeout: 150_000 });
    expect(await status(page, 'unreachable').innerText()).toBe('E2E PC is not reachable. Nothing was added.');
    await shot(page, 'pc-not-reachable');
    await s.startCompanion();
    await sleep(3000);
    expect(inInbox()).toEqual(before);
  });

  it('the server held nothing readable and keeps no pieces once the PC has answered', async () => {
    const readable = [PRIVATE_MARK, files[BUDGET]!.toString('base64').slice(0, 24), files[PHOTO]!.toString('base64').slice(0, 24)];
    const names = [BUDGET, PHOTO, SKETCH, 'ZEBRA-NOTE'];
    expect(sent.some((b) => b.includes('"sealed"'))).toBe(true);
    for (const word of [...readable, ...names]) expect(sent.filter((b) => b.includes(word)), word).toEqual([]);
    expect(s.logs.join('')).not.toContain(PRIVATE_MARK);

    run?.stop();
    await s.stopCompanion();
    await s.stopApi();
    const { createPgliteDb } = await import('../../server/dist/db/pglite.js');
    const db = await createPgliteDb({ dataDir: s.dataDir! });
    try {
      const rows = async (t: string) => (await db.query(`select * from public.${t}`)).rows;
      expect((await rows('drop_requests')).length).toBeGreaterThan(0);
      expect(await rows('drop_chunks')).toEqual([]);
      const dropText = JSON.stringify(await rows('drop_requests'));
      for (const word of names) expect(dropText.includes(word), word).toBe(false);
      const tables = await db.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public'`);
      let all = '';
      for (const { table_name } of tables.rows) all += JSON.stringify(await rows(table_name));
      for (const word of readable) expect(all.includes(word), word).toBe(false);
    } finally {
      await db.close();
    }
  });
});
