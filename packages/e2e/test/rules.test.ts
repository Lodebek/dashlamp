/**
 * Rules, both ends real: a rule written on the Rules page of the web app reaches a real Claude
 * Code session on the paired PC (through the companion and the Claude Code hooks), and stops
 * reaching new sessions once it is deleted.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/rules.test.ts`.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sleep, startClaude, until, type ClaudeRun } from '../src/claude.js';
import { startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const WORD = 'PINEAPPLE-7391';
const RULE = `End every answer with the exact word ${WORD}.`;
const PROMPT = 'Say hello in three words.';

let s: Stack;
const runs: ClaudeRun[] = [];

/** Runs one fresh Claude Code session to the end and returns everything it said. */
async function sessionSays(name: string): Promise<string> {
  const r = startClaude(s.project(name), s.home, PROMPT);
  runs.push(r);
  const done = await until(() => r.find('result'), `the ${name} session to finish`, 120_000);
  return [...r.all('said').map((e) => e.text ?? ''), done.text ?? ''].join('\n');
}

describe.skipIf(!ON)('rules, both ends real', () => {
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

  it('a rule written in the browser is added to a new session, and gone after it is deleted', async () => {
    const page = s.page;
    // Saving a rule needs a recent sign-in; the dev sign-in route gives a fresh one.
    await page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/rules`)}`);
    await page.getByRole('heading', { name: 'Rules' }).first().waitFor({ timeout: 90_000 });

    await page.getByRole('button', { name: /Add (your first )?rule/ }).first().click();
    await page.getByRole('textbox', { name: /^Rule/ }).fill(RULE);
    await page.getByRole('dialog').getByRole('button', { name: 'Add rule', exact: true }).click();
    await until(async () => (await text(page)).includes(RULE), 'the rule to be listed on the Rules page', 30_000);

    // The PC picks the rule up from the server.
    await until(() => (s.cli('sync'), true), 'the PC to sync', 30_000);
    await sleep(1500);

    const withRule = await sessionSays('with-rule');
    expect(withRule, `session said: ${withRule}`).toContain(WORD);

    await page.getByRole('button', { name: /^Edit rule:/ }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await until(async () => !(await text(page)).includes(RULE), 'the rule to disappear from the Rules page', 30_000);
    await until(() => (s.cli('sync'), true), 'the PC to sync again', 30_000);
    await sleep(1500);

    const without = await sessionSays('without-rule');
    expect(without, `session said: ${without}`).not.toContain(WORD);
    expect(without.trim().length).toBeGreaterThan(0);
  });
});
