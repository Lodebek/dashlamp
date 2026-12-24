/**
 * Starting a session from a phone, both ends real except one part: the program that would open a
 * window on this PC. A stand-in takes its place and runs the real Claude Code the way the rest of
 * this rig does, with no window. The real launcher is never run by tests.
 *
 * A phone-size browser starts a session in a scratch folder and reads the agent's answer on that
 * same screen; a laptop-size browser reads it, answers, and ends it. Ending is done by the real
 * helper against the hidden program the stand-in started. Each attack leaves things as they were.
 *
 * Every folder, name and word here is invented. Two AI turns in the whole file.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/start-session.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import { Daemon, ensurePipePath } from '../../companion/dist/index.js';
import { compileHelper, endPosixTree, helperSource, windowsEnd } from '../../companion/dist/launcher.js';
import { exportPublicJwk, END_PURPOSE, fingerprint, generateSigningKeyPair, signEnd, signStart, START_PURPOSE, type SignedStart, type StartEnvelope } from '../../core/dist/index.js';
import { startClaude, until, type ClaudeRun } from '../src/claude.js';
import { openSession, startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const SHOTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../notes/start-session-shots');
const WORDS = 'START-F1. Reply with only the word READY. Do not use any tools.';

let s: Stack;
let folder = '';
let phone: Page;
let phoneContext: BrowserContext;
let daemon: InstanceType<typeof Daemon> | null = null;
const runs: ClaudeRun[] = [];
const notices: string[] = [];
/** What the PC would have put in its code window. */
const codeWindows: [string, string][] = [];
const sentByPhone: SignedStart[] = [];

interface Signer {
  deviceId: string;
  keys: CryptoKeyPair;
}
let trusted: Signer;
let untrusted: Signer;
let pcId = '';

const shot = async (page: Page, name: string): Promise<void> => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
};

/** A request from the signed-in browser, as anyone holding that sign-in could make it. */
async function api(method: string, route: string, body?: unknown): Promise<{ status: number; body: any }> {
  return s.page.evaluate(
    async ([m, r, b]) => {
      const res = await fetch(r as string, { method: m as string, headers: { 'content-type': 'application/json', 'x-dashlamp-page': '2' }, ...(b ? { body: b as string } : {}) });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    [method, route, body === undefined ? '' : JSON.stringify(body)],
  );
}

/** The stand-in launcher: the real program, started the rig's way, with no window. */
const standIn = {
  unavailable: () => null,
  launch: async (r: { sessionId: string; folder: string; text: string }) => {
    const run = startClaude(r.folder, s.home, r.text, { keepOpen: true, sessionId: r.sessionId });
    runs.push(run);
    return { pid: run.pid ?? null, started: startedAt(run.pid!) };
  },
  end: (pid: number, started: string) => {
    if (process.platform !== 'win32') return endPosixTree(pid, started);
    const helper = compileHelper(s.home, helperSource(), process.env);
    return helper.ok ? windowsEnd(helper.exe, pid, started) : Promise.resolve('failed' as const);
  },
};

/** When a process started, in the units the helper compares. */
const startedAt = (pid: number): string =>
  String(
    (process.platform === 'win32'
      ? spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).StartTime.ToFileTimeUtc()`], { windowsHide: true, encoding: 'utf8' })
      : spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' })
    ).stdout,
  ).trim();

async function startPc(): Promise<void> {
  daemon = new Daemon({ home: s.home, pipe: ensurePipePath({ DASHLAMP_HOME: s.home }), launcher: standIn, showCode: async (device: string, code: string) => (codeWindows.push([device, code]), true), notify: (title: string) => void notices.push(title), amberlight: { dirs: [s.amberlightDir] } });
  await daemon.start();
  daemon.setAway(true);
}
const stopPc = async (): Promise<void> => {
  await daemon?.stop();
  daemon = null;
};

async function signer(name: string, trust: boolean): Promise<Signer> {
  const keys = await generateSigningKeyPair();
  const jwk = await exportPublicJwk(keys.publicKey);
  const res = await api('POST', '/api/v1/me/devices', { name, public_key_jwk: jwk });
  expect(res.status).toBe(201);
  if (trust) {
    const fp = await fingerprint(jwk);
    await until(() => (s.cli('sync'), s.cli('phones').includes(fp)), 'the PC to learn of the new key', 30_000);
    expect(s.cli('trust', fp)).toMatch(/Trusted/);
  }
  return { deviceId: res.body.device.device_id, keys };
}

async function signed(by: Signer, over: Partial<StartEnvelope> = {}): Promise<SignedStart> {
  const now = Math.floor(Date.now() / 1000);
  const folders = JSON.parse(fs.readFileSync(path.join(s.home, 'folders.json'), 'utf8')) as { folders: { id: string }[] };
  return signStart(
    { purpose: START_PURPOSE, v: 1, request_id: randomUUID(), device_id: by.deviceId, pc_device_id: pcId, folder_id: folders.folders[0]!.id, text: 'ATTACK words', issued_at: now, expires_at: now + 240, ...over },
    by.keys.privateKey,
  );
}

/** Sends a start the server accepts, and waits for what the PC says about it. */
async function pcSays(start: SignedStart): Promise<{ status: string; reason: string | null }> {
  expect((await api('POST', '/api/v1/me/starts', start)).status).toBe(201);
  return until(
    async () => {
      const r = await api('GET', `/api/v1/me/starts/${start.start.request_id}`);
      return r.body?.status === 'refused' || r.body?.status === 'started' ? r.body : null;
    },
    'the PC to answer',
    45_000,
  );
}

const sessionsListed = async (): Promise<number> => (await api('GET', '/api/v1/me/queue')).body.sessions.length;
/** Good news is a status; a refusal or an unreachable computer is an alert. */
const status = (title: RegExp) => phone.locator('[role="status"], [role="alert"]').filter({ hasText: title }).first();
const box = () => phone.getByLabel('What should it do?');
/** The words go back in the box for another try. */
async function tryAgain(words = WORDS): Promise<void> {
  await phone.getByRole('button', { name: 'Try again' }).click();
  await box().waitFor();
  expect(await box().inputValue()).toBe(words);
}
/** What the agent has said in the conversation on a page (never the person's own words). */
const agentSaid = async (page: Page): Promise<string[]> =>
  (await page.locator('ol[aria-label="Conversation, oldest first"] > li.min-w-0').allInnerTexts()).map((t) => t.trim());

async function pressStart(words = WORDS): Promise<void> {
  await phone.getByLabel('What should it do?').fill(words);
  await phone.getByRole('button', { name: 'Sign and start' }).click();
}

describe.skipIf(!ON)('a session started from a phone', () => {
  beforeAll(async () => {
    s = await startStack();
    folder = fs.realpathSync.native(s.project('garden-notes'));

    phoneContext = await s.browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    phone = await phoneContext.newPage();
    await phone.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/devices`)}`);
    await phone.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 90_000 });
    await phone.getByRole('button', { name: 'Pair this device' }).first().click();
    await phone.getByRole('button', { name: 'Create signing key' }).click();
    const fp = (await until(async () => (await phone.locator('body').innerText()).match(/\b[0-9a-f]{4}(?:[ -][0-9a-f]{4}){4}\b/)?.[0], 'the phone to get its key', 30_000)).replace(/ /g, '-');
    await until(() => (s.cli('sync'), s.cli('phones').includes(fp)), 'the PC to learn of the phone', 30_000);
    expect(s.cli('trust', fp)).toMatch(/Trusted/);
    phone.on('request', (req) => {
      if (req.method() !== 'POST' || !req.url().endsWith('/api/v1/me/starts')) return;
      const raw = JSON.parse(req.postData() ?? '{}') as { $b64?: string };
      sentByPhone.push(raw.$b64 ? JSON.parse(Buffer.from(raw.$b64, 'base64url').toString('utf8')) : (raw as never));
    });

    trusted = await signer('Attack rig', true);
    untrusted = await signer('Stranger', false);
    pcId = (await api('GET', '/api/v1/me/queue')).body.pcs[0].device_id;
  });

  afterAll(async () => {
    runs.forEach((r) => r.stop());
    await stopPc();
    await phoneContext?.close().catch(() => {});
    await s?.stop();
  });

  it('shows the codes on a computer and not on a phone', async () => {
    await s.page.goto(`${WEB}/app/devices`);
    await s.page.getByText('Point your phone\u2019s camera here').or(s.page.getByText("Point your phone's camera here")).waitFor({ timeout: 60_000 });
    expect(await s.page.locator('[data-qr-address]').innerText()).toBe(`${WEB}/sign-in`);
    await shot(s.page, 'devices-add-a-phone-laptop');
    await s.page.goto(`${WEB}/`);
    await until(async () => (await s.page.locator('[data-qr-address]').count()) === 1, 'the code on the front page', 60_000);
    expect(await s.page.locator('[data-qr-address]').innerText()).toBe(`${WEB}/demo`);
    await shot(s.page, 'front-page-desktop-v2');
    // The two buttons sit side by side, with the code's card to their right.
    const watch = (await s.page.getByRole('link', { name: 'Try the 60-second demo' }).first().boundingBox())!;
    const signIn = (await s.page.getByRole('link', { name: 'Sign in' }).last().boundingBox())!;
    const card = (await s.page.getByText('Try the demo on your phone').boundingBox())!;
    expect(Math.abs(watch.y - signIn.y)).toBeLessThan(4);
    expect(card.x).toBeGreaterThan(signIn.x + signIn.width);
    // The source code stays one click away.
    expect(await s.page.getByRole('link', { name: 'Source code' }).getAttribute('href')).toMatch(/^https:\/\/github\.com\//);
    for (const at of ['/app/devices', '/']) {
      await phone.goto(`${WEB}${at}`);
      await phone.locator('main').first().waitFor();
      await phone.waitForLoadState('networkidle').catch(() => {});
      expect(await phone.locator('[data-qr-address]').count(), at).toBe(0);
      if (at === '/') await shot(phone, 'front-page-phone-v2');
    }
    await s.page.goto(`${WEB}/app`);
  });

  it('offers only what was chosen at the PC, and says so when the PC cannot do it or is away', async () => {
    await phone.goto(`${WEB}/app`);
    await phone.getByRole('link', { name: 'New session' }).first().click();
    await phone.getByText(/No folders from E2E PC yet/).waitFor({ timeout: 60_000 });
    expect(s.cli('folders', 'add', folder)).toMatch(/Added/);
    await phone.getByRole('radio', { name: /garden-notes/ }).waitFor({ timeout: 90_000 });

    // The rig's own companion has no way to open a window: it says so.
    await pressStart();
    await status(/Refused:/).waitFor({ timeout: 60_000 });
    expect(await status(/Refused:/).innerText()).toContain('not set up on this computer yet');
    await tryAgain();

    await s.stopCompanion();
    await pressStart();
    await status(/Sent to E2E PC/).waitFor({ timeout: 30_000 });
    await shot(phone, 'status-sent');
    await status(/E2E PC is not reachable\. Nothing was started\./).waitFor({ timeout: 60_000 });
    await shot(phone, 'status-not-reachable');
    await tryAgain();
    expect(await sessionsListed()).toBe(0);
    await startPc();
  });

  it('every attack leaves no session and shows its reason', async () => {
    const good = await signed(trusted);
    const post = async (body: unknown) => {
      const r = await api('POST', '/api/v1/me/starts', body);
      return [r.status, r.body?.errorCode];
    };
    const now = Math.floor(Date.now() / 1000);
    expect(await post({ ...good, start: { ...good.start, text: 'Changed on the way.' } })).toEqual([403, 'bad_signature']);
    expect(await post(await signed(trusted, { issued_at: now - 900, expires_at: now - 600 }))).toEqual([422, 'expired']);
    expect(await post(await signed(trusted, { pc_device_id: randomUUID() }))).toEqual([404, 'pc_not_found']);
    expect(await post({ envelope: good.start, signature: good.signature })).toEqual([400, 'unknown_field']);
    expect(await pcSays(await signed(untrusted))).toMatchObject({ status: 'refused', reason: 'unknown_device' });
    expect(await pcSays(await signed(trusted, { folder_id: randomUUID() }))).toMatchObject({ status: 'refused', reason: 'unknown_folder' });

    // The offered folder has been moved away: the name on the phone is the same, the folder is not.
    await phone.reload();
    await phone.getByRole('radio', { name: /garden-notes/ }).waitFor({ timeout: 60_000 });
    fs.renameSync(folder, `${folder}-moved`);
    try {
      await pressStart();
      await status(/Refused:/).waitFor({ timeout: 60_000 });
      expect(await status(/Refused:/).innerText()).toContain('That folder has moved');
      await shot(phone, 'refused-with-try-again-phone');
      await tryAgain();
    } finally {
      fs.renameSync(`${folder}-moved`, folder);
    }
    expect(runs).toHaveLength(0);
    expect(await sessionsListed()).toBe(0);
  });

  it('becomes the conversation on the phone, and is read and answered on a laptop', async () => {
    await phone.reload();
    await phone.getByRole('radio', { name: /garden-notes/ }).waitFor({ timeout: 60_000 });
    await phone.getByLabel('What should it do?').fill(WORDS);
    await shot(phone, 'new-session-phone');
    await phone.getByRole('button', { name: 'Sign and start' }).click();
    // No click from here on: the screen itself becomes the session and shows the answer.
    await phone.waitForURL(/\/app\/session\//, { timeout: 60_000 });
    await until(async () => (await agentSaid(phone)).some((t) => t.startsWith('READY')), "the agent's answer on the same screen", 150_000);
    expect(await phone.getByText('Open the session').count()).toBe(0);
    expect(await phone.getByText('Started on E2E PC').count()).toBe(0);
    await shot(phone, 'started-becomes-conversation-phone');
    const address = phone.url();
    await phone.reload();
    await until(async () => (await agentSaid(phone)).length > 0, 'the session still there after a reload', 90_000);
    expect(phone.url()).toBe(address);
    // Back goes to the Queue, not to the form.
    await phone.goBack();
    await phone.waitForURL(/\/app$/, { timeout: 30_000 });
    await phone.goForward();
    await phone.waitForURL(address, { timeout: 30_000 });
    expect(runs).toHaveLength(1);
    expect(notices).toEqual([expect.stringMatching(/^DashLamp: started from /)]);
    const run = runs[0]!;
    await until(() => run.all('result').length >= 1, 'the new session to finish its first turn', 150_000);

    await openSession(s.page, 'START-F1');
    const conversation = s.page.locator('section[aria-labelledby="conversation-h"]');
    await until(async () => (await conversation.innerText()).includes('START-F1'), 'the words to be shown in the conversation', 90_000);
    expect(await conversation.innerText()).not.toContain('signed on that device');

    await s.page.getByLabel('Your reply').fill('START-F2. Reply with only the word DONE.');
    await s.page.getByRole('button', { name: 'Sign and send' }).first().click();
    await until(() => run.all('result').length >= 2, 'the reply to reach the session', 120_000);
    await until(async () => (await conversation.innerText()).includes('START-F2'), 'the reply to appear in the conversation', 90_000);
    expect(await sessionsListed()).toBe(1);
  });

  it('has the PC show its code in a window, and says where to look', async () => {
    await phone.goto(`${WEB}/app/devices`);
    // Nothing is asked of the PC until the person taps.
    const compare = phone.getByRole('button', { name: 'Compare codes with E2E PC' });
    await compare.waitFor({ timeout: 90_000 });
    const before = codeWindows.length;
    await compare.click();
    await phone.getByText('Look at E2E PC. A window there is showing its code.').waitFor({ timeout: 90_000 });
    const onPhone = await phone.locator('[data-pc-code-value]').innerText();
    // The PC was asked to show the very code on the phone, once for this tap.
    await until(() => codeWindows.length > before, 'the code window', 30_000);
    expect(codeWindows.at(-1)![1]).toBe(onPhone.trim());
    expect(codeWindows).toHaveLength(before + 1);
    await phone.reload();
    await compare.waitFor({ timeout: 90_000 });
    expect(codeWindows).toHaveLength(before + 1);
    await compare.click();
    await phone.getByText('Look at E2E PC. A window there is showing its code.').waitFor({ timeout: 90_000 });
    expect(codeWindows).toHaveLength(before + 1);
    // What the phone's screen holds, with the question in the middle of it.
    await phone.locator('[data-pc-code]').evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await phone.screenshot({ path: path.join(SHOTS, 'code-question-v2-phone.png') });
  });

  it('is ended from the laptop, and only by a trusted device', async () => {
    const run = runs[0]!;
    const sessionId = (await api('GET', '/api/v1/me/queue')).body.sessions[0].session_id as string;
    const endBy = async (by: Signer, session = sessionId) => {
      const now = Math.floor(Date.now() / 1000);
      return signEnd({ purpose: END_PURPOSE, v: 1, request_id: randomUUID(), device_id: by.deviceId, pc_device_id: pcId, session_id: session, issued_at: now, expires_at: now + 240 }, by.keys.privateKey);
    };
    const says = async (request: Awaited<ReturnType<typeof endBy>>) => {
      expect((await api('POST', '/api/v1/me/asks', request)).status).toBe(201);
      return until(
        async () => {
          const r = await api('GET', `/api/v1/me/asks/${request.end.request_id}`);
          return r.body?.status === 'refused' || r.body?.status === 'done' ? r.body : null;
        },
        'the PC to answer',
        45_000,
      );
    };
    const good = await endBy(trusted);
    expect((await api('POST', '/api/v1/me/asks', { ...good, end: { ...good.end, session_id: randomUUID() } })).status).toBe(403);
    expect(await says(await endBy(untrusted))).toMatchObject({ status: 'refused', reason: 'unknown_device' });
    expect(await says(await endBy(trusted, randomUUID()))).toMatchObject({ status: 'refused', reason: 'not_ours' });
    expect(run.exited).toBe(false);

    // The question, as the phone puts it; "Keep it open" changes nothing.
    await phone.goto(`${WEB}/app/session/${sessionId}`);
    await phone.getByRole('button', { name: 'More actions' }).click();
    await phone.getByRole('button', { name: 'End this session' }).click();
    await phone.getByText('This closes the session\u2019s window on E2E PC.').or(phone.getByText("This closes the session's window on E2E PC.")).waitFor();
    await phone.waitForTimeout(800); // the sheet slides in
    await phone.screenshot({ path: path.join(SHOTS, 'end-session-confirm-phone.png') });
    await phone.getByRole('button', { name: 'Keep it open' }).click();
    expect(run.exited).toBe(false);

    await openSession(s.page, 'START-F1');
    await s.page.getByRole('button', { name: 'More actions' }).click();
    await s.page.getByRole('button', { name: 'End this session' }).click();
    await s.page.getByRole('button', { name: 'End session', exact: true }).click();
    await s.page.getByText('This session has ended on E2E PC.').waitFor({ timeout: 90_000 });
    expect(await s.page.getByText(/ended on E2E PC/i).count(), 'the page says it once').toBe(1);
    await shot(s.page, 'ended-laptop');
    await until(() => run.exited, 'the stand-in program to be gone', 30_000);
    await s.page.goto(`${WEB}/app`);
    await until(async () => (await s.page.locator('a[href^="/app/session/"]').filter({ hasText: 'START-F1' }).count()) === 0, 'the row to leave the Queue', 60_000);
  });

  it('cannot be replayed, and stops at the hourly limit', async () => {
    const used = sentByPhone.at(-1)!;
    const again = await api('POST', '/api/v1/me/starts', used);
    expect([again.status, again.body.errorCode]).toEqual([409, 'duplicate_request']);
    expect(runs).toHaveLength(1);

    // Six starts already made within the hour, as the PC's own record would show them.
    await stopPc();
    const file = path.join(s.home, 'starts.json');
    const state = JSON.parse(fs.readFileSync(file, 'utf8')) as { launches: unknown[] };
    state.launches = Array.from({ length: 6 }, () => ({ at: Math.floor(Date.now() / 1000), session_key: 'claude-code:none', pid: null }));
    fs.writeFileSync(file, JSON.stringify(state));
    await startPc();
    expect(await pcSays(await signed(trusted))).toMatchObject({ status: 'refused', reason: 'hourly_limit' });
    expect(runs).toHaveLength(1);

    const log = fs.readFileSync(path.join(s.home, 'companion.log'), 'utf8');
    expect(log).toContain('session_started');
    expect(log).not.toContain('START-F1');
    expect(log).not.toContain('ATTACK words');
  });
});
