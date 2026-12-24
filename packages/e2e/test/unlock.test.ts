/**
 * Fingerprint or face unlock, both ends real: the web app in Chrome with a virtual authenticator
 * (Chrome's own stand-in for a fingerprint reader), the API and the companion. The agent's side is
 * the real hook script fed made-up tool calls, so no model is called. Nothing is shown on this
 * computer's screen: Chrome is headless and its WebAuthn world is virtual.
 *
 * The idle and 12-hour limits are reached with an injected clock: Playwright's in the page, and the
 * test-only /dev/clock of the development server.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/unlock.test.ts`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { CDPSession, Page } from 'playwright-core';
import { sleep, until } from '../src/claude.js';
import { openSession, startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HOOK = path.join(ROOT, 'packages/adapter-claude-code/hook.mjs');
const SHOTS = path.resolve(ROOT, '../notes/unlock-shots');
const API = 'http://localhost:3211';
const PHONE = { width: 412, height: 915 };
const LAPTOP = { width: 1280, height: 800 };
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36';
const MARKER = 'quartz-lantern';

let s: Stack;
let page: Page;
let world: CDPSession;
let authenticator = '';
let project = '';
let laptopUa = '';
let sessionUrl = '';

// ---------------------------------------------------------------------------
// The agent's side: the real hook, with made-up calls
// ---------------------------------------------------------------------------

const SESSION = '5e1f0c2a-9d2b-4c57-9a57-3f1f0b7a11aa';
const common = () => ({ session_id: SESSION, transcript_path: path.join(project, 'none.jsonl'), cwd: project });

function hook(event: string, payload: object): { done: () => string | null; stop: () => void } {
  const child = spawn(process.execPath, [HOOK, event], {
    env: { ...process.env, DASHLAMP_HOME: s.home, DASHLAMP_PIPE: '' },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  let out = '';
  let closed = false;
  child.stdout.on('data', (d) => (out += String(d)));
  child.on('close', () => (closed = true));
  child.stdin.end(JSON.stringify({ ...common(), hook_event_name: event, ...payload }));
  return { done: () => (closed ? out : null), stop: () => child.kill() };
}

function ask(command: string) {
  return hook('PermissionRequest', { permission_mode: 'default', tool_name: 'Bash', tool_input: { command, description: 'Run it' } });
}

// ---------------------------------------------------------------------------
// The person's side
// ---------------------------------------------------------------------------

/** How many times the authenticator has answered. */
async function answered(): Promise<number> {
  const { credentials } = await world.send('WebAuthn.getCredentials', { authenticatorId: authenticator });
  return credentials.reduce((n, c) => n + c.signCount, 0);
}

async function userAgent(ua: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua });
}

/** Pictures at phone width and laptop width. */
async function shots(name: string, ready: () => Promise<unknown>): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [kind, size] of [['phone', PHONE], ['laptop', LAPTOP]] as const) {
    await page.setViewportSize(size);
    await ready();
    await sleep(400);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${kind}.png`) });
  }
  await page.setViewportSize(PHONE);
}

/** Middle of the screen, clear of the tab bar. */
const centre = (l: ReturnType<Page['getByText']>) => l.evaluate((el) => el.scrollIntoView({ block: 'center' }));
const unlockButton = () => page.getByRole('button', { name: 'Unlock', exact: true });
const lockScreen = () => page.getByRole('heading', { name: 'DashLamp is locked' });
const offer = () => page.getByRole('complementary', { name: 'Lock this device' });
const lockSwitch = () => page.getByRole('switch', { name: /^Lock with/ });
const allow = () => page.getByRole('main').getByRole('button', { name: 'Allow', exact: true });

async function unlockHere(): Promise<void> {
  await unlockButton().click();
  // The button reads "Waiting" while the answer is checked, so it is the lock screen that must go.
  await lockScreen().waitFor({ state: 'detached', timeout: 30_000 });
}

/** Asks the API as the page would, from inside it. */
const apiStatus = (url = '/api/v1/me/queue') => page.evaluate(async (u) => (await fetch(u, { cache: 'no-store' })).status, url);

async function serverAdvance(seconds: number): Promise<void> {
  await fetch(`${API}/dev/clock?advance=${seconds}`);
}

async function toSession(): Promise<void> {
  if (!sessionUrl) {
    await page.goto(`${WEB}/app`);
    await unlockHere();
    await openSession(page, MARKER);
    sessionUrl = page.url();
    return;
  }
  await page.goto(sessionUrl);
  await unlockHere();
}

async function readyToAllow(): Promise<void> {
  await allow().waitFor({ timeout: 60_000 });
  await until(() => allow().isEnabled(), 'Allow to be ready', 30_000);
}

describe.skipIf(!ON)('fingerprint or face unlock', () => {
  beforeAll(async () => {
    s = await startStack({ apiArgs: ['--clock-control', '--no-push'] });
    page = s.page;
    world = await s.webauthn(page);
    laptopUa = await page.evaluate(() => navigator.userAgent);
    project = s.project('lock');
    s.cli('away', 'on');
    await page.setViewportSize(PHONE);
  });
  afterAll(async () => {
    await s?.stop();
  });
  afterEach(async (t) => {
    if (t.task.result?.state !== 'fail' || !process.env.DASHLAMP_SHOTS) return;
    await page.screenshot({ path: path.join(process.env.DASHLAMP_SHOTS, `fail-${t.task.id}.png`) }).catch(() => {});
    console.log(s.logs.filter((l) => /\/api\/|companion|reply|wait/.test(l)).slice(-45).join(''));
  });

  it('a device with nothing to unlock with is told so, and is offered nothing', async () => {
    await page.goto(`${WEB}/app/settings`);
    await page.getByText(/so it cannot be locked/).waitFor({ timeout: 30_000 });
    expect(await lockSwitch().isDisabled()).toBe(true);
    await shots('5-no-authenticator', async () => centre(page.getByText(/so it cannot be locked/)));
    await page.goto(`${WEB}/app`);
    await page.getByRole('navigation', { name: 'Main' }).filter({ visible: true }).first().waitFor();
    await sleep(2000);
    expect(await offer().count()).toBe(0);
  });

  it('a paired device is offered the lock, and Turn on makes a passkey', async () => {
    ({ authenticatorId: authenticator } = await world.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    }));
    fs.mkdirSync(SHOTS, { recursive: true });
    await userAgent(PHONE_UA);
    await page.goto(`${WEB}/app`);
    await offer().getByText(/fingerprint or face/).waitFor({ timeout: 30_000 });
    await sleep(600);
    await page.screenshot({ path: path.join(SHOTS, '1-offer-phone.png') });
    await userAgent(laptopUa);
    await page.setViewportSize(LAPTOP);
    await page.reload();
    await offer().getByText(/Windows Hello|fingerprint or face/).waitFor({ timeout: 30_000 });
    await sleep(600);
    await page.screenshot({ path: path.join(SHOTS, '1-offer-laptop.png') });
    await page.setViewportSize(PHONE);

    await offer().getByRole('button', { name: 'Turn on' }).click();
    await offer().waitFor({ state: 'detached', timeout: 30_000 });
    // The unlock that completes turning it on.
    await until(async () => (await answered()) >= 1 && (await lockScreen().count()) === 0, 'the lock to be on and open', 30_000);
    const { credentials } = await world.send('WebAuthn.getCredentials', { authenticatorId: authenticator });
    expect(credentials).toHaveLength(1);
    await page.goto(`${WEB}/app/settings`);
    await unlockHere();
    await until(() => lockSwitch().isChecked(), 'the switch to be on', 30_000);
    await shots('3-settings', async () => centre(page.getByText('Lock when unused for')));
  });

  it('opens locked, with nothing of any session in the page, and unlocks', async () => {
    hook('SessionStart', { source: 'startup' });
    await sleep(800);
    hook('UserPromptSubmit', { permission_mode: 'default', prompt: `Tidy the ${MARKER} folder.` });
    await sleep(800);
    await page.goto(`${WEB}/app`);
    await unlockHere();
    await page.getByRole('main').getByText(new RegExp(MARKER)).first().waitFor({ timeout: 60_000 });

    await page.reload();
    await unlockButton().waitFor({ timeout: 30_000 });
    expect((await text(page)).trim()).toBe('DashLamp DashLamp is locked Unlock');
    expect(await page.content()).not.toContain(MARKER);
    // The page's own name, never a count or anything about a session.
    expect(await page.title()).toMatch(/^([A-Z][a-z]+ . )?DashLamp$/);
    expect(await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]))).not.toContain(MARKER);
    await shots('2-lock-screen', async () => unlockButton().waitFor());
    await unlockHere();
    await page.getByRole('main').getByText(new RegExp(MARKER)).first().waitFor({ timeout: 30_000 });
  });

  it('a fingerprint that is not accepted leaves it locked', async () => {
    await world.send('WebAuthn.setUserVerified', { authenticatorId: authenticator, isUserVerified: false });
    await page.reload();
    await unlockButton().click();
    await page.getByRole('alert').getByText(/was not confirmed/).waitFor({ timeout: 90_000 });
    await page.getByRole('button', { name: 'It no longer works on this device' }).click();
    await page.getByRole('button', { name: 'Remove this device' }).waitFor();
    await world.send('WebAuthn.setUserVerified', { authenticatorId: authenticator, isUserVerified: true });
    await page.reload();
    await unlockHere();
  });

  it('allowing a high-risk step takes one more fingerprint; an ordinary one and a deny do not', async () => {
    const risky = ask(`rm -rf ./${MARKER}-build`);
    await toSession();
    await readyToAllow();
    let before = await answered();
    await allow().click();
    const sheet = page.getByRole('dialog');
    await sheet.getByText(/You will be asked for/).waitFor();
    await shots('4-risky-allow', async () => sheet.getByRole('button', { name: 'Sign and allow' }).waitFor());
    expect(await answered()).toBe(before);
    await sheet.getByRole('button', { name: 'Sign and allow' }).click();
    expect(await until(() => risky.done(), 'the hook to be allowed', 60_000)).toContain('"allow"');
    expect(await answered()).toBe(before + 1);

    const ordinary = ask('npm test');
    await page.getByRole('main').getByText('npm test').first().waitFor({ timeout: 60_000 });
    await readyToAllow();
    before = await answered();
    await allow().click();
    expect(await until(() => ordinary.done(), 'the hook to be allowed', 60_000)).toContain('"allow"');
    expect(await answered()).toBe(before);

    const denied = ask(`git push --force origin ${MARKER}`);
    await page.getByRole('main').getByText(/git push --force/).first().waitFor({ timeout: 60_000 });
    before = await answered();
    await page.getByRole('main').getByRole('button', { name: 'Deny', exact: true }).click();
    expect(await until(() => denied.done(), 'the hook to be denied', 60_000)).toContain('"deny"');
    expect(await answered()).toBe(before);
  });

  it('the computer refuses a reply that carries no proof of an unlock', async () => {
    // What a tampered relay would do: take the proof off on the way.
    let had = false;
    await page.route('**/api/v1/me/replies', async (route) => {
      const sent = JSON.parse(route.request().postData()!) as { $b64: string };
      const body = JSON.parse(Buffer.from(sent.$b64, 'base64url').toString('utf8')) as { proof?: unknown };
      had = !!body.proof;
      delete body.proof;
      await route.continue({ postData: JSON.stringify({ $b64: Buffer.from(JSON.stringify(body)).toString('base64url') }) });
    });
    const held = ask('npm run lint');
    await page.getByRole('main').getByText('npm run lint').first().waitFor({ timeout: 60_000 });
    await readyToAllow();
    await allow().click();
    await page.getByRole('main').getByText(/no recent fingerprint or face unlock/).waitFor({ timeout: 60_000 });
    expect(had).toBe(true);
    expect(held.done()).toBeNull();
    await page.unroute('**/api/v1/me/replies');
    held.stop();
  });

  it('locks after 5 minutes without use, and the server then refuses it', async () => {
    await page.clock.install();
    await page.goto(`${WEB}/app/settings`);
    await unlockHere();
    await serverAdvance(240);
    await page.clock.fastForward('04:00');
    expect(await lockScreen().count()).toBe(0);
    // Used: the page tells the server, which must hear it before its clock moves again.
    const heard = page.waitForResponse((r) => r.url().endsWith('/api/v1/me/lock/use'), { timeout: 15_000 });
    await page.keyboard.press('Shift');
    expect((await heard).status()).toBe(200);
    await serverAdvance(240);
    await page.clock.fastForward('04:00');
    expect(await lockScreen().count()).toBe(0);
    await serverAdvance(420);
    await page.clock.fastForward('07:00');
    await unlockButton().waitFor({ timeout: 30_000 });
    expect(await apiStatus()).toBe(423);
    await unlockHere();
    expect(await apiStatus()).toBe(200);
  });

  it('locks after 12 hours however much it is used', async () => {
    const step = 270;
    let open = 0;
    while (open + step < 12 * 3600) {
      await serverAdvance(step);
      await page.clock.fastForward(step * 1000);
      const reported = page.waitForResponse((r) => r.url().endsWith('/api/v1/me/lock/use'), { timeout: 15_000 });
      await page.keyboard.press('Shift');
      expect((await reported).status()).toBe(200);
      open += step;
    }
    expect(await lockScreen().count()).toBe(0);
    await serverAdvance(step);
    await page.clock.fastForward(step * 1000);
    await unlockButton().waitFor({ timeout: 30_000 });
    expect(await apiStatus()).toBe(423);
  });

  it('turned off, with one fingerprint, the app opens as before', async () => {
    await unlockHere();
    await until(() => lockSwitch().isChecked(), 'the switch to be on', 30_000);
    const before = await answered();
    await lockSwitch().click();
    await until(async () => !(await lockSwitch().isChecked()), 'the switch to be off', 30_000);
    expect(await answered()).toBe(before + 1);
    await page.reload();
    await lockSwitch().waitFor({ timeout: 30_000 });
    expect(await lockScreen().count()).toBe(0);
    expect(await apiStatus()).toBe(200);
    expect(await offer().count()).toBe(0);
  });
});
