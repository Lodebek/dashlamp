/**
 * The Antigravity sidecar: the real sidecar code with a stand-in agentapi, the real hook process,
 * the real pipe, a fake cloud and real signatures. No Antigravity is involved.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { replyTextForAgent } from '@dashlamp/core';
import { createSidecar, findAgentapi, parseShim } from '@dashlamp/adapter-antigravity/sidecar.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { runCli } from '../src/commands.js';
import { ANTIGRAVITY_HOOK, cleanupTemps, runHook, sleep, startHarness, tempDir, waitFor, type Harness } from './helpers/harness.js';
import { fakeAgentapi, type FakeAgentapi } from './helpers/fakeAgentapi.js';
import { shown } from './helpers/phone.js';

const APP = 'C:\\Users\\Tester\\.gemini\\antigravity\\brain\\conv-app\\.system_generated\\logs\\transcript.jsonl';
const IDE = APP.replace('\\antigravity\\', '\\antigravity-ide\\');

let h: Harness | null = null;
const timers: NodeJS.Timeout[] = [];
afterEach(async () => {
  for (const t of timers.splice(0)) clearInterval(t);
  await h?.stop();
  h = null;
  cleanupTemps();
});

function stop(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId: 'conv-app',
    workspacePaths: ['C:\\work\\ag-project'],
    cwd: 'C:\\work\\ag-project',
    transcriptPath: APP,
    lastUserInput: 'build it',
    hookEventName: 'Stop',
    terminationReason: 'NO_TOOL_CALL',
    fullyIdle: true,
    ...over,
  };
}

/** A temp folder with a stand-in agentapi and a state folder, for the sidecar by itself. */
function alone(): { home: string; api: FakeAgentapi; put: (conv: string, name: string, text: string) => string; offset: { ms: number }; clock: () => number } {
  const dir = tempDir();
  const home = path.join(dir, 'state');
  fs.mkdirSync(home);
  const offset = { ms: 0 };
  return {
    home,
    api: fakeAgentapi(dir, home),
    offset,
    clock: () => Date.now() + offset.ms,
    put(conv, name, text) {
      const d = path.join(home, 'antigravity-sidecar', 'inbox', conv);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, `${name}.txt`), text);
      return path.join(d, name);
    },
  };
}

describe('the sidecar by itself', () => {
  it('sends each message exactly once, in order, two queued, and not again after its own restart', async () => {
    const a = alone();
    const first = a.put('conv-1', 'aaa', 'first\nline two "quoted" & %PATH% ; $(x)');
    await sleep(20);
    a.put('conv-1', 'bbb', 'second');
    const s = createSidecar({ env: a.api.env, clock: a.clock });
    await s.tick();
    await s.tick();
    await s.tick();
    const again = createSidecar({ env: a.api.env, clock: a.clock });
    await again.tick();
    expect(a.api.sent()).toEqual([
      ['send-message', 'conv-1', 'first\nline two "quoted" & %PATH% ; $(x)'],
      ['send-message', 'conv-1', 'second'],
    ]);
    expect(fs.existsSync(`${first}.txt`) || fs.existsSync(`${first}.sending`)).toBe(false);
  });

  it('a send interrupted by its own death is marked failed, never repeated', async () => {
    const a = alone();
    const base = a.put('conv-1', 'aaa', 'maybe sent');
    fs.renameSync(`${base}.txt`, `${base}.sending`);
    const s = createSidecar({ env: a.api.env, clock: a.clock });
    await s.tick();
    a.offset.ms = 61_000;
    await s.tick();
    expect(fs.existsSync(`${base}.failed`)).toBe(true);
    expect(a.api.sent()).toEqual([]);
  });

  it.each(['fail', 'error'] as const)('a failing agentapi (%s) keeps the message, waits before trying again, and says it is failing', async (mode) => {
    const a = alone();
    const base = a.put('conv-1', 'aaa', 'keep me');
    a.api.mode(mode);
    const codes: string[] = [];
    const s = createSidecar({ env: a.api.env, clock: a.clock, log: (c) => codes.push(c) });
    for (let i = 0; i < 4; i++) await s.tick();
    expect(codes).toEqual(['send_failed']); // one attempt, then it waits
    expect(fs.readFileSync(`${base}.txt`, 'utf8')).toBe('keep me');
    expect(JSON.parse(fs.readFileSync(path.join(a.home, 'antigravity-sidecar', 'alive.json'), 'utf8'))).toMatchObject({ ready: true, failing: true });
    a.api.mode('');
    a.offset.ms = 2500;
    await s.tick();
    expect(a.api.sent()).toEqual([['send-message', 'conv-1', 'keep me']]);
  });

  it('a missing agentapi leaves the message and says it is not ready; it is sent when agentapi appears', async () => {
    const a = alone();
    a.api.remove();
    const base = a.put('conv-1', 'aaa', 'wait for it');
    const codes: string[] = [];
    const s = createSidecar({ env: a.api.env, clock: a.clock, log: (c) => codes.push(c) });
    for (let i = 0; i < 4; i++) await s.tick();
    expect(codes).toEqual([]);
    expect(fs.existsSync(`${base}.txt`)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(a.home, 'antigravity-sidecar', 'alive.json'), 'utf8'))).toMatchObject({ ready: false });
    a.api.install();
    a.offset.ms = 6000;
    await s.tick();
    expect(a.api.sent()).toHaveLength(1);
  });

  it('a hung send is not repeated, and a message ten minutes old is not sent', { timeout: 20_000 }, async () => {
    const a = alone();
    const hung = a.put('conv-1', 'aaa', 'hang');
    a.api.mode('hang');
    const s = createSidecar({ env: a.api.env, clock: a.clock, timeoutMs: 500 });
    await s.tick();
    expect(fs.existsSync(`${hung}.failed`)).toBe(true);
    a.api.mode('');
    const old = a.put('conv-2', 'bbb', 'too old');
    a.offset.ms = 11 * 60_000;
    await s.tick();
    expect(fs.existsSync(`${old}.failed`)).toBe(true);
    expect(a.api.sent()).toEqual([]);
  });

  it('writes nothing on a PC without a DashLamp state folder, and ignores odd folder names', async () => {
    const dir = tempDir();
    const api = fakeAgentapi(dir, path.join(dir, 'absent'));
    await createSidecar({ env: api.env }).tick();
    expect(fs.existsSync(path.join(dir, 'absent'))).toBe(false);
    const a = alone();
    a.put('-rf', 'aaa', 'no');
    await createSidecar({ env: a.api.env }).tick();
    expect(a.api.sent()).toEqual([]);
  });

  it('reads the .bat Antigravity ships and runs nothing it does not understand', () => {
    expect(parseShim('@echo off\r\n"C:\\Users\\x y\\Antigravity\\resources\\bin\\language_server.exe" agentapi %*\r\n')).toEqual({
      file: 'C:\\Users\\x y\\Antigravity\\resources\\bin\\language_server.exe',
      args: ['agentapi'],
    });
    for (const bad of ['node agentapi.js %*', '"C:\\a.exe" agentapi %* & calc', '"%~dp0a.exe" %*', 'call other.bat\r\n"C:\\a.exe" %*', '"a.exe" %*']) {
      expect(parseShim(bad), bad).toBeNull();
    }
    expect(findAgentapi({ PATH: '.' })).toBeNull();
  });
});

/** The PC program with a running sidecar (ticked from the test process). */
async function withSidecar(opts: { away?: boolean; offset?: { ms: number } } = {}): Promise<{ hh: Harness; api: FakeAgentapi }> {
  const offset = opts.offset ?? { ms: 0 };
  const clock = () => Date.now() + offset.ms;
  const hh = (h = await startHarness({ clock }));
  if (opts.away !== false) await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
  const api = fakeAgentapi(tempDir(), hh.home);
  const sidecar = createSidecar({ env: api.env, clock });
  await sidecar.tick();
  timers.push(setInterval(() => void sidecar.tick(), 25));
  return { hh, api };
}

async function reply(hh: Harness, w: Parameters<typeof shown>[0], text: string): Promise<string> {
  const signed = await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(w)) }, 'reply', { text }));
  hh.cloud.postReply(signed);
  return signed.envelope.reply_id;
}

const nextWait = (hh: Harness, after?: string) =>
  waitFor(() => {
    const w = hh.cloudWait('stop');
    return w && w.wait_event_id !== after ? w : null;
  }, 8000, 'an answerable stop');

const ack = (hh: Harness, id: string, result: string) => waitFor(() => hh.cloud.acks.find((a) => a.reply_id === id && a.result === result), 8000, `the ${result} ack`);

describe('the PC program with an Antigravity sidecar', () => {
  it.each([true, false])('does not hold the stop (away: %s), and delivers a verified reply once through the sidecar', async (away) => {
    const { hh, api } = await withSidecar({ away });
    const r = await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(r.ms).toBeLessThan(3000);
    const w = await nextWait(hh);
    const id = await reply(hh, w, 'Now add tests.');
    await ack(hh, id, 'delivered');
    expect(api.sent()).toEqual([['send-message', 'conv-app', replyTextForAgent('Pixel 9', 'Now add tests.')]]);
  });

  it('a second message while it works is kept until it stops; idle again it takes a third', { timeout: 30_000 }, async () => {
    const { hh, api } = await withSidecar();
    await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    const w1 = await nextWait(hh);
    await ack(hh, await reply(hh, w1, 'one'), 'delivered');
    const w2 = await nextWait(hh, w1.wait_event_id);
    const two = await reply(hh, w2, 'two');
    await sleep(400);
    expect(api.sent()).toHaveLength(1);
    await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    await ack(hh, two, 'delivered');
    // Its last stop: idle now, with a new id to sign, and the message goes at once.
    const working = await nextWait(hh, w2.wait_event_id);
    await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    await ack(hh, await reply(hh, await nextWait(hh, working.wait_event_id), 'three'), 'delivered');
    expect(api.sent().map((c) => c[2]!.split('\n').pop())).toEqual(['one', 'two', 'three']);
  });

  it('a send that fails is reported as not delivered, and the next stop is held as before', { timeout: 60_000 }, async () => {
    const offset = { ms: 0 };
    const { hh, api } = await withSidecar({ offset });
    api.mode('fail');
    await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    const first = await nextWait(hh);
    const id = await reply(hh, first, 'hello');
    const inbox = path.join(hh.home, 'antigravity-sidecar', 'alive.json');
    await waitFor(() => fs.readFileSync(inbox, 'utf8').includes('"failing":true'), 8000, 'the failure');
    offset.ms = 31_000;
    await ack(hh, id, 'rejected');
    expect(api.sent()).toEqual([]);
    const held = runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    await waitFor(() => hh.daemon.openWaits().some((w) => w.answerable), 8000, 'a held stop');
    await reply(hh, await nextWait(hh, first.wait_event_id), 'by the old way');
    expect(JSON.parse((await held).stdout)).toMatchObject({ decision: 'continue' });
  });

  it('an IDE or CLI conversation is held as before: the app\'s sidecar is not used for it', async () => {
    const { hh, api } = await withSidecar();
    const held = runHook(ANTIGRAVITY_HOOK, ['Stop'], stop({ transcriptPath: IDE }), hh.pipe);
    await reply(hh, await nextWait(hh), 'go on');
    expect(JSON.parse((await held).stdout)).toMatchObject({ decision: 'continue' });
    expect(api.sent()).toEqual([]);
  });

  it('a heartbeat that has stopped means the stop is held as before', async () => {
    const offset = { ms: 0 };
    const { hh } = await withSidecar({ offset });
    for (const t of timers.splice(0)) clearInterval(t);
    offset.ms = 25_000;
    const held = runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    await reply(hh, await nextWait(hh), 'go on');
    expect(JSON.parse((await held).stdout)).toMatchObject({ decision: 'continue' });
  });

  it('doctor says whether the sidecar is installed, enabled and running', async () => {
    const { hh } = await withSidecar();
    const dir = tempDir();
    const flags = ['--hooks-file', path.join(dir, 'hooks.json'), '--settings-file', path.join(dir, 'settings.json'), '--home', hh.home];
    const out: string[] = [];
    const io = {
      out: (l: string) => void out.push(l),
      err: (l: string) => void out.push(l),
      env: { DASHLAMP_HOME: hh.home },
      oneShot: async () => ({ outcome: 'ok' as const, ms: 1 }),
    };
    const line = async () => {
      out.length = 0;
      await runCli(['doctor', ...flags], io);
      return out.join('\n').split('\n').find((l) => l.includes('Antigravity reply sidecar')) ?? '';
    };
    expect(await line()).toContain('Antigravity reply sidecar');
    expect(await runCli(['install-hooks', '--antigravity', ...flags], io)).toBe(0);
    expect(fs.existsSync(path.join(dir, 'sidecars', 'dashlamp', 'sidecar.json'))).toBe(true);
    await line();
    expect(out.join('\n')).toContain('Installed, enabled and running.');
    expect(await runCli(['uninstall-hooks', '--antigravity', ...flags], io)).toBe(0);
    expect(fs.existsSync(path.join(dir, 'sidecars', 'dashlamp'))).toBe(false);
  });
});
