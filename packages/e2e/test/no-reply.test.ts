/**
 * A session that cannot be answered from the device says the one reason why. The real PC program,
 * the real hook and a real Chrome; all sessions are made up, no model calls.
 *
 *   npm run e2e -w @dashlamp/e2e -- test/no-reply.test.ts
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';
import { askingSession, type HookCall } from '../src/standin.js';
import { openSession, startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const OLD_LIST = /That happens when|it has sat idle/;
let s: Stack;
let ask: HookCall | undefined;

const dock = () => s.page.locator('section[aria-labelledby="answer-h"]');
const flat = async (): Promise<string> => ((await dock().count()) ? (await dock().innerText()).replace(/\s+/g, ' ') : '');

describe.skipIf(!ON)('one true reason a session cannot be answered from here', () => {
  beforeAll(async () => {
    s = await startStack({ apiArgs: ['--clock-control', '--no-push'] });
    const id = randomUUID();
    const ts = Date.now() - 3600_000;
    fs.writeFileSync(
      path.join(s.amberlightDir, `${id}.json`),
      JSON.stringify({ session: id, project: 'work', projectDir: 'C:\\work\\x', entry: 'cli', pid: process.pid, detail: '', asks: true, question: 'Shall I carry on?', task: 'LISTED-ONLY a made-up job', state: 'done', since: ts, ts, event: 'Stop' }),
    );
    ask = (await askingSession(s.home, 'HOOKED', 'Which colour?', ['Red', 'Blue'])).ask;
  });
  afterAll(async () => {
    ask?.kill();
    await s?.stop();
  });

  it('a session only Amberlight sees: "Not connected" on its row, and the one sentence in place of the box', async () => {
    await s.page.goto(`${WEB}/app`);
    const row = s.page.locator('li', { hasText: 'LISTED-ONLY' }).first();
    await until(async () => (await row.count()) === 1 && (await row.innerText()).includes('Not connected'), 'the row to carry the tag', 60_000);
    await openSession(s.page, 'LISTED-ONLY');
    await dock().getByText('Not connected yet').waitFor({ timeout: 60_000 });
    expect(await flat()).toContain(
      "This session is listed because Amberlight on E2E PC can see it, but DashLamp is not connected to it, so it can only be answered at E2E PC. To connect your sessions, run dashlamp setup on E2E PC, then reload this session's window.",
    );
    expect(await s.page.getByRole('textbox').count()).toBe(0);
    expect(await s.page.getByRole('button', { name: 'Why?' }).count()).toBe(0);
    expect(await text(s.page)).not.toMatch(OLD_LIST);
  });

  it('a session whose PC program is stopped says the PC is not reachable, with "Try again"', async () => {
    await s.page.goto(`${WEB}/app`);
    await openSession(s.page, 'HOOKED');
    try {
      await s.page.getByRole('button', { name: /Sign and send/ }).waitFor({ timeout: 60_000 });
    } catch (e) {
      throw new Error(`${(e as Error).message}\nPAGE:\n${(await text(s.page)).slice(0, 900)}\nSTATUS:\n${s.cli('status')}`);
    }
    await s.stopCompanion();
    // Past the ten quiet minutes; the page load then asks the PC to check in, and it does not.
    await fetch('http://localhost:3211/dev/clock?advance=700');
    await s.page.reload();
    await sleep(3000);
    await fetch('http://localhost:3211/dev/clock?advance=60');
    await s.page.reload();
    await until(async () => (await flat()).includes('E2E PC is not reachable right now. It was last seen'), 'the not-reachable sentence', 90_000);
    await dock().getByRole('button', { name: 'Try again' }).click();
    expect(await flat()).toContain('E2E PC is not reachable right now.');
    expect(await text(s.page)).not.toMatch(OLD_LIST);
  });
});
