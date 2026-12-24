/**
 * The standing listener, both ends real: the listener program the installer would set up, the real
 * hook script, the PC program, the API, and a paired browser that signs. No model calls.
 *
 *   npm run e2e -w @dashlamp/e2e -- test/listener.test.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { listenerSourceDir, prepareListener } from '@dashlamp/adapter-claude-code/listener-setup';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { until } from '../src/claude.js';
import { hookCall, type HookCall } from '../src/standin.js';
import { openSession, startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
let s: Stack;
const children: ChildProcess[] = [];
const calls: HookCall[] = [];

interface Made {
  id: string;
  common: { session_id: string; transcript_path: string; cwd: string };
}

/** A session that had one turn and stopped, with the Stop hook as installed today. */
async function idleSession(marker: string): Promise<Made> {
  const id = randomUUID();
  const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: `C:\\work\\${marker.toLowerCase()}` };
  await hookCall(s.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: `${marker} a made-up job` }).done;
  await stop({ id, common }, 'The made-up job is done.');
  return { id, common };
}

const stop = (m: Made, last: string): Promise<unknown> =>
  hookCall(s.home, 'Stop', { ...m.common, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: last }, ['--mode', 'listen']).done;

/** Starts the real listener for a session, as the agent would, and waits for it to register. */
async function arm(m: Made): Promise<{ done: Promise<{ code: number | null; stderr: string }> }> {
  const l = prepareListener({ home: s.home, sourceDir: listenerSourceDir(), platform: process.platform, node: process.execPath, env: process.env });
  const child = spawn(l.command, l.args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: '1' } });
  children.push(child);
  let stderr = '';
  child.stderr!.on('data', (d) => (stderr += String(d)));
  const done = new Promise<{ code: number | null; stderr: string }>((r) => child.on('close', (code) => r({ code, stderr })));
  child.stdin!.end(JSON.stringify({ session_id: m.id }));
  await until(() => fs.existsSync(path.join(s.home, 'listeners', `${m.id}.json`)), 'the listener to register', 20_000);
  return { done };
}

async function send(message: string): Promise<void> {
  const box = s.page.getByRole('textbox', { name: /Your (message|reply)/ });
  await box.waitFor({ timeout: 60_000 });
  await box.fill(message);
  await s.page.getByRole('button', { name: 'Sign and send' }).click();
}

const shows = (words: string): Promise<unknown> => until(async () => (await text(s.page)).includes(words), `the page to say "${words}"`, 60_000);

/** The delivery card, or the line that replaces it once the session offers something new. */
const delivered = (): Promise<unknown> => until(async () => /delivered \d/i.test(await text(s.page)), 'the page to say it was delivered', 60_000);

describe.skipIf(!ON)('a session with a standing listener', () => {
  beforeAll(async () => {
    s = await startStack();
    await s.page.goto(`${WEB}/app`);
  });
  afterAll(async () => {
    children.forEach((c) => c.kill());
    calls.forEach((c) => c.kill());
    await s?.stop();
  });

  it('a message to an idle session that asked nothing reaches it', async () => {
    const m = await idleSession('IDLE-L1');
    const l = await arm(m);
    await s.page.goto(`${WEB}/app`);
    await openSession(s.page, 'IDLE-L1');
    await send('Now write the made-up notes.');
    const got = await l.done;
    expect(got.code).toBe(2);
    expect(got.stderr).toContain('Now write the made-up notes.');
    await delivered();
  });

  it('still reaches a session after the PC program restarts', async () => {
    const m = await idleSession('RESTART-L2');
    const l = await arm(m);
    await s.stopCompanion();
    await s.startCompanion();
    await s.page.goto(`${WEB}/app`);
    await openSession(s.page, 'RESTART-L2');
    await send('Carry on after the restart.');
    expect((await l.done).stderr).toContain('Carry on after the restart.');
    await delivered();
  });

  it('a message to a working session is queued, then delivered when it stops', async () => {
    const m = await idleSession('BUSY-L3');
    const l = await arm(m);
    await hookCall(s.home, 'UserPromptSubmit', { ...m.common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: 'BUSY-L3 a long made-up job' }).done;
    await s.page.goto(`${WEB}/app`);
    await openSession(s.page, 'BUSY-L3');
    await s.page.getByPlaceholder('Send a message (goes when it stops)').waitFor({ timeout: 60_000 });
    await send('When you finish, check the made-up totals.');
    await shows('Queued: sends when it stops');
    let taken = false;
    void l.done.then(() => (taken = true));
    await new Promise((r) => setTimeout(r, 5000));
    expect(taken).toBe(false);
    await stop(m, 'The long job is finished.');
    expect((await l.done).stderr).toContain('check the made-up totals');
    await delivered();
  });

  it('with no listener ever, the one reason is that DashLamp needs updating, and there is no composer', async () => {
    await idleSession('GONE-L4');
    await s.page.goto(`${WEB}/app`);
    await openSession(s.page, 'GONE-L4');
    await s.page.locator('section[aria-labelledby="answer-h"]').getByText('DashLamp on E2E PC needs updating for this session.').waitFor({ timeout: 90_000 });
    expect(await s.page.getByRole('textbox').count()).toBe(0);
    expect(await s.page.getByRole('button', { name: 'Why?' }).count()).toBe(0);
  });

  it('the one-hour Stop hook of an earlier installation still takes an answer', async () => {
    const id = randomUUID();
    const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: 'C:\\work\\old' };
    await hookCall(s.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: 'OLD-L5 a made-up job' }).done;
    const held = hookCall(s.home, 'Stop', { ...common, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Shall I go on?' }, ['--mode', 'rewake']);
    calls.push(held);
    await s.page.goto(`${WEB}/app`);
    await openSession(s.page, 'OLD-L5');
    await send('Yes, go on.');
    expect((await held.done).code).toBe(2);
    await delivered();
  });
});
