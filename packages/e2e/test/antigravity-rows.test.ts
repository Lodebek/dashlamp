/**
 * The Queue and the session page with Antigravity sessions, at phone width. Antigravity itself is
 * not started: the real hook script is run with the payload its docs describe. Everything else is
 * real and private to the run. Invented sample data only.
 *
 *   npm run e2e -w @dashlamp/e2e -- test/antigravity-rows.test.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { until } from '../src/claude.js';
import { openSession, startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const AG_HOOK = path.join(ROOT, 'packages/adapter-antigravity/hook.mjs');
const CLAUDE_HOOK = path.join(ROOT, 'packages/adapter-claude-code/hook.mjs');
const SHOTS = process.env.DASHLAMP_E2E_SHOTS;

let s: Stack;
const hooks: ChildProcess[] = [];

/** Runs a hook as the tool would; resolves when it ends. */
function hook(script: string, payload: object): { child: ChildProcess; done: Promise<void> } {
  const child = spawn(process.execPath, [script, 'Stop'], {
    env: { ...process.env, DASHLAMP_HOME: s.home, DASHLAMP_PIPE: '', CLAUDE_CODE_SESSION_ATTENDED: '1' },
    windowsHide: true,
  });
  hooks.push(child);
  const done = new Promise<void>((resolve) => child.on('close', () => resolve()));
  child.stdin!.end(JSON.stringify(payload));
  return { child, done };
}

/** A home of the run's own, so the PC program reads only the invented conversation file under it. */
let home: string;

/** A conversation file in the shape observed on a real install, with invented words. */
function transcript(conversationId: string, asked: string, answered: string): string {
  const logs = path.join(home, '.gemini', 'antigravity', 'brain', conversationId, '.system_generated', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const line = (step_index: number, source: string, type: string, content: string) =>
    JSON.stringify({ step_index, source, type, status: 'DONE', created_at: new Date().toISOString(), content });
  const file = path.join(logs, 'transcript.jsonl');
  fs.writeFileSync(file, [line(0, 'USER_EXPLICIT', 'USER_INPUT', asked), line(1, 'MODEL', 'RUN_COMMAND', 'output'), line(2, 'MODEL', 'PLANNER_RESPONSE', answered)].join('\n') + '\n');
  return file;
}

const antigravity = (conversationId: string, lastUserInput: string | undefined, over: object = {}) => ({
  conversationId,
  cwd: 'C:\\work\\bakery-site',
  hookEventName: 'Stop',
  terminationReason: 'NO_TOOL_CALL',
  fullyIdle: true,
  lastUserInput,
  ...over,
});

describe.skipIf(!ON)('Antigravity rows and sessions on a phone', () => {
  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-ag-home-'));
    s = await startStack({ userHome: home });
    await s.page.setViewportSize({ width: 390, height: 844 });
    const file = transcript('ag-1', 'Add an order form to the menu page', 'The order form is on the menu page. It checks the pickup date before sending.');
    await hook(AG_HOOK, antigravity('ag-1', 'Add an order form to the menu page', { transcriptPath: file })).done;
    await hook(AG_HOOK, antigravity('ag-2', 'Fix the opening hours on mobile')).done;
    await hook(AG_HOOK, antigravity('ag-2', 'Now check the holiday hours too')).done;
    await hook(CLAUDE_HOOK, {
      session_id: 'cc-1',
      cwd: 'C:\\work\\bakery-site',
      hook_event_name: 'Stop',
      last_assistant_message: 'The photo gallery now loads in under a second. I resized the large images and added lazy loading.',
    }).done;
    s.cli('sync');
  });

  afterAll(async () => {
    for (const h of hooks) if (h.exitCode === null) h.kill();
    await s?.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('1. the Queue names the tool on every row, and two sessions in one folder have their own titles', async () => {
    await s.page.goto(`${WEB}/app`);
    await s.page.getByText('Fix the opening hours on mobile').first().waitFor({ timeout: 90_000 });
    await s.page.getByText('Add an order form to the menu page').first().waitFor({ timeout: 30_000 });
    const body = await text(s.page);
    expect(body.match(/· E2E PC · Antigravity/g)?.length).toBe(2);
    expect(body).toContain('· E2E PC · Claude Code');
    expect(body).toContain('The photo gallery now loads in under a second.');
    expect(body).toContain('The order form is on the menu page.');
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await s.page.screenshot({ path: path.join(SHOTS, 'queue-phone.png'), fullPage: true });
    }
  });

  it('2. an Antigravity session with two stops shows two turns', async () => {
    await openSession(s.page, 'Fix the opening hours on mobile');
    const turns = s.page.getByRole('list', { name: 'Conversation, oldest first' }).locator(':scope > li');
    await until(async () => (await turns.count()) === 2, 'two turns', 60_000);
    expect(await turns.allInnerTexts()).toEqual([expect.stringContaining('Fix the opening hours'), expect.stringContaining('holiday hours')]);
    if (SHOTS) await s.page.screenshot({ path: path.join(SHOTS, 'session-two-turns.png') });
  });

  it('2b. an Antigravity session with a conversation file shows what was asked and what the agent answered', async () => {
    await s.page.goto(`${WEB}/app`);
    await openSession(s.page, 'Add an order form to the menu page');
    const turns = s.page.getByRole('list', { name: 'Conversation, oldest first' }).locator(':scope > li');
    await until(async () => (await turns.count()) === 2, 'two turns', 60_000);
    expect(await turns.allInnerTexts()).toEqual([expect.stringContaining('Add an order form'), expect.stringContaining('It checks the pickup date')]);
    if (SHOTS) await s.page.screenshot({ path: path.join(SHOTS, 'session-transcript.png') });
  });

  it('3. a conversation the PC cannot provide: within 5 seconds no spinner, a plain line, and the reply box', async () => {
    expect(s.cli('away', 'on')).toMatch(/Away/);
    // No words from the hook and no transcript: there is nothing to read. Held, so it can be answered.
    const held = hook(AG_HOOK, antigravity('ag-3', undefined, { cwd: 'C:\\work\\no-words' }));
    await until(() => /Waiting: 1 answerable/.test(s.cli('status')), 'the stop to be held', 30_000);
    await s.page.goto(`${WEB}/app`);
    const link = s.page.locator('a[href^="/app/session/"]').filter({ hasText: 'no-words' }).first();
    await link.waitFor({ timeout: 60_000 });
    await link.click();
    const opened = Date.now();
    await s.page.getByText('This session has no conversation to show.').waitFor({ timeout: 30_000 });
    const took = Date.now() - opened;
    console.log(`[antigravity rows] no conversation said after ${took} ms`);
    expect(took).toBeLessThan(5000);
    const body = await text(s.page);
    expect(body).not.toContain('for this conversation…');
    expect(body).toContain('no-words');
    expect(body).toContain('Antigravity');
    await s.page.getByLabel('Your reply').waitFor({ timeout: 10_000 });
    if (SHOTS) await s.page.screenshot({ path: path.join(SHOTS, 'session-no-conversation.png') });
    held.child.kill();
  });
});
