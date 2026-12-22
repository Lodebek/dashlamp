/**
 * The conversation on the phone page, both ends real: a real Claude Code session on the paired PC,
 * the real companion reading its transcript and sealing it, the real API relaying it, and a real
 * browser opening it with a key that never leaves that browser.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/conversation.test.ts`.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { sleep, startClaude, until, type ClaudeRun } from '../src/claude.js';
import { openSession, startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const FIRST = 'MANGO-7710';
const SECOND = 'PONG-6623';
const TYPED = `Reply with only the word ${SECOND}.`;

let s: Stack;
const runs: ClaudeRun[] = [];

const conversation = (page: Page) => page.locator('section[aria-labelledby="conversation-h"]');
const said = async (page: Page): Promise<string> => ((await conversation(page).count()) ? (await conversation(page).innerText()).replace(/\s+/g, ' ') : '');

/** Records what the server sent for every conversation read by this page. */
function watchConversationReads(page: Page): string[] {
  const bodies: string[] = [];
  page.on('response', (res) => {
    if (res.request().method() !== 'GET' || !/\/api\/v1\/me\/sessions\/[^/]+\/conversation$/.test(new URL(res.url()).pathname)) return;
    void res
      .text()
      .then((t) => bodies.push(t))
      .catch(() => {});
  });
  return bodies;
}

describe.skipIf(!ON)('the conversation on the phone page, both ends real', () => {
  beforeAll(async () => {
    s = await startStack();
  });
  afterEach(async () => {
    for (const r of runs.splice(0)) r.stop();
    await sleep(1500);
  });
  afterAll(async () => {
    await s?.stop();
  });

  it('a trusted browser reads the conversation, the server relays only sealed text, and an untrusted browser reads nothing', async () => {
    const r = startClaude(s.project('conv'), s.home, `CONV-A1. Reply with only the words ${FIRST} READY.`, { keepOpen: true });
    runs.push(r);
    await until(() => r.find('result', 0), 'Claude to finish its first answer', 120_000);

    const reads = watchConversationReads(s.page);
    await openSession(s.page, 'CONV-A1');
    const sessionUrl = s.page.url();

    // What the person typed and what the agent answered, in the conversation section.
    await until(async () => (await said(s.page)).includes(FIRST), 'the first answer to appear in the conversation', 60_000);
    const first = await said(s.page);
    expect(first).toContain('CONV-A1. Reply with only the words');
    expect(first).toMatch(/You/);

    // The server sent sealed pages, and none of the readable text.
    expect(reads.some((b) => b.includes('"sealed"') && b.includes('"ct"'))).toBe(true);
    for (const b of reads) {
      expect(b).not.toContain(FIRST);
      expect(b).not.toContain('Reply with only the words');
    }

    // A reply typed here wakes the session; both the reply and the new answer then show up.
    await s.page.getByLabel('Your reply').fill(TYPED);
    await s.page.getByRole('button', { name: 'Sign and send' }).first().click();
    await until(() => r.all('said').some((e) => (e.text ?? '').includes(SECOND)), 'the session to wake and answer the typed reply', 90_000);
    await until(async () => (await said(s.page)).includes(SECOND) && (await said(s.page)).includes(TYPED), 'the typed reply and the new answer to appear in the conversation', 90_000);
    const second = await said(s.page);
    // The earlier turns are still there, in order.
    expect(second.indexOf(FIRST)).toBeGreaterThan(-1);
    expect(second.indexOf(FIRST)).toBeLessThan(second.indexOf(TYPED));
    for (const b of reads) expect(b).not.toContain(SECOND);

    // A second browser on the same account makes a key of its own, but the PC never trusts it.
    const other = await s.browser.newContext({ viewport: { width: 412, height: 780 } });
    try {
      const page = await other.newPage();
      await page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/devices`)}`);
      await page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 90_000 });
      await page.getByRole('button', { name: 'Pair this device' }).first().click();
      await page.getByRole('button', { name: 'Create signing key' }).click();
      await until(async () => /\b[0-9a-f]{4}(?:[ -][0-9a-f]{4}){4}\b/.test(await page.locator('body').innerText()), 'the second browser to get its key', 30_000);
      const otherReads = watchConversationReads(page);
      await page.goto(sessionUrl);
      await conversation(page).waitFor({ timeout: 60_000 });
      // It asks, the PC answers for its trusted devices only, and this one is told it cannot read it.
      await until(async () => /did not answer|not confirmed|cannot be read/i.test(await said(page)), 'the second browser to be told it cannot read the conversation', 75_000);
      // The session's title is its first prompt and is not part of the conversation; the section is what counts.
      expect(await said(page)).not.toContain(FIRST);
      expect(await said(page)).not.toContain(SECOND);
      expect(await said(page)).toMatch(/has not confirmed this device/);
      for (const b of otherReads) {
        expect(b).not.toContain(FIRST);
        expect(b).not.toContain(SECOND);
      }
    } finally {
      await other.close();
    }

    // The PC log says a page was sent and never carries the text.
    const log = s.logs.join('');
    expect(log).not.toContain(FIRST);
  });
});
