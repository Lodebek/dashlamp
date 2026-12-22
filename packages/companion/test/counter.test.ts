/**
 * The PC watching the account's change counter instead of asking the database.
 *
 * What has to hold: a reply still arrives within moments; a PC with nothing to say makes no
 * request that reaches the database; a page asking "is this PC there?" (the server moving the
 * counter) is answered; and when the cached counter is wrong or missing, the PC notices and goes
 * back to asking the database directly, so a broken cache can cost speed but never a reply.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { replyTextForAgent } from '@dashlamp/core';
import { CLAUDE_HOOK, cleanupTemps, runHook, sleep, startHarness, waitFor, type Harness, type HarnessOptions } from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';
import { shown } from './helpers/phone.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

const P = claudePayloads('33333333-3333-4333-8333-333333333333', 'C:\\work\\gamma');
const FAST = { steadyMs: 40, idleMs: 40, setupMs: 40, staleAfterMs: 300, retryMs: 60_000 };

async function start(opts: HarnessOptions = {}): Promise<Harness> {
  h = await startHarness({ counter: true, watch: FAST, ...opts });
  await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
  return h;
}
const status = async (hh: Harness) => (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>;
const sendReply = async (hh: Harness, text: string): Promise<void> => {
  const wait = await waitFor(() => hh.cloudWait('stop'), 8000, 'the wait to reach the cloud');
  hh.cloud.postReply(await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(wait)) }, 'reply', { text })));
};

describe('watching the change counter', () => {
  it('a reply arrives through the counter, and the database is never polled for it', async () => {
    const hh = await start();
    // The counter is only watched from the first tick after the first sync names it. A wait that opens
    // before then is polled for once (the intended fallback), which is not what these two tests are about.
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Red or blue?'), hh.pipe);
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    await waitFor(() => hh.cloudWait('stop'));
    expect((await status(hh)).listening).toBe(true);
    await sendReply(hh, 'blue');
    const r = await hook;
    expect(r.stdout).toBe(JSON.stringify({ decision: 'block', reason: replyTextForAgent('Pixel 9', 'blue') }));
    await waitFor(() => hh.cloud.acks.length === 1, 8000, 'the delivery to be acknowledged');
    expect(hh.cloud.replyPolls).toBe(0);
    expect(hh.cloud.markReads).toBeGreaterThan(0);
  });

  it('with something waiting and nothing happening, the only requests are counter reads', async () => {
    // A heartbeat this short would sync several times in the window below if it still ran.
    const hh = await start({ config: { heartbeat_seconds: 0.1 } });
    // The counter is only watched from the first tick after the first sync names it. A wait that opens
    // before then is polled for once (the intended fallback), which is not what these two tests are about.
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    void runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Red or blue?'), hh.pipe);
    await waitFor(() => hh.cloudWait('stop'));
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    await sleep(300); // let the sync that announced the wait settle
    const syncs = hh.cloud.syncs.length;
    const reads = hh.cloud.markReads;
    await sleep(700);
    expect(hh.cloud.syncs.length).toBe(syncs);
    expect(hh.cloud.replyPolls).toBe(0);
    expect(hh.cloud.markReads).toBeGreaterThan(reads + 5);
  });

  it('without the counter the same wait keeps the heartbeat and the reply poll going (what it replaces)', async () => {
    const hh = await start({ counter: false, config: { heartbeat_seconds: 0.1 } });
    void runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Red or blue?'), hh.pipe);
    await waitFor(() => hh.cloudWait('stop'));
    await sleep(300);
    const syncs = hh.cloud.syncs.length;
    await sleep(700);
    expect(hh.cloud.syncs.length).toBeGreaterThan(syncs + 2);
    expect(hh.cloud.replyPolls).toBeGreaterThan(5);
    expect((await status(hh)).reply_path).toBe('polling');
    expect(hh.cloud.markReads).toBe(0);
  });

  it('the server moving the counter (a page asking "is this PC there?") makes the PC check in', async () => {
    const hh = await start();
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    await sleep(200);
    const syncs = hh.cloud.syncs.length;
    hh.cloud.bump();
    await waitFor(() => hh.cloud.syncs.length === syncs + 1, 4000, 'the PC to check in');
    await sleep(300);
    expect(hh.cloud.syncs.length).toBe(syncs + 1); // once, not in a loop
  });

  it('the PC tells the server the last cached number it read, so a stale cache can be noticed', async () => {
    const hh = await start();
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    await waitFor(() => hh.cloud.markReads > 2);
    hh.cloud.bump();
    await waitFor(() => hh.cloud.seenMarks.includes(hh.cloud.mark), 4000, 'a request naming the counter it read');
  });

  it('a cached counter that stops following: the PC notices, says so, and polls the database again', async () => {
    const hh = await start();
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Red or blue?'), hh.pipe);
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    hh.cloud.cache = 'stuck';
    // The next thing this PC reports moves the real counter past the frozen copy.
    void runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], claudePayloads('44444444-4444-4444-8444-444444444444', 'C:\\work\\delta').stop('Another?'), hh.pipe);
    await waitFor(() => hh.daemon.replyPath === 'polling', 6000, 'the fall back to polling');
    expect((await status(hh)).change_counter_problem).toBe('stale');
    expect((await status(hh)).listening).toBe(true);
    // A reply sent now is invisible to the frozen counter and still arrives.
    await sendReply(hh, 'blue');
    expect((await hook).stdout).toContain('blue');
    expect(hh.cloud.replyPolls).toBeGreaterThan(0);
  });

  it('a server that stops offering the counter: polling again at once', async () => {
    const hh = await start();
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Red or blue?'), hh.pipe);
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    hh.cloud.cache = 'gone';
    await waitFor(() => hh.daemon.replyPath === 'polling', 6000, 'the fall back to polling');
    expect((await status(hh)).change_counter_problem).toBe('no_counter');
    await sendReply(hh, 'dark');
    expect((await hook).stdout).toContain('dark');
  });

  it('the counter route failing does not stop replies for long: a sync still happens when it answers again', async () => {
    const hh = await start();
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Red or blue?'), hh.pipe);
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    await waitFor(() => hh.cloudWait('stop'));
    hh.cloud.mode = 'down';
    await sleep(200);
    hh.cloud.mode = 'ok';
    await sendReply(hh, 'blue');
    expect((await hook).stdout).toContain('blue');
  });

  it('a question that opens after a quiet spell is answered at the quick pace, not after the idle pause', async () => {
    // Found December 20 by the both-ends run: an answer took 23 seconds. The PC had been idle,
    // looking every 30 seconds; a question opened, and the look already scheduled was left where
    // it was. The other tests here use the same pace for idle and busy, so none of them saw it.
    const hh = await start({ watch: { ...FAST, idleMs: 20_000, setupMs: 20_000 } });
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    await sleep(300); // idle now: the next look is 20 seconds away
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Red or blue?'), hh.pipe);
    await waitFor(() => hh.cloudWait('stop'));
    await sleep(300); // let the sync that announced the wait settle, so only the counter can bring the reply
    const sentAt = Date.now();
    await sendReply(hh, 'blue');
    expect((await hook).stdout).toContain('blue');
    expect(Date.now() - sentAt).toBeLessThan(5_000);
  });
});

describe('a person looking at a page', () => {
  const SLOW = { steadyMs: 1500, idleMs: 1500, setupMs: 1500, lookingMs: 40, staleAfterMs: 5000, retryMs: 60_000 };
  const readsIn = async (hh: Harness, ms: number): Promise<number> => {
    const before = hh.cloud.markReads;
    await sleep(ms);
    return hh.cloud.markReads - before;
  };

  it('looks at the counter often while the server says someone is looking, then slows down again', async () => {
    const hh = await start({ watch: SLOW });
    await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
    await sleep(300);
    // Idle: about one look in 1.5 seconds.
    expect(await readsIn(hh, 800)).toBeLessThanOrEqual(2);
    // A page opens: the server says so and moves the counter once.
    hh.cloud.looking = 1.5;
    const syncs = hh.cloud.syncs.length;
    hh.cloud.bump();
    await waitFor(() => hh.cloud.syncs.length > syncs, 4000, 'the PC to hear of it');
    expect(await readsIn(hh, 600)).toBeGreaterThan(8);
    // Nobody renews it: back to the idle pace once the time has passed.
    await sleep(1500);
    expect(await readsIn(hh, 800)).toBeLessThanOrEqual(2);
  });

  it('never believes a "looking" that is not a sensible number', async () => {
    for (const looking of [-5, 'soon', null, Number.NaN]) {
      await h?.stop();
      cleanupTemps();
      const hh = await start({ watch: SLOW });
      await waitFor(() => hh.daemon.replyPath === 'counter', 8000, 'the counter to be watched');
      await sleep(300);
      hh.cloud.looking = looking;
      const syncs = hh.cloud.syncs.length;
      hh.cloud.bump();
      await waitFor(() => hh.cloud.syncs.length > syncs, 4000, 'the PC to hear of it');
      expect(await readsIn(hh, 700)).toBeLessThanOrEqual(2);
    }
  }, 40_000);
});

