/**
 * Sessions DashLamp does not hook itself but Amberlight sees, both ends real: a real Claude Code
 * session in a project WITHOUT DashLamp's hooks, a status file like the one Amberlight's own hook
 * writes for it, the real companion reading that file, and a real browser listing the session,
 * reading its conversation, and being told to answer at the desk.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/seen.test.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sleep, startClaude, until, type ClaudeRun } from '../src/claude.js';
import { askingSession } from '../src/standin.js';
import { openSession, startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const WORD = 'PAPAYA-3318';

let s: Stack;
let bare = '';
const runs: ClaudeRun[] = [];

/** Where Claude Code keeps the transcripts of sessions run in `dir`. */
const transcriptsOf = (dir: string): string => path.join(os.homedir(), '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));

const group = async (heading: RegExp): Promise<string> => {
  const region = s.page.locator('section', { has: s.page.getByRole('heading', { name: heading }) }).first();
  return (await region.count()) > 0 ? (await region.innerText()).replace(/\s+/g, ' ') : '';
};

describe.skipIf(!ON)('sessions seen through Amberlight, both ends real', () => {
  beforeAll(async () => {
    s = await startStack();
  });
  afterEach(async () => {
    for (const r of runs.splice(0)) r.stop();
    await sleep(1500);
  });
  afterAll(async () => {
    await s?.stop();
    if (bare) fs.rmSync(bare, { recursive: true, force: true });
  });

  it('a session without the hook, and a browser chat, are listed; the conversation can be read; it says to answer at the desk', async () => {
    // A project with no DashLamp hooks at all: DashLamp only learns of this session from the status file.
    bare = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-seen-'));
    const r = startClaude(bare, s.home, `SEEN-B1. Reply with only the words ${WORD} READY.`);
    runs.push(r);
    await until(() => r.find('result', 0), 'the unhooked session to finish', 120_000);
    expect(s.cli('status')).not.toContain('SEEN-B1');

    const dir = transcriptsOf(bare);
    const file = await until(() => (fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.endsWith('.jsonl')) : undefined), 'the session transcript to exist', 30_000);
    const id = file.replace(/\.jsonl$/, '');
    const now = Date.now();

    // What Amberlight's own hook writes when a turn ends with a question, and what its browser helper writes for a busy tab.
    fs.writeFileSync(
      path.join(s.amberlightDir, `${id}.json`),
      JSON.stringify({ session: id, project: path.basename(bare), projectDir: bare, entry: 'cli', pid: process.pid, state: 'done', asks: true, detail: '', question: 'Shall I carry on with the SEEN-B1 work?', task: 'SEEN-B1 papaya task', since: now, ts: now, event: 'Stop' }),
    );
    fs.writeFileSync(
      path.join(s.amberlightDir, 'browser-4242-77.json'),
      JSON.stringify({ session: 'browser-4242-77', project: 'Claude', projectDir: '', entry: 'browser', pid: process.pid, state: 'working', detail: '', task: 'SEEN-TAB trip planning', since: now, ts: now, tab: 77, win: 1, browser: 'chrome', tabTitle: 'SEEN-TAB trip planning - Claude', seen: false, why: 'stop button' }),
    );

    // Both show up in the Queue: the one that wants an answer under "Needs you", marked as answered at the desk (it cannot be answered from here), the busy tab under "Working".
    await s.page.goto(`${WEB}/app`);
    try {
      await until(async () => (await group(/Needs you/)).includes('SEEN-B1'), 'the seen session to be listed under Needs you', 45_000);
    } catch (err) {
      throw new Error(`${(err as Error).message}\nSTATUS:\n${s.cli('status')}\nPAGE:\n${(await text(s.page)).slice(0, 700)}\nLOGS:\n${s.logs.filter((l) => /companion|rror|invalid|400|422/.test(l)).slice(-12).join('')}`);
    }
    await until(async () => (await group(/Working/)).includes('SEEN-TAB'), 'the browser chat to be listed under Working', 45_000);
    expect(await group(/Needs you/)).toContain('Answer at your desk');
    expect(await group(/Needs you/)).not.toContain('SEEN-TAB');
    expect(await group(/Working/)).toContain('Browser chat');
    expect(await text(s.page)).not.toContain('Waiting at your desk');
    expect(s.cli('status')).toMatch(/seen by Amberlight/i);

    // Opening it: the question, the conversation from the real transcript, and no way to answer from here.
    await openSession(s.page, 'SEEN-B1');
    await until(async () => /Answer on E2E PC/.test(await text(s.page)), 'the page to say it is answered at the PC', 30_000);
    const conversation = s.page.locator('section[aria-labelledby="conversation-h"]');
    await until(async () => ((await conversation.count()) ? (await conversation.innerText()).includes(WORD) : false), 'the conversation of the seen session to be readable', 60_000);
    expect(await conversation.innerText()).toContain('SEEN-B1. Reply with only the words');
    expect(await s.page.getByRole('button', { name: /Sign and send/ }).count()).toBe(0);

    // When Amberlight drops the files, the sessions leave the Queue.
    fs.rmSync(path.join(s.amberlightDir, `${id}.json`));
    fs.rmSync(path.join(s.amberlightDir, 'browser-4242-77.json'));
    await s.page.goto(`${WEB}/app`);
    await until(async () => !(await text(s.page)).includes('SEEN-B1'), 'the seen session to leave the Queue', 90_000);
  });

  it('a session that needs the person but has lost its open question is still listed, to be answered at the desk', async () => {
    // A held question lives only in the PC program's memory. Stop the program, start it again: the session is remembered as
    // needing the person, but there is no open question for it any more.
    const { id, ask } = await askingSession(s.home, 'LOSTWAIT', 'Which colour?', ['Red', 'Blue']);
    try {
      await s.page.goto(`${WEB}/app`);
      await until(async () => (await group(/Needs you/)).includes('LOSTWAIT'), 'the question to reach the Queue', 60_000);
      await s.stopCompanion();
      ask.kill();
      await s.startCompanion();
      await s.page.goto(`${WEB}/app`);
      await until(async () => /LOSTWAIT[^]*Answer at your desk/.test(await group(/Needs you/)), 'the session to stay under Needs you, marked Answer at your desk', 90_000);
      expect(await group(/Needs you/)).toContain('LOSTWAIT');
      expect(id.length).toBeGreaterThan(0);
    } finally {
      ask.kill();
    }
  });
});
