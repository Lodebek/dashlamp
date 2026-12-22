// The standing listener, from the PC program's side: registrations become answerable waits, a
// verified reply is written to that slot only, and a spent, foreign or re-armed slot gets nothing.
// Real listener processes (the Node one), real hook script, a stand-in cloud and phone.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uuid, type ReplyPayload, type SignedReply, type WaitSnapshot } from '@dashlamp/core';
import { afterEach, describe, expect, it } from 'vitest';
import { Daemon } from '../src/daemon.js';
import { slotWaitId } from '../src/listeners.js';
import { CLAUDE_HOOK, TEST_CONFIG, cleanupTemps, runHook, sleep, startHarness, waitFor, type Harness } from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';
import { shown } from './helpers/phone.js';

const LISTENER = fileURLToPath(new URL('../../adapter-claude-code/listener/listener.mjs', import.meta.url));
const A_ID = '11111111-1111-4111-8111-111111111111';
const B_ID = '22222222-2222-4222-8222-222222222222';
const A = claudePayloads(A_ID, 'C:\\work\\alpha');
const B = claudePayloads(B_ID, 'C:\\work\\beta');

let h: Harness | null = null;
const children: ChildProcess[] = [];
let second: Daemon | null = null;
afterEach(async () => {
  for (const c of children.splice(0)) c.kill();
  await second?.stop();
  second = null;
  await h?.stop();
  h = null;
  cleanupTemps();
});

interface Listener {
  child: ChildProcess;
  done: Promise<{ code: number | null; stderr: string }>;
  slot: string;
}

const registration = (home: string, id: string): { pid: number; slot: string } | null => {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, 'listeners', `${id}.json`), 'utf8')) as { pid: number; slot: string };
  } catch {
    return null;
  }
};

async function arm(home: string, id: string): Promise<Listener> {
  const child = spawn(process.execPath, [LISTENER, home], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  children.push(child);
  let stderr = '';
  child.stderr!.setEncoding('utf8');
  child.stderr!.on('data', (d: string) => (stderr += d));
  const done = new Promise<{ code: number | null; stderr: string }>((r) => child.on('close', (code) => r({ code, stderr })));
  child.stdin!.end(JSON.stringify({ session_id: id }));
  const reg = await waitFor(() => {
    const r = registration(home, id);
    return r && r.pid === child.pid ? r : null;
  });
  return { child, done, slot: reg.slot };
}

/** A session that had one turn and stopped, as the hooks installed today report it. */
async function idleSession(hh: Harness, p: typeof A): Promise<void> {
  await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], p.prompt('do the thing'), hh.pipe);
  await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'listen'], p.stop('All done.'), hh.pipe);
}

const published = (hh: Harness, slot: string, id = A_ID): Promise<WaitSnapshot> =>
  waitFor(() => hh.cloud.lastSync?.waits.find((w) => w.wait_event_id === slotWaitId(id, slot)));

async function reply(hh: Harness, wait: WaitSnapshot, text: string, over: Partial<{ session_id: string }> = {}): Promise<SignedReply> {
  const to = { pc_device_id: hh.cloud.pcDeviceId, ...(await shown(wait)), ...over };
  const signed = await hh.phone.sign(hh.phone.envelope(to, 'reply', { text } as ReplyPayload));
  hh.cloud.postReply(signed);
  return signed;
}

const ackOf = (hh: Harness, s: SignedReply) => waitFor(() => hh.cloud.acks.find((a) => a.reply_id === s.envelope.reply_id));

describe('a session with a standing listener', { timeout: 40_000 }, () => {
  it('is published as answerable with the slot as its wait, and takes a message although it asked nothing', async () => {
    h = await startHarness();
    await idleSession(h, A);
    const l = await arm(h.home, A_ID);
    const w = await published(h, l.slot);
    expect(w).toMatchObject({ kind: 'stop', answerable: true });
    expect(h.cloud.lastSync!.waits.filter((x) => x.session_id === w.session_id)).toHaveLength(1);
    const text = 'two\nlines, "quotes", é ☃ $(rm -rf x) {"a":1}';
    const sent = await reply(h, w, text);
    const got = await l.done;
    expect(got.code).toBe(2);
    expect(got.stderr).toContain(text);
    expect((await ackOf(h, sent)).result).toBe('delivered');
    expect(registration(h.home, A_ID)).toBeNull();
  });

  it('is found again after the PC program restarts', async () => {
    h = await startHarness();
    await idleSession(h, A);
    const l = await arm(h.home, A_ID);
    await published(h, l.slot);
    await h.daemon.stop();
    h.cloud.syncs.length = 0;
    second = new Daemon({ home: h.home, pipe: h.pipe, tickMs: 20, syncDebounceMs: 5 });
    await second.start();
    const w = await published(h, l.slot);
    const sent = await reply(h, w, 'after the restart');
    expect((await l.done).stderr).toContain('after the restart');
    expect((await ackOf(h, sent)).result).toBe('delivered');
    expect(TEST_CONFIG.poll_interval_seconds).toBeLessThan(1);
  });

  it('gives nothing to the same reply twice, a spent slot, another session, or a slot from before a re-arm', async () => {
    h = await startHarness();
    await idleSession(h, A);
    await idleSession(h, B);
    const a = await arm(h.home, A_ID);
    const b = await arm(h.home, B_ID);
    const wa = await published(h, a.slot);
    const wb = await published(h, b.slot, B_ID);

    // Another session's slot under this session's id.
    const crossed = await reply(h, wb, 'crossed', { session_id: wa.session_id });
    expect(await ackOf(h, crossed)).toMatchObject({ result: 'rejected', reason: 'no_such_wait' });

    const first = await reply(h, wa, 'once');
    expect((await a.done).stderr).toContain('once');
    await ackOf(h, first);
    const again = await arm(h.home, A_ID);
    expect(again.slot).not.toBe(a.slot);

    h.cloud.postReply(first); // the same signed bytes again
    const spent = await reply(h, wa, 'for the slot that is gone');
    expect(await ackOf(h, spent)).toMatchObject({ result: 'rejected', reason: 'no_such_wait' });
    await sleep(1500);
    expect(again.child.exitCode).toBeNull();
    expect(b.child.exitCode).toBeNull();
    expect(fs.existsSync(path.join(h.home, 'inbox', A_ID, `${again.slot}.txt`))).toBe(false);
  });

  it('holds a reply while the session works, keeps only the newest, and delivers it when it stops', async () => {
    h = await startHarness();
    await idleSession(h, A);
    const l = await arm(h.home, A_ID);
    await published(h, l.slot);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('a long job'), h.pipe);
    const w = await waitFor(() => {
      const s = h!.cloud.lastSync;
      return s?.sessions.some((x) => x.status === 'WORKING') ? s.waits.find((x) => x.wait_event_id === slotWaitId(A_ID, l.slot)) : null;
    });
    const older = await reply(h, w, 'the older message');
    await sleep(600);
    const newer = await reply(h, w, 'the newer message');
    expect(await ackOf(h, older)).toMatchObject({ result: 'rejected' });
    await sleep(1500);
    expect(l.child.exitCode).toBeNull();
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'listen'], A.stop('Finished the long job.'), h.pipe);
    const got = await l.done;
    expect(got.stderr).toContain('the newer message');
    expect(got.stderr).not.toContain('the older message');
    expect((await ackOf(h, newer)).result).toBe('delivered');
  });

  it('withdraws a delivery nobody takes within 30 seconds, and publishes nothing for a dead listener', async () => {
    let skew = 0;
    h = await startHarness({ clock: () => Date.now() + skew });
    await idleSession(h, A);
    // A live process that never reads its inbox.
    const slot = 'ab'.repeat(16);
    fs.mkdirSync(path.join(h.home, 'listeners'), { recursive: true });
    fs.writeFileSync(path.join(h.home, 'listeners', `${A_ID}.json`), JSON.stringify({ pid: process.pid, start: '0', slot, at: 0 }));
    const w = await published(h, slot);
    const sent = await reply(h, w, 'nobody home');
    const inbox = path.join(h.home, 'inbox', A_ID, `${slot}.txt`);
    await waitFor(() => fs.existsSync(inbox));
    skew = 31_000;
    expect(await ackOf(h, sent)).toMatchObject({ result: 'rejected' });
    expect(fs.existsSync(inbox)).toBe(false);

    const l = await arm(h.home, B_ID);
    await idleSession(h, B);
    await published(h, l.slot, B_ID);
    l.child.kill();
    await l.done;
    await waitFor(() => !h!.cloud.lastSync!.waits.some((x) => x.wait_event_id === slotWaitId(B_ID, l.slot)));
  });
});

describe('the one-hour Stop hook installed by an earlier version', { timeout: 40_000 }, () => {
  it('still holds, and the phone’s answer comes back through it', async () => {
    h = await startHarness();
    await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'rewake', '--max-wait', '3580'], A.stop('Which one?'), h.pipe);
    const w = await waitFor(() => h!.cloudWait('stop'));
    await reply(h, w, 'the second one');
    const r = await hook;
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('the second one');
  });
});
