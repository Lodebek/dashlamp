/**
 * How the web app behaves as an app on a phone, both ends real: Back, the row sheet and the one
 * Notifications choice per session, the session page's words, and the install entry. Made-up data,
 * Amberlight-style status files only (no model calls).
 *
 *   npm run e2e -w @dashlamp/e2e -- test/phone-flow.test.ts
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';
import { hookCall, type HookCall } from '../src/standin.js';
import { startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
let s: Stack;
const ids: Record<string, string> = {};
const calls: HookCall[] = [];

const put = (id: string, body: object): void => fs.writeFileSync(path.join(s.amberlightDir, `${id}.json`), JSON.stringify(body));
const claude = (id: string, over: object): object => ({ session: id, project: 'work', projectDir: 'C:\\work\\x', entry: 'cli', pid: process.pid, detail: '', asks: false, question: '', event: 'Stop', ...over });
const rowOf = (title: string) => s.page.locator('li', { has: s.page.locator('a[href^="/app/session/"]', { hasText: title }) }).first();
const note = (m: string): void => {
  console.log(`[phone-flow] ${m}`);
  fs.appendFileSync(path.join(os.tmpdir(), 'phone-flow-notes.txt'), `${m}\n`);
};
const pathOf = (url: string): string => new URL(url).pathname;

describe.skipIf(!ON)('the web app as an app on a phone', () => {
  beforeAll(async () => {
    s = await startStack();
    await s.page.setViewportSize({ width: 390, height: 844 });
    const hours = (h: number): number => Date.now() - Math.round(h * 3600_000);
    const stamp: Record<string, number> = {};
    for (const [key, title, h, over] of [
      ['fresh', 'Nightly benchmark results', 3, { state: 'done', ran: 2700 }],
      ['old', 'Tidy the invoice export', 30, { state: 'done', ran: 300 }],
      ['third', 'Plan the garden beds', 40, { state: 'done', ran: 120 }],
    ] as const) {
      const id = randomUUID();
      ids[key] = id;
      const ts = hours(h);
      stamp[key] = ts;
      put(id, claude(id, { projectDir: `C:\\work\\${key}`, project: key, task: title, since: ts, ts, ...over }));
    }
    fs.writeFileSync(path.join(path.dirname(s.amberlightDir), 'seen.txt'), `${ids['old']} ${stamp['old']}\n${ids['third']} ${stamp['third']}\n`);
    // A question only the PC can answer (Amberlight sees it, DashLamp does not hook it).
    {
      const id = randomUUID();
      ids['desk'] = id;
      const ts = hours(1);
      put(id, claude(id, { projectDir: 'C:\\work\\desk', project: 'desk', state: 'done', asks: true, question: 'Should the new beds go along the north fence?', task: 'Lay out the garden beds at the desk', since: ts, ts }));
    }
    // A session that finished and asks, hooked by DashLamp: answerable here, with the composer.
    {
      const id = randomUUID();
      ids['hooked'] = id;
      const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: 'C:\\work\\hooked' };
      await hookCall(s.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
      await hookCall(s.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: 'HOOKED-1 Review the made-up plan' }).done;
      calls.push(hookCall(s.home, 'Stop', { ...common, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'The plan is ready. Shall I start with the first step?' }, ['--mode', 'rewake']));
    }
    await s.page.goto(`${WEB}/app`);
    await until(async () => (await s.page.locator('a[href^="/app/session/"]').count()) >= 5, 'the sessions to be listed', 90_000);
  });
  afterAll(async () => {
    calls.forEach((c) => c.kill());
    await s?.stop();
  });

  it('Back from a session returns to the Queue', async () => {
    await s.page.goto(`${WEB}/app`);
    await s.page.locator('a[href^="/app/session/"]').filter({ hasText: 'Nightly benchmark' }).first().click();
    await s.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await s.page.goBack();
    await s.page.waitForURL((u) => u.pathname === '/app', { timeout: 15_000 });
    expect(await s.page.locator('a[href^="/app/session/"]').count()).toBeGreaterThanOrEqual(3);
  });


  it('a session opened first (as from a notification) still goes Back to the Queue, not out of the app', async () => {
    const page = await s.context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      await page.goto(`${WEB}/app/session/${ids['fresh']}`);
      await page.getByRole('heading', { name: 'Nightly benchmark results' }).first().waitFor({ timeout: 60_000 });
      await sleep(1500);
      const cdp = await s.context.newCDPSession(page);
      const nav = (await cdp.send('Page.getNavigationHistory')) as { entries: Array<{ url: string }> };
      const trail: string[] = [`[history: ${nav.entries.map((e) => new URL(e.url).pathname).join(' | ')}]`, page.url()];
      await page.goBack();
      await sleep(3000);
      trail.push(page.url());
      await page.waitForURL((u) => u.pathname === '/app', { timeout: 15_000 }).catch((e) => {
        throw new Error(`Back went ${trail.join(' -> ')}: ${(e as Error).message}`);
      });
      expect(pathOf(page.url())).toBe('/app');
      // Settings opened first goes Back to the Queue too.
      await page.goto('about:blank');
      const second = await s.context.newPage();
      try {
        await second.goto(`${WEB}/app/settings`);
        await second.getByRole('heading', { name: 'Settings' }).first().waitFor({ timeout: 60_000 });
        await sleep(1500);
        await second.goBack();
        await second.waitForURL((u) => u.pathname === '/app', { timeout: 15_000 });
      } finally {
        await second.close();
      }
    } finally {
      await page.close();
    }
  });

  it('every row has "More actions": a sheet with Mark read, the Watch / Normal / Quiet choice, and Open; one choice at a time', async () => {
    await s.page.goto(`${WEB}/app`);
    const row = rowOf('Tidy the invoice export');
    await row.waitFor({ timeout: 60_000 });
    // Idle rows have no check, only "More actions"; a New row has both.
    expect(await row.getByRole('button', { name: 'Mark read' }).count()).toBe(0);
    expect(await rowOf('Nightly benchmark').getByRole('button', { name: 'Mark read' }).count()).toBe(1);
    expect(await rowOf('Nightly benchmark').getByRole('button', { name: 'More actions' }).count()).toBe(1);
    // The title keeps at least 60% of the row at 390 px.
    const share = await rowOf('Nightly benchmark').evaluate((li) => {
      const a = li.querySelector('a[href^="/app/session/"]') as HTMLElement;
      // The title's own column: all the row's width except the two trailing buttons.
      return a.parentElement!.parentElement!.getBoundingClientRect().width / li.getBoundingClientRect().width;
    });
    expect(share).toBeGreaterThan(0.6);

    await row.getByRole('button', { name: 'More actions' }).click();
    const sheet = s.page.getByRole('dialog');
    await sheet.waitFor({ timeout: 10_000 });
    expect(await sheet.getByRole('radio').count()).toBe(3);
    expect(await sheet.getByRole('radio', { name: 'Normal' }).isChecked()).toBe(true);
    expect(await sheet.innerText()).toContain('Follows your notification settings.');
    await sheet.getByText('Quiet', { exact: true }).click();
    await until(async () => (await sheet.innerText()).includes('Sends nothing to this phone.'), 'the Quiet words', 10_000);
    expect(await sheet.getByRole('radio', { name: 'Quiet' }).isChecked()).toBe(true);
    // Watch replaces Quiet: never both.
    await sheet.getByText('Watch', { exact: true }).click();
    await until(async () => (await sheet.innerText()).includes('Interrupts you the next time this session finishes or asks. Then returns to Normal.'), 'the Watch words', 10_000);
    expect(await sheet.getByRole('radio', { name: 'Quiet' }).isChecked()).toBe(false);
    expect(await sheet.getByRole('radio', { name: 'Watch' }).isChecked()).toBe(true);
    await sheet.getByRole('button', { name: 'Close' }).click();
    await until(async () => (await row.getByRole('img', { name: 'Watched' }).count()) === 1, 'the eye by the title', 15_000);
    expect(await row.getByRole('img', { name: 'Quiet' }).count()).toBe(0);

    // Quiet on another row shows its own glyph.
    const other = rowOf('Plan the garden beds');
    await other.getByRole('button', { name: 'More actions' }).click();
    await sheet.waitFor({ timeout: 10_000 });
    await sheet.getByText('Quiet', { exact: true }).click();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await until(async () => (await other.getByRole('img', { name: 'Quiet' }).count()) === 1, 'the quiet glyph', 15_000);
  });

  it('Settings lists watched and quiet sessions with the same three-way choice; Normal takes one off the list', async () => {
    await s.page.goto(`${WEB}/app/settings`);
    const card = s.page.getByLabel('Sessions with their own notification setting');
    await card.waitFor({ timeout: 60_000 });
    await until(async () => (await card.innerText()).includes('Tidy the invoice export') && (await card.innerText()).includes('Plan the garden beds'), 'both sessions in the list', 20_000);
    const quiet = card.locator('li', { hasText: 'Plan the garden beds' });
    await quiet.getByText('Normal', { exact: true }).click();
    await until(async () => !(await card.innerText()).includes('Plan the garden beds'), 'the session to leave the list', 15_000);
    expect(await card.innerText()).toContain('Tidy the invoice export');
    // The wording says what a choice does, never what it will not do.
    const page = await text(s.page);
    expect(page).not.toMatch(/Mute this session|Muted sessions|No pushes are muted/);
  });

  /** How much of the screen between the header and the bottom edge the conversation column gets. */
  async function conversationShare(page: typeof s.page): Promise<{ ratio: number; dock: number; scroller: number; area: number }> {
    return page.evaluate(() => {
      const header = document.querySelector('header')!.getBoundingClientRect();
      const scroller = document.querySelector('[data-session-scroll]')!.getBoundingClientRect();
      const dock = document.querySelector('section[aria-labelledby="answer-h"]')?.getBoundingClientRect();
      const area = window.innerHeight - header.bottom;
      return { ratio: scroller.height / area, dock: dock ? dock.height : 0, scroller: scroller.height, area };
    });
  }

  it('on a 412 x 915 phone a question only the PC can answer is one slim line, and the conversation gets at least 75% of the screen', async () => {
    await s.page.setViewportSize({ width: 412, height: 915 });
    await s.page.goto(`${WEB}/app`);
    await s.page.locator('a[href^="/app/session/"]').filter({ hasText: 'Lay out the garden beds at the desk' }).first().click();
    await s.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await s.page.locator('section[aria-labelledby="answer-h"]').getByText('Answer on E2E PC').waitFor({ timeout: 60_000 });
    await sleep(1500);
    const m = await conversationShare(s.page);
    note(`not answerable here: conversation column ${Math.round(m.scroller)} of ${Math.round(m.area)} px (${Math.round(m.ratio * 100)}%), answer area ${Math.round(m.dock)} px`);
    expect(m.ratio).toBeGreaterThanOrEqual(0.75);
    expect(m.dock).toBeLessThanOrEqual(56);
    expect(await s.page.locator('section[aria-labelledby="answer-h"]').getByText('its window was closed').count()).toBe(0);
    // "Why?" holds the explanation.
    await s.page.getByRole('button', { name: 'Why?' }).click();
    const sheet = s.page.getByRole('dialog');
    await sheet.waitFor({ timeout: 10_000 });
    expect(await sheet.innerText()).toContain('Answer on E2E PC');
    expect(await sheet.innerText()).toContain('its window was closed');
    await sheet.getByRole('button', { name: 'Close' }).click();
    await s.page.setViewportSize({ width: 390, height: 844 });
  });

  it('on a 412 x 915 phone a question that can be answered here shows the composer, and the conversation still gets at least 65%', async () => {
    await s.page.setViewportSize({ width: 412, height: 915 });
    await s.page.goto(`${WEB}/app`);
    await s.page.locator('a[href^="/app/session/"]').filter({ hasText: 'HOOKED-1' }).first().click();
    await s.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await s.page.getByRole('textbox').first().waitFor({ timeout: 60_000 });
    await sleep(1500);
    const m = await conversationShare(s.page);
    note(`answerable here: conversation column ${Math.round(m.scroller)} of ${Math.round(m.area)} px (${Math.round(m.ratio * 100)}%), answer area ${Math.round(m.dock)} px`);
    expect(m.ratio).toBeGreaterThanOrEqual(0.65);
    await s.page.setViewportSize({ width: 390, height: 844 });
  });

  it('the session page uses the Queue\'s words and has the same Notifications choice', async () => {
    await s.page.goto(`${WEB}/app`);
    await s.page.locator('a[href^="/app/session/"]').filter({ hasText: 'Nightly benchmark' }).first().click();
    await s.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await until(async () => /Finished 3 h ago · ran 45 min/.test(await text(s.page)), 'the state line', 30_000);
    expect(await text(s.page)).not.toContain('Finished its turn');
    // The choice lives in the header's "..." sheet (with Mark read), not in the page body.
    expect(await s.page.getByRole('radio').count()).toBe(0);
    await s.page.getByRole('button', { name: 'More actions' }).click();
    const sheet = s.page.getByRole('dialog');
    await sheet.waitFor({ timeout: 15_000 });
    expect(await sheet.getByRole('radio').count()).toBe(3);
    expect(await sheet.getByRole('button', { name: 'Mark read' }).count()).toBe(1);
    expect(await sheet.getByRole('link', { name: 'Open' }).count()).toBe(0);
    await sheet.getByText('Watch', { exact: true }).click();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await until(async () => (await s.page.getByRole('img', { name: 'Watched' }).count()) === 1, 'the eye in the header', 15_000);
  });

  it('is installable: a standalone manifest on the Queue with a maskable icon; Settings offers Install and does not claim it is installed', async () => {
    const res = await fetch(`${WEB}/manifest.webmanifest`);
    expect(res.status).toBe(200);
    const m = (await res.json()) as { display: string; start_url: string; name: string; icons: Array<{ sizes: string; purpose?: string; src: string }> };
    expect(m.display).toBe('standalone');
    expect(m.start_url).toBe('/app');
    expect(m.name.length).toBeGreaterThan(0);
    expect(m.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(m.icons.some((i) => i.sizes === '512x512')).toBe(true);
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const i of m.icons.filter((x) => x.src.endsWith('.png'))) expect((await fetch(`${WEB}${i.src}`)).status).toBe(200);
    await s.page.goto(`${WEB}/app/settings`);
    await s.page.getByRole('heading', { name: 'Install on this phone' }).waitFor({ timeout: 60_000 });
    const body = await text(s.page);
    expect(body).toMatch(/Install app|Install on this phone/);
    expect(body).not.toContain('Running as an app');
    // The worker is registered by the app itself, not only after notifications are turned on.
    await until(async () => s.page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/'))), 'the worker to be registered', 30_000);
  });
});
