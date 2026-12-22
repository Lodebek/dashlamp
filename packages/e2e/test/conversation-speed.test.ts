/**
 * How long a person waits to read a session's conversation on their phone, at the timings the real
 * program ships with (nothing is shortened: the companion is started exactly as `dashlamp start`
 * starts it).
 *
 * Why this exists. The PC does not sync on a timer; it watches a cheap change counter and syncs when
 * it moves, once every 30 seconds when idle. A page that asked for a conversation then waited up to
 * half a minute with a spinner (seen December 20: 44 seconds). The other conversation test waits up
 * to 60 seconds, so it never noticed.
 *
 * Targets: with the Queue open for ten seconds or more, a session's conversation shows in under 5
 * seconds; opened cold, in under 15. The timeline of each run is printed (times only, never text).
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/conversation-speed.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { sleep, until } from '../src/claude.js';
import { hookCall } from '../src/standin.js';
import { startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const TRIALS = Number(process.env.DASHLAMP_SPEED_TRIALS ?? 1);
/**
 * How long the PC is left alone before a run, so it is back to its idle pace: the server's "someone
 * is looking" lasts 90 seconds after the last page said so, and the PC reads the counter every two
 * seconds until then.
 */
const SETTLE_MS = 100_000;
/** One trial: the quiet time, a page load, and the wait itself. */
const TRIAL_BUDGET_MS = SETTLE_MS + 60_000;

let s: Stack;
let counter = 0;

const line = (o: unknown): string => JSON.stringify(o);

/** A session on the paired PC with a transcript of its own, whose conversation nobody has asked for yet. */
async function makeSession(): Promise<{ marker: string; answer: string }> {
  const n = ++counter;
  const marker = `SPEED-Q${n}`;
  const answer = `ZEBRA-${4400 + n}`;
  const dir = s.project(`speed${n}`);
  const transcript = path.join(dir, 'speed.jsonl');
  fs.writeFileSync(
    transcript,
    [
      line({ type: 'user', timestamp: '2026-12-20T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text: `${marker} please say hello` }] } }),
      line({ type: 'assistant', timestamp: '2026-12-20T10:00:05Z', message: { role: 'assistant', content: [{ type: 'text', text: `Hello. The word is ${answer}.` }] } }),
    ].join('\n') + '\n',
  );
  const common = { session_id: randomUUID(), transcript_path: transcript, cwd: dir };
  await hookCall(s.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
  await hookCall(s.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: `${marker} please say hello` }).done;
  await hookCall(s.home, 'Stop', { ...common, hook_event_name: 'Stop', stop_hook_active: false }).done;
  return { marker, answer };
}

const conversation = (page: Page) => page.locator('section[aria-labelledby="conversation-h"]');
const said = async (page: Page): Promise<string> => ((await conversation(page).count()) ? (await conversation(page).innerText()).replace(/\s+/g, ' ') : '');

/** When the PC's log says each thing happened, in epoch milliseconds. Event names only. */
function pcLog(): { synced: number[]; sent: number[] } {
  const file = path.join(s.home, 'companion.log');
  const out = { synced: [] as number[], sent: [] as number[] };
  if (!fs.existsSync(file)) return out;
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l) continue;
    try {
      const e = JSON.parse(l) as { at: string; event: string };
      const t = Date.parse(e.at);
      if (e.event === 'synced') out.synced.push(t);
      if (e.event === 'conversation_sent') out.sent.push(t);
    } catch {
      /* a partial line */
    }
  }
  return out;
}

/** Runs `open` (which starts the navigation), waits for the conversation, prints the timeline and returns the milliseconds taken. */
async function timed(label: string, page: Page, answer: string, open: () => Promise<void>): Promise<number> {
  let postedAt = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/conversation$/.test(new URL(r.url()).pathname) && postedAt === 0) postedAt = Date.now();
  });
  const t0 = Date.now();
  await open();
  await until(async () => (await said(page)).includes(answer), 'the conversation to appear', 90_000);
  const shown = Date.now();
  const after = pcLog();
  const syncs = after.synced.filter((t) => t >= t0 - 50);
  const sent = after.sent.filter((t) => t >= t0 - 50);
  const rel = (t: number) => (t ? `${((t - t0) / 1000).toFixed(1)}s` : 'never');
  const text = `[timeline ${label}] asked ${rel(postedAt)} | PC synced ${syncs.map(rel).join(', ') || 'never'} | PC sent ${rel(sent[0] ?? 0)} | shown ${rel(shown)}\n`;
  process.stderr.write(text);
  if (process.env.DASHLAMP_TIMELINE_FILE) fs.appendFileSync(process.env.DASHLAMP_TIMELINE_FILE, text);
  return shown - t0;
}

describe.skipIf(!ON)('reading a conversation is fast at the real timings', () => {
  beforeAll(async () => {
    s = await startStack();
  });
  afterAll(async () => {
    await s?.stop();
  });

  it('opening a session with the Queue already open for a while shows the conversation in under 5 seconds', async () => {
    for (let i = 0; i < TRIALS; i++) {
      const { marker, answer } = await makeSession();
      await s.page.goto('about:blank');
      // The PC is left alone, so it is back to its idle pace; the settle time differs a little each time.
      await sleep(SETTLE_MS + i * 7000);
      await s.page.goto(`${WEB}/app`);
      const link = s.page.locator('a[href^="/app/session/"]').filter({ hasText: marker }).first();
      await link.waitFor({ timeout: 60_000 });
      // Someone is looking: the Queue has been open for a while before the tap.
      await sleep(12_000);
      const ms = await timed('warm', s.page, answer, async () => {
        await link.click();
        await s.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
      });
      expect(ms).toBeLessThan(5000);
    }
  }, TRIAL_BUDGET_MS * TRIALS + 30_000);

  it('opening a session cold, as the first thing a page does, shows the conversation in under 15 seconds', async () => {
    for (let i = 0; i < TRIALS; i++) {
      const { marker, answer } = await makeSession();
      // The address of the session, found without leaving a page open on the Queue for long.
      await s.page.goto(`${WEB}/app`);
      const link = s.page.locator('a[href^="/app/session/"]').filter({ hasText: marker }).first();
      await link.waitFor({ timeout: 60_000 });
      const url = new URL((await link.getAttribute('href')) ?? '', WEB).toString();
      await s.page.goto('about:blank');
      await sleep(SETTLE_MS + i * 7000);
      const ms = await timed('cold', s.page, answer, async () => {
        await s.page.goto(url);
      });
      expect(ms).toBeLessThan(15_000);
    }
  }, TRIAL_BUDGET_MS * TRIALS + 30_000);
});
