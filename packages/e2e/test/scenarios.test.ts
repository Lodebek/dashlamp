/**
 * Both ends at once. One side is the real Claude Code program, started the way an editor
 * extension starts it; the other is a real Chrome on the real web app. In between: the real hook,
 * the real companion and the real API with a throwaway database, all on this machine.
 *
 * "The desk" here is this test answering Claude Code's request to its host, which is what an
 * editor does when the person clicks its dialog. The editor's own window is not part of the test.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e` (it spends model calls and needs Chrome).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sleep, startClaude, until, type ClaudeRun, type HostEvent } from '../src/claude.js';
import { askingSession, type HookCall } from '../src/standin.js';
import { devices, webkit, type Page } from 'playwright-core';
import { pressInConfirmWindow, REAL_WINDOW } from '../src/confirm-window.js';
import type { PhoneConfirmAnswer, PhoneToConfirm } from '../../companion/dist/confirm.js';
import { Daemon } from '../../companion/dist/daemon.js';
import { ensurePipePath } from '../../companion/dist/paths.js';
import { TrustStore } from '../../companion/dist/stores.js';
import { openSession, pick, startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';

const Q1 = 'Use the AskUserQuestion tool to ask me which colour I prefer, with exactly two options, Red and Blue.';
const ONLY = 'After I answer, reply with only the word I chose.';

let s: Stack;
const runs: ClaudeRun[] = [];

function claude(dir: string, prompt: string, opts: { keepOpen?: boolean } = {}): ClaudeRun {
  const r = startClaude(dir, s.home, prompt, opts);
  runs.push(r);
  return r;
}

const asked = (r: ClaudeRun, n = 0, tool?: string): Promise<HostEvent> =>
  until(() => (tool ? r.all('asked').filter((e) => e.tool === tool)[n] : r.find('asked', n)), `Claude to ask its host (#${n + 1}${tool ? `, ${tool}` : ''})`, 120_000);
const withdrawn = (r: ClaudeRun, e: HostEvent): Promise<HostEvent> =>
  until(() => r.all('withdrawn').find((w) => w.id === e.id), 'the desk dialog to be withdrawn', 60_000);
const finished = (r: ClaudeRun, n = 0): Promise<HostEvent> => until(() => r.find('result', n), 'Claude to finish', 120_000);
const needsYou = async (marker: string): Promise<boolean> => {
  await s.page.goto(`${WEB}/app`);
  await s.page.getByRole('heading', { name: 'Queue' }).first().waitFor({ timeout: 30_000 });
  await sleep(1500);
  const region = s.page.locator('section', { has: s.page.getByRole('heading', { name: /Needs you/ }) }).first();
  return (await region.count()) > 0 && (await region.innerText()).includes(marker);
};
/**
 * The answers Claude Code handed the model for its question boxes, in order, read from the tool results
 * ("question"="answer"). This is what was delivered. What the model then writes about it is its own choice of
 * words (it has answered "only the two words I chose" with one of them), so the tests do not read that.
 */
const delivered = (r: ClaudeRun): string[] => r.all('tool_result').flatMap((t) => [...(t.text ?? '').matchAll(/"="([^"]*)"/g)].map((m) => m[1]!));
const chose = (...words: string[]) => words.map((w) => expect.stringMatching(new RegExp(`^${w}`)));
const send = (name: RegExp | string) => s.page.getByRole('button', { name }).first().click();

describe.skipIf(!ON)('desk and queue, both ends real', () => {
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

  it('1. two questions in a row, both answered from the browser', async () => {
    const r = claude(
      s.project('twoq'),
      `TWOQ-A1. ${Q1} After I answer, use AskUserQuestion again to ask whether I want it Light or Dark, with exactly those two options. After I answer, reply with only the two words I chose.`,
    );
    const q1 = await asked(r, 0, 'AskUserQuestion');
    await openSession(s.page, 'TWOQ-A1');
    await pick(s.page, /^Blue/);
    await send(/Sign and send answer/);
    await withdrawn(r, q1);

    const q2 = await asked(r, 1, 'AskUserQuestion');
    // Same page, no reload, nothing to dismiss: the second question has to be answerable as it arrives.
    await pick(s.page, /^Dark/);
    expect(await text(s.page)).toMatch(/Delivered \d{1,2}:\d{2}.*checked on E2E PC/);
    await send(/Sign and send answer/);
    await withdrawn(r, q2);

    await finished(r);
    expect(delivered(r)).toEqual(chose('Blue', 'Dark'));
  });

  it('2. "Something else": a typed answer to a question box', async () => {
    const r = claude(s.project('other'), `OTHER-B2. ${Q1} ${ONLY}`);
    const q = await asked(r, 0, 'AskUserQuestion');
    await openSession(s.page, 'OTHER-B2');
    await pick(s.page, /^Something else/);
    await s.page.getByRole('textbox', { name: 'Your answer' }).fill('Green');
    await send(/Sign and send answer/);
    await withdrawn(r, q);
    await finished(r);
    expect(delivered(r)).toEqual(chose('Green'));
  });

  it('3. a permission prompt allowed from the browser: the tool runs', async () => {
    const dir = s.project('allow');
    const r = claude(dir, 'ALLOW-C3. Use the Write tool to create a file named hello.txt containing the word hi. Do nothing else.');
    const p = await asked(r, 0, 'Write');
    await openSession(s.page, 'ALLOW-C3');
    await until(async () => /Wants to write this file/.test(await text(s.page)), 'the request to show as a file write', 30_000);
    expect(await s.page.getByLabel('The exact command').innerText()).toMatch(/hello\.txt[\s\S]*hi/);
    const allow = s.page.getByRole('button', { name: 'Allow', exact: true });
    await until(() => allow.isEnabled(), 'Allow to be enabled', 30_000);
    await allow.click();
    await withdrawn(r, p);
    await finished(r);
    expect(fs.existsSync(path.join(dir, 'hello.txt'))).toBe(true);
  });

  it('4. a permission prompt denied from the browser: the tool does not run', async () => {
    const dir = s.project('deny');
    const r = claude(dir, 'DENY-D4. Use the Write tool to create a file named nope.txt containing the word hi. If that is refused, stop and say REFUSED.');
    const p = await asked(r, 0, 'Write');
    await openSession(s.page, 'DENY-D4');
    await s.page.getByRole('button', { name: 'Deny', exact: true }).click();
    await withdrawn(r, p);
    await finished(r);
    expect(fs.existsSync(path.join(dir, 'nope.txt'))).toBe(false);
    expect(r.all('tool_result').some((t) => t.isError)).toBe(true);
  });

  it('5. denied with a reason: the agent is told the reason', async () => {
    const dir = s.project('reason');
    const r = claude(dir, 'REASON-E5. Use the Write tool to create a file named one.txt containing the word hi. If that is refused, do not try again: repeat the exact reason you were given.');
    const p = await asked(r, 0, 'Write');
    await openSession(s.page, 'REASON-E5');
    await s.page.getByRole('button', { name: 'Deny with a reason' }).click();
    await s.page.getByLabel('Reason for the agent').fill('Wrong folder, ask me tomorrow (code 7741).');
    await send('Sign and deny');
    await withdrawn(r, p);
    await finished(r);
    expect(fs.existsSync(path.join(dir, 'one.txt'))).toBe(false);
    const heard = [...r.all('tool_result'), ...r.all('said'), ...r.all('result')].map((e) => e.text ?? '').join(' ');
    expect(heard).toMatch(/7741/);
  });

  it('6. a long command: Allow stays off until the whole command has been read', async () => {
    const dir = s.project('long');
    const r = claude(dir, 'LONG-F6. Use the Write tool to create a file named long.txt containing the numbers 1 to 120, one per line. Do nothing else.');
    const p = await asked(r, 0, 'Write');
    await openSession(s.page, 'LONG-F6');
    const allow = s.page.getByRole('button', { name: 'Allow', exact: true });
    await allow.waitFor({ timeout: 30_000 });
    await sleep(1000);
    expect(await allow.isEnabled()).toBe(false);
    expect(await text(s.page)).toMatch(/Read the whole command to allow it/);
    await s.page.getByLabel('The exact command').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await until(() => allow.isEnabled(), 'Allow to turn on after scrolling to the end', 15_000);
    await allow.click();
    await withdrawn(r, p);
    await finished(r);
    expect(fs.existsSync(path.join(dir, 'long.txt'))).toBe(true);
  });

  it('7. the desk answers first while the browser has the question open', async () => {
    const r = claude(s.project('desk'), `DESK-G7. ${Q1} ${ONLY}`);
    const q = await asked(r, 0, 'AskUserQuestion');
    await openSession(s.page, 'DESK-G7');
    await pick(s.page, /^Blue/); // picked, not sent
    const question = (q.input as { questions: { question: string }[] }).questions[0]!.question;
    r.allowAtDesk(q, { [question]: 'Red' });
    await finished(r);
    expect(delivered(r)).toEqual(chose('Red'));
    // The open page has to stop offering an answer, and say why.
    await until(async () => !(await s.page.getByRole('button', { name: /Sign and send answer/ }).isVisible()), 'the open page to stop offering the answer', 30_000);
    expect(await needsYou('DESK-G7')).toBe(false);
  });

  it('8. two sessions waiting at once: each answer goes to its own session', async () => {
    const a = claude(s.project('pair-a'), `PAIRA-H8. ${Q1} ${ONLY}`);
    const b = claude(s.project('pair-b'), `PAIRB-H8. ${Q1} ${ONLY}`);
    const [qa, qb] = await Promise.all([asked(a, 0, 'AskUserQuestion'), asked(b, 0, 'AskUserQuestion')]);
    await until(async () => (await needsYou('PAIRA-H8')) && (await text(s.page)).includes('PAIRB-H8'), 'both sessions under Needs you', 60_000);

    await openSession(s.page, 'PAIRB-H8');
    await pick(s.page, /^Blue/);
    await send(/Sign and send answer/);
    await withdrawn(b, qb);
    expect(a.all('withdrawn')).toHaveLength(0); // the other session is still asking

    await s.page.goto(`${WEB}/app`);
    await openSession(s.page, 'PAIRA-H8');
    await pick(s.page, /^Red/);
    await send(/Sign and send answer/);
    await withdrawn(a, qa);

    await finished(b);
    expect(delivered(b)).toEqual(chose('Blue'));
    await finished(a);
    expect(delivered(a)).toEqual(chose('Red'));
  });

  it('9. "Leave it for when I\'m back": the browser lets go, the desk still answers', async () => {
    const r = claude(s.project('leave'), `LEAVE-I9. ${Q1} ${ONLY}`);
    const q = await asked(r, 0, 'AskUserQuestion');
    await openSession(s.page, 'LEAVE-I9');
    await pick(s.page, /^Blue/);
    await send('More actions');
    await send(/Leave it for when I.m back/);
    // Let go from the phone, the question is still open at the desk: it stays under Needs you, now marked to be answered there.
    await until(async () => (await needsYou('LEAVE-I9')) && /LEAVE-I9[^]*Answer at your desk/.test(await s.page.locator('section', { has: s.page.getByRole('heading', { name: /Needs you/ }) }).first().innerText()), 'the question to be marked Answer at your desk', 60_000);
    expect(r.all('withdrawn')).toHaveLength(0); // the dialog at the desk is still up
    const question = (q.input as { questions: { question: string }[] }).questions[0]!.question;
    r.allowAtDesk(q, { [question]: 'Red' });
    await finished(r);
    expect(delivered(r)).toEqual(chose('Red'));
  });

  it('10. phone-sized screen: a question can be answered with real taps', async () => {
    await s.page.setViewportSize({ width: 390, height: 780 });
    try {
      const r = claude(s.project('phone'), `PHONE-J10. ${Q1} ${ONLY}`);
      const q = await asked(r, 0, 'AskUserQuestion');
      await openSession(s.page, 'PHONE-J10');
      await pick(s.page, /^Blue/);
      const button = s.page.getByRole('button', { name: /Sign and send answer/ });
      const box = await button.boundingBox();
      expect(box && box.y >= 0 && box.y + box.height <= 780).toBeTruthy(); // on screen without scrolling
      await button.click();
      await withdrawn(r, q);
      await finished(r);
      expect(delivered(r)).toEqual(chose('Blue'));
      const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1); // no sideways scrolling
    } finally {
      await s.page.setViewportSize({ width: 1280, height: 900 });
    }
  });

  it('11. a stopped session woken by a typed reply from the browser', async () => {
    const r = claude(s.project('wake'), 'WAKE-K11. Reply with only the word READY.', { keepOpen: true });
    await finished(r, 0);
    await openSession(s.page, 'WAKE-K11');
    await s.page.getByLabel('Your reply').fill('Reply with only the word PONG and the number 5512.');
    await send('Sign and send');
    await until(() => r.all('said').some((e) => /5512/.test(e.text ?? '')), 'the session to wake and answer the typed reply', 90_000);
  });

  it('12. the companion dies mid-question: the desk still works, and after a restart the session is still listed, to be answered at the desk', async () => {
    const r = claude(s.project('crash'), `CRASH-L12. ${Q1} ${ONLY}`);
    const q = await asked(r, 0, 'AskUserQuestion');
    await until(() => needsYou('CRASH-L12'), 'the question to reach the queue', 60_000);
    await s.stopCompanion();
    await sleep(2000);
    const question = (q.input as { questions: { question: string }[] }).questions[0]!.question;
    r.allowAtDesk(q, { [question]: 'Red' });
    await finished(r);
    expect(delivered(r)).toEqual(chose('Red'));
    // Claude Code is still running its closing hooks when its result arrives. If the last of them (SessionEnd) reached
    // the restarted program, it would rightly file the session as finished, and this is about a program that heard nothing.
    await until(() => r.exited, 'Claude Code to exit', 60_000);
    await s.startCompanion();
    // The open question lived only in the old program's memory. The session is remembered as needing the person, so it
    // stays listed under Needs you (never in no list at all), marked as one to answer at the desk.
    try {
      await until(() => needsYou('CRASH-L12'), 'the session to be listed under Needs you after the restart', 90_000);
    } catch (err) {
      throw new Error(`${(err as Error).message}\nSTATUS:\n${s.cli('status')}\nPAGE:\n${(await text(s.page)).slice(0, 600)}\nLOGS:\n${s.logs.filter((l) => /companion|sync|rror/.test(l)).slice(-10).join('')}`);
    }
    await until(async () => {
      await s.page.goto(`${WEB}/app`);
      await sleep(1500);
      return /CRASH-L12[^]*Answer at your desk/.test(await s.page.locator('section', { has: s.page.getByRole('heading', { name: /Needs you/ }) }).first().innerText());
    }, 'the session to be marked Answer at your desk', 90_000);
  });

  it('13. a shell command allowed from the browser: it runs', async () => {
    const dir = s.project('bash');
    const r = claude(dir, 'BASH-M13. Use the Bash tool to run exactly this command and nothing else: echo dashlamp-ok > out.txt');
    const p = await asked(r, 0, 'Bash');
    await openSession(s.page, 'BASH-M13');
    await until(async () => /echo dashlamp-ok/.test(await text(s.page)), 'the command to be shown', 30_000);
    const allow = s.page.getByRole('button', { name: 'Allow', exact: true });
    await until(() => allow.isEnabled(), 'Allow to be enabled', 30_000);
    await allow.click();
    await withdrawn(r, p);
    await finished(r);
    expect(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8')).toMatch(/dashlamp-ok/);
  });

  it('14. a command flagged for a second look: it asks again before signing', async () => {
    const r = claude(s.project('risky'), 'RISKY-N14. Use the Bash tool to run exactly this command and nothing else: echo secret-check-8841 > note.txt');
    const dir14 = r.cwd;
    const p = await asked(r, 0, 'Bash');
    await openSession(s.page, 'RISKY-N14');
    await until(async () => /Take a second look/.test(await text(s.page)), 'the second-look warning', 30_000);
    const allow = s.page.getByRole('button', { name: 'Allow', exact: true });
    await until(() => allow.isEnabled(), 'Allow to be enabled', 30_000);
    await allow.click();
    await sleep(1500);
    expect(r.all('withdrawn')).toHaveLength(0); // one tap is not enough
    await send('Sign and allow');
    await withdrawn(r, p);
    await finished(r);
    expect(fs.readFileSync(path.join(dir14, 'note.txt'), 'utf8')).toMatch(/secret-check-8841/);
  });

  it('15. two permission prompts in a row on one open page: the second starts locked until it is read', async () => {
    const dir = s.project('twop');
    const r = claude(
      dir,
      'TWOP-O15. First use the Write tool to create a.txt containing the word hi. After that succeeds, use the Write tool to create b.txt containing the numbers 1 to 120, one per line. Make the two calls one after the other, never together.',
    );
    const p1 = await asked(r, 0, 'Write');
    await openSession(s.page, 'TWOP-O15');
    const allow = s.page.getByRole('button', { name: 'Allow', exact: true });
    await until(() => allow.isEnabled(), 'Allow to be enabled for the short one', 30_000);
    await allow.click();
    await withdrawn(r, p1);
    const p2 = await asked(r, 1, 'Write');
    await until(async () => /b\.txt/.test(await text(s.page)), 'the second request to show on the same page', 30_000);
    await sleep(1000);
    expect(await allow.isEnabled()).toBe(false);
    await s.page.getByLabel('The exact command').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await until(() => allow.isEnabled(), 'Allow to turn on after scrolling to the end', 15_000);
    await allow.click();
    await withdrawn(r, p2);
    await finished(r);
    expect(fs.existsSync(path.join(dir, 'b.txt'))).toBe(true);
  });

  it('16. one box with two questions: it sends only when both are answered', async () => {
    const r = claude(
      s.project('multi'),
      'MULTI-P16. Use the AskUserQuestion tool once, with two questions in the same call: which colour (exactly two options, Red and Blue) and which size (exactly two options, Small and Large). After I answer, reply with only the two words I chose.',
    );
    const q = await asked(r, 0, 'AskUserQuestion');
    expect((q.input as { questions: unknown[] }).questions).toHaveLength(2);
    await openSession(s.page, 'MULTI-P16');
    await pick(s.page, /^Blue/);
    const button = s.page.getByRole('button', { name: /Sign and send answers/ });
    expect(await button.isEnabled()).toBe(false);
    await pick(s.page, /^Large/);
    await until(() => button.isEnabled(), 'the send button to turn on', 10_000);
    await button.click();
    await withdrawn(r, q);
    await finished(r);
    expect(delivered(r).sort()).toEqual(chose('Blue', 'Large'));
  });

  it('17. a browser with no signing key: it shows the question, cannot answer, and says what to do', async () => {
    const r = claude(s.project('nokey'), `NOKEY-Q17. ${Q1} ${ONLY}`);
    const q = await asked(r, 0, 'AskUserQuestion');
    const other = await s.browser.newContext({ viewport: { width: 1280, height: 900 } });
    try {
      const page = await other.newPage();
      await page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app`)}`);
      await openSession(page, 'NOKEY-Q17');
      await until(async () => /Pair this device/.test(await text(page)), 'the page to say this device is not paired', 30_000);
      expect(await page.getByRole('button', { name: /Sign and send answer/ }).isVisible()).toBe(false);
    } finally {
      await other.close();
    }
    const question = (q.input as { questions: { question: string }[] }).questions[0]!.question;
    r.allowAtDesk(q, { [question]: 'Red' });
    await finished(r);
    expect(delivered(r)).toEqual(chose('Red'));
  });

  it('18. the editor is closed mid-question: the queue lets go of it', async () => {
    const r = claude(s.project('closed'), `CLOSED-R18. ${Q1} ${ONLY}`);
    await asked(r, 0, 'AskUserQuestion');
    await openSession(s.page, 'CLOSED-R18');
    await pick(s.page, /^Blue/);
    r.stop();
    await until(async () => !(await s.page.getByRole('button', { name: /Sign and send answer/ }).isVisible()), 'the open page to stop offering the answer', 60_000);
    expect(await needsYou('CLOSED-R18')).toBe(false);
  });

  it('19. fourteen sessions asking at once: all reach the queue, and each answer goes to its own session', async () => {
    const N = 14;
    const names = Array.from({ length: N }, (_, i) => `LOAD${String(i + 1).padStart(2, '0')}`);
    const started = Date.now();
    const sessions = await Promise.all(names.map((n) => askingSession(s.home, n, `${n}: which option?`, [`${n}-left`, `${n}-right`])));
    const calls: HookCall[] = sessions.map((x) => x.ask);
    try {
      await s.page.goto(`${WEB}/app`);
      await until(async () => ((await text(s.page)).match(/LOAD\d\d: load test session/g)?.length ?? 0) >= N, 'all fourteen to show in the queue', 90_000);
      const allShownMs = Date.now() - started;
      const body = await text(s.page);
      for (const n of names) expect(body).toContain(`${n}: load test session`);
      const region = s.page.locator('section', { has: s.page.getByRole('heading', { name: /Needs you/ }) }).first();
      await until(async () => (await region.innerText()).match(/LOAD\d\d: load test session/g)?.length === N, 'all fourteen under Needs you', 30_000);
      console.log(`[load] 14 sessions under Needs you ${allShownMs} ms after the first hook call`);

      // Answer three of them, out of order, each with its own choice.
      const picks: [number, string][] = [[13, 'right'], [0, 'left'], [6, 'right']];
      for (const [i, side] of picks) {
        const n = names[i]!;
        await s.page.goto(`${WEB}/app`);
        await openSession(s.page, `${n}: load test session`);
        await pick(s.page, new RegExp(`^${n}-${side}`));
        const t0 = Date.now();
        await send(/Sign and send answer/);
        const r = await Promise.race([calls[i]!.done, sleep(60_000).then(() => null)]);
        expect(r, `${n} was not answered within 60 s`).not.toBeNull();
        console.log(`[load] ${n} answered ${Date.now() - t0} ms after the tap`);
        const decision = JSON.parse(r!.out).hookSpecificOutput.decision;
        expect(decision.behavior).toBe('allow');
        expect(Object.values(decision.updatedInput.answers)).toEqual([`${n}-${side}`]);
      }
      // The other eleven are still waiting, untouched.
      const answered = new Set(picks.map(([i]) => i));
      calls.forEach((c, i) => expect(c.finished, `${names[i]} finished=${c.finished}`).toBe(answered.has(i)));
      expect(await needsYou('LOAD02')).toBe(true);
      expect(await needsYou('LOAD14')).toBe(false);
    } finally {
      for (const c of calls) c.kill();
    }
  });

  /** Signs in on a new browser, gives it a signing key, and returns the code that browser shows. */
  const pairNewDevice = async (page: Page): Promise<string> => {
    await page.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/devices`)}`);
    await page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 90_000 });
    await page.getByRole('button', { name: 'Pair this device' }).first().click();
    await page.getByRole('button', { name: 'Create signing key' }).click();
    return until(async () => (await page.locator('body').innerText()).match(/\b[0-9a-f]{4}(?:[ -][0-9a-f]{4}){4}\b/)?.[0], 'the new device to show its code', 30_000);
  };
  const hex = (v: string) => v.replace(/[^0-9a-f]/g, '');
  const pcTrusts = (code: string) =>
    s
      .cli('phones')
      .split('\n')
      .some((l) => hex(l).includes(hex(code)) && /trusted/.test(l) && !/NOT trusted/.test(l));

  /**
   * Scenarios 20 and 21 run twice. Headless (always): the PC program runs inside the test, and a
   * stand-in takes the place of its "Is this device yours?" window. With the real window: only when
   * DASHLAMP_E2E_REAL_WINDOW=1, because it opens on the screen of whoever is at this computer.
   */
  for (const real of [false, true]) {
    const how = real ? "the PC's real window (needs DASHLAMP_E2E_REAL_WINDOW=1)" : "a stand-in for the PC's window";
    describe.skipIf(real && !REAL_WINDOW)(how, () => {
      let daemon: Daemon | null = null;
      const questions: PhoneToConfirm[] = [];
      let reply: PhoneConfirmAnswer = 'yes';

      const startPc = async (): Promise<void> => {
        await s.stopCompanion();
        if (real) return s.startCompanion({ confirmWindow: true });
        questions.length = 0;
        daemon = new Daemon({
          home: s.home,
          pipe: ensurePipePath({ DASHLAMP_HOME: s.home }),
          confirmPhone: async (phone) => (questions.push(phone), reply),
          amberlight: { dirs: [s.amberlightDir] },
        });
        await daemon.start();
        daemon.setAway(true);
      };
      const stopPc = async (): Promise<void> => {
        await daemon?.stop();
        daemon = null;
        await s.stopCompanion();
        await s.startCompanion();
      };
      /** Read from the PC's own file while the program is inside this test: the command line would block it. */
      const trusts = (code: string): boolean =>
        real ? pcTrusts(code) : new TrustStore(s.home).list().some((p) => !p.revoked && hex(p.fingerprint) === hex(code));
      /** The person at the PC reads the code and answers. */
      const answerAtPc = async (code: string, yes: boolean): Promise<void> => {
        if (real) {
          const pressed = pressInConfirmWindow(code, yes ? 'Yes, the codes match' : "No, don't trust it");
          expect(hex(pressed.shown)).toBe(hex(code)); // the PC shows the same code as the phone
          expect(pressed.focused).toBe("No, don't trust it"); // Enter alone never trusts
          return;
        }
        const q = await until(() => questions.find((p) => hex(p.fingerprint) === hex(code)), 'the PC to ask about the new device', 60_000);
        expect(q.name).toBeTruthy();
      };

      if (!real) {
        it('the window it stands in for starts on "No": Enter alone never trusts', () => {
          const built = fs.readFileSync(path.resolve(import.meta.dirname, '../../companion/dist/confirm.js'), 'utf8');
          expect(built).toMatch(/x:Name="No"[^>]*IsDefault="True"/);
          expect(built).not.toMatch(/x:Name="Yes"[^>]*IsDefault="True"/);
          expect(built).toContain("$window.FindName('No').Focus()");
          expect(built).toContain('4 + 32 + 256 + 4096 + 65536'); // the plain box: the second button, No, is the default
        });
      }

      it("20. an iPhone-engine browser (WebKit): paired through the PC's confirm step, then answers with taps", async () => {
        reply = 'yes';
        await startPc();
        const { ask } = await askingSession(s.home, 'IPHONE20', 'IPHONE20: which option?', ['Left', 'Right']);
        const wk = await webkit.launch({ headless: true });
        try {
          const phone = devices['iPhone 15']!;
          const page = await (await wk.newContext({ ...phone })).newPage();
          const code = await pairNewDevice(page);

          // The PC asks on its own screen; the person says Yes there.
          await answerAtPc(code, true);
          await until(() => trusts(code), 'the PC to trust the new device after Yes', 30_000);

          await page.goto(`${WEB}/app`);
          await openSession(page, 'IPHONE20');
          const option = page.getByRole('main').locator('label').filter({ hasText: /^Right/ }).first();
          await option.waitFor({ timeout: 60_000 });
          await option.tap();
          const button = page.getByRole('button', { name: /Sign and send answer/ });
          await until(async () => button.isEnabled(), 'the send button to turn on', 30_000);
          const box = await button.boundingBox();
          expect(box && box.y >= 0 && box.y + box.height <= phone.viewport.height).toBeTruthy(); // on screen without scrolling
          await button.tap();
          const r = await Promise.race([ask.done, sleep(60_000).then(() => null)]);
          expect(r, 'the session was not answered within 60 s').not.toBeNull();
          expect(Object.values(JSON.parse(r!.out).hookSpecificOutput.decision.updatedInput.answers)).toEqual(['Right']);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow).toBeLessThanOrEqual(1); // no sideways scrolling

          // The key must survive a reload: it lives in the browser's own storage, and a lost key means pairing again.
          await page.goto(`${WEB}/app/devices`);
          await page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 30_000 });
          await until(async () => hex(await text(page)).includes(hex(code)), 'the device page to still show this device after a reload', 30_000);
        } finally {
          ask.kill();
          await wk.close().catch(() => {});
          await stopPc();
        }
      });

      it('21. a new browser the person says No to: the PC refuses its answer, and a trusted browser still can', async () => {
        reply = 'no';
        await startPc();
        const { ask } = await askingSession(s.home, 'NOTRUST21', 'NOTRUST21: which option?', ['Left', 'Right']);
        const other = await s.browser.newContext({ viewport: { width: 412, height: 780 } });
        try {
          const page = await other.newPage();
          const code = await pairNewDevice(page);
          await answerAtPc(code, false);
          await sleep(2000);
          expect(trusts(code)).toBe(false);

          await page.goto(`${WEB}/app`);
          await openSession(page, 'NOTRUST21');
          await pick(page, /^Right/);
          await page.getByRole('button', { name: /Sign and send answer/ }).click();
          let seen = '';
          try {
            await until(async () => /not signed by a device your PC trusts/i.test((seen = await text(page))), 'the page to say the PC refused it', 60_000);
          } catch (e) {
            throw new Error(`${(e as Error).message}. The page says: ${seen.slice(-700)}`);
          }
          expect(ask.finished).toBe(false); // nothing reached the session

          await s.page.goto(`${WEB}/app`);
          await openSession(s.page, 'NOTRUST21');
          await pick(s.page, /^Left/);
          await send(/Sign and send answer/);
          const r = await Promise.race([ask.done, sleep(60_000).then(() => null)]);
          expect(r, 'the trusted browser could not answer within 60 s').not.toBeNull();
          expect(Object.values(JSON.parse(r!.out).hookSpecificOutput.decision.updatedInput.answers)).toEqual(['Left']);
        } finally {
          ask.kill();
          await other.close();
          await stopPc();
        }
      });
    });
  }

  it('22. a question waits and nobody touches anything: the database is left alone, and the answer still arrives', async () => {
    // The hosted database is paid for by the hour it is awake and sleeps when nothing asks it
    // anything. With a question open on the PC and its page open in a browser, the only traffic
    // allowed is reads of the cached change counter. The local API answers that route from a cache
    // the way the hosted app does, and counts its database calls (GET /dev/stats).
    const stats = async () => (await (await fetch('http://localhost:3211/dev/stats')).json()) as { db_calls: number; counter_reads: number; counter_cache_fills: number };
    const r = claude(s.project('quiet'), `QUIET-V1. ${Q1} ${ONLY}`);
    const q = await asked(r, 0, 'AskUserQuestion');
    await openSession(s.page, 'QUIET-V1');
    await s.page.getByRole('main').getByRole('radio', { name: /^Blue/ }).first().waitFor({ state: 'attached', timeout: 60_000 });
    await until(() => /through the change counter/.test(s.cli('status')), 'the PC to be watching the change counter', 30_000);
    // Let everything the question caused settle. A page that was just touched says "someone is looking"
    // for half a minute (apps/web/src/lib/presence.ts), which is the one thing allowed to reach the
    // database; "nobody touches anything" starts after that.
    await sleep(40_000);

    const from = s.logs.length;
    const before = await stats();
    await sleep(25_000);
    const after = await stats();
    const other = s.logs
      .slice(from)
      .filter((l) => l.startsWith('[api]') && /\b(GET|POST|PATCH|DELETE) \//.test(l) && !l.includes('/api/v1/mark/') && !l.includes('/dev/stats'));
    expect(other, 'requests other than counter reads while idle').toEqual([]);
    expect(after.db_calls - before.db_calls, 'database calls while idle').toBe(0);
    // The PC and the page each look every 3 seconds.
    expect(after.counter_reads - before.counter_reads).toBeGreaterThanOrEqual(10);

    // And the counter is how the answer gets through: sent from the browser, picked up by the PC.
    await pick(s.page, /^Blue/);
    await send(/Sign and send answer/);
    await withdrawn(r, q);
    await finished(r);
    expect(delivered(r)).toEqual(chose('Blue'));
    expect(s.cli('status')).toMatch(/through the change counter/);
  });

  it('23. the PC is renamed in the browser: Devices, the Queue and a session show the new name at once, then it is named back', async () => {
    // A stand-in session calling the real hook (no model calls), so there is a session header to check.
    const { ask } = await askingSession(s.home, 'RENAME23', 'RENAME23: which option?', ['Left', 'Right']);
    const NEW = 'Workshop PC 23';
    const nav = (name: RegExp) => s.page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).first();
    const pcsOnDevices = () => s.page.getByRole('region', { name: /^PCs/ });
    const openRename = async (current: string) => {
      await s.page.getByRole('button', { name: `Rename ${current}` }).click();
      const dialog = s.page.getByRole('dialog', { name: `Rename ${current}` });
      const field = dialog.getByRole('textbox', { name: 'Name' });
      await field.waitFor({ timeout: 10_000 });
      expect(await field.inputValue()).toBe(current); // starts from the current name
      return { dialog, field, save: dialog.getByRole('button', { name: 'Save' }) };
    };
    try {
      await s.page.goto(`${WEB}/app/devices`);
      await s.page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 30_000 });

      // Save stays off until the name is different, and Escape leaves it as it was.
      let r = await openRename('E2E PC');
      expect(await r.save.isEnabled()).toBe(false);
      await r.field.fill('   ');
      expect(await r.save.isEnabled()).toBe(false);
      await r.field.press('Escape');
      await r.dialog.waitFor({ state: 'hidden', timeout: 10_000 });
      expect(await pcsOnDevices().innerText()).toContain('E2E PC');

      // Rename with the Save button. The page updates by itself: no reload.
      r = await openRename('E2E PC');
      await r.field.fill(`  ${NEW}  `);
      await r.save.click();
      await r.dialog.waitFor({ state: 'hidden', timeout: 30_000 });
      await until(async () => (await pcsOnDevices().innerText()).includes(NEW), 'the Devices page to show the new name', 5_000);
      expect(await pcsOnDevices().innerText()).not.toContain('E2E PC');

      // The Queue, reached inside the app (no page load), shows it on the PC's card.
      await nav(/^Queue/).click();
      await s.page.getByRole('heading', { name: 'Queue' }).first().waitFor({ timeout: 30_000 });
      const pcCard = s.page.getByRole('main').getByRole('listitem').filter({ hasText: NEW, hasNotText: /RENAME23/ }).first();
      await pcCard.waitFor({ timeout: 10_000 });
      expect(await pcCard.innerText()).toMatch(/Online|Not reachable|Checking that it is on|Paired, not connected yet/);
      await until(async () => (await text(s.page)).includes('RENAME23'), 'the stand-in session to reach the queue', 60_000);
      expect(await s.page.getByRole('main').innerText()).not.toContain('E2E PC');

      // And so does the session's header.
      await openSession(s.page, 'RENAME23');
      await until(async () => (await text(s.page)).includes(` · ${NEW} · `), 'the session header to show the new name', 30_000);
      expect(await text(s.page)).not.toContain('E2E PC');

      // Back to "E2E PC" on a phone-sized screen, saving with Enter this time.
      await nav(/^Devices/).click();
      await s.page.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 30_000 });
      await s.page.setViewportSize({ width: 412, height: 780 });
      r = await openRename(NEW);
      const box = await r.save.boundingBox();
      expect(box && box.y >= 0 && box.y + box.height <= 780).toBeTruthy(); // on screen without scrolling
      await r.field.fill('E2E PC');
      await r.field.press('Enter');
      await r.dialog.waitFor({ state: 'hidden', timeout: 30_000 });
      await until(async () => (await pcsOnDevices().innerText()).includes('E2E PC'), 'the Devices page to show the old name again', 5_000);
      expect(await pcsOnDevices().innerText()).not.toContain(NEW);
      const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1); // no sideways scrolling
    } finally {
      ask.kill();
      await s.page.setViewportSize({ width: 1280, height: 900 });
    }
  });

  it('24. an older answer that arrives after a newer one does not put the old queue back on screen', async () => {
    // A page reads its data again whenever something changes, so two reads can overlap, and on a
    // phone the earlier one can easily answer last. Here that order is forced: a read is asked
    // before a second session appears and its answer is held back until after the page has shown
    // that session. The held answer is real and simply older. Taking it would make the new
    // session vanish, and nothing would bring it back until the next change.
    const first = await askingSession(s.home, 'ORDER24A', 'ORDER24A: which option?', ['Left', 'Right']);
    let second: Awaited<ReturnType<typeof askingSession>> | null = null;
    const pattern = '**/api/v1/me/queue';
    try {
      if (!s.page.url().endsWith('/app')) await s.page.goto(`${WEB}/app`);
      await until(async () => (await text(s.page)).includes('ORDER24A'), 'the first session to reach the queue', 60_000);

      let release: () => void = () => {};
      const released = new Promise<void>((r) => (release = r));
      let held = 0;
      await s.page.route(pattern, async (route) => {
        if (held > 0) return route.continue();
        held++;
        const response = await route.fetch(); // answered now, with the queue as it is now
        await released;
        await route.fulfill({ response }).catch(() => {}); // the page may have given up on it by now
      });
      await sleep(1500); // past the moment in which the page reuses an answer it has just had
      await s.page.getByRole('button', { name: 'Refresh now' }).first().click();
      await until(() => held === 1, 'the read that will be held back to start', 10_000);
      await sleep(500); // its answer is in hand, from before the second session exists

      second = await askingSession(s.home, 'ORDER24B', 'ORDER24B: which option?', ['Left', 'Right']);
      // Promptly: the read made because of the change must be a new request, not a share of the
      // held one. (Left to share it, the page only recovers when it gives up on the held request,
      // 20 seconds later.)
      await until(async () => (await text(s.page)).includes('ORDER24B'), 'the second session to show within seconds, by a new read', 12_000);

      release(); // the older answer arrives now
      await sleep(4_000);
      expect(await text(s.page), 'the second session is still on screen').toContain('ORDER24B');
      expect(await text(s.page)).toContain('ORDER24A');
    } finally {
      await s.page.unroute(pattern).catch(() => {});
      first.ask.kill();
      second?.ask.kill();
    }
  });
});
