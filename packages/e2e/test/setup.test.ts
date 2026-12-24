/**
 * One-command setup, start in the background, and start at sign-in, run for real.
 *
 * A second PC (its own throwaway state folder) runs `dashlamp setup` against the private stack;
 * the pairing code it prints is approved on the real Devices page. Start at sign-in is written to
 * a throwaway registry key (never the real Run key), and "signing in" is this test running the
 * exact command Windows would run.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';
import { hookCall } from '../src/standin.js';
import { startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1' && process.platform === 'win32';
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../companion/dist/cli.js');
const TEST_KEY_ROOT = `HKCU\\Software\\DashLampE2E-${process.pid}`;
const RUN_KEY = `${TEST_KEY_ROOT}\\Run`;

let s: Stack;
let tmp: string;
let home: string;
let settingsFile: string;
let env: NodeJS.ProcessEnv;

const cli = (...args: string[]): { code: number; out: string } => {
  const r = spawnSync(process.execPath, [CLI, ...args, '--home', home], { env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const running = (): boolean => /Paired: yes/.test(cli('status').out);
const regValue = (): string | null => {
  const r = spawnSync('reg.exe', ['query', RUN_KEY, '/v', 'DashLamp'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? (r.stdout.match(/DashLamp\s+REG_SZ\s+(.*?)\s*$/m)?.[1] ?? null) : null;
};

describe.skipIf(!ON)('one-command setup on a second PC', () => {
  beforeAll(async () => {
    s = await startStack();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-setup-'));
    home = path.join(tmp, 'home');
    fs.mkdirSync(home);
    settingsFile = path.join(tmp, 'claude', 'settings.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    // The background companion must not open the real "Is this device yours?" window during a test.
    env = { ...process.env, DASHLAMP_PIPE: '', DASHLAMP_CONFIRM_WINDOW: 'off', DASHLAMP_SESSION_WINDOW: 'off' };
    delete env.DASHLAMP_HOME;
  });

  afterAll(async () => {
    try {
      cli('stop');
      await sleep(800);
    } finally {
      spawnSync('reg.exe', ['delete', TEST_KEY_ROOT, '/f'], { windowsHide: true });
      await s?.stop();
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* a handle may linger on Windows */
      }
    }
  });

  it('1. without a terminal and without --yes it changes nothing and says why', () => {
    const r = cli('setup', '--server', WEB, '--settings-file', settingsFile, '--run-key', RUN_KEY);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/needs a terminal/);
    expect(fs.existsSync(settingsFile)).toBe(false);
    expect(regValue()).toBeNull();
  });

  it('2. setup pairs through the real page, adds the hooks, starts in the background and sets start at sign-in', async () => {
    let out = '';
    const child: ChildProcess = spawn(
      process.execPath,
      [CLI, 'setup', '--server', WEB, '--name', 'Setup PC', '--yes', '--settings-file', settingsFile, '--run-key', RUN_KEY, '--home', home],
      { env, windowsHide: true },
    );
    child.stdout?.on('data', (d) => (out += String(d)));
    child.stderr?.on('data', (d) => (out += String(d)));
    try {
      const code = await until(() => out.match(/Pairing code:\s+([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1], 'setup to print a pairing code', 30_000);
      await s.page.goto(`${WEB}/app/devices`);
      await s.page.getByRole('button', { name: 'Pair a PC' }).first().click();
      await s.page.getByRole('dialog').getByRole('textbox').first().fill(code);
      await s.page.getByRole('button', { name: 'Continue' }).click();
      await s.page.getByRole('button', { name: 'Yes, pair it' }).click();
      await until(() => child.exitCode !== null, `setup to finish; so far it printed:\n${out}`, 60_000);
    } finally {
      if (child.exitCode === null) child.kill();
    }
    expect(child.exitCode, out).toBe(0);
    expect(out).toMatch(/1\/4\s+Pairing this PC/);
    expect(out).toMatch(/Hooks added/);
    expect(out).toMatch(/3\/4\s+DashLamp is running in the background/);
    expect(out).toMatch(/It will start at sign-in/);
    expect(out).toMatch(/Pair this device/); // the next step, for the phone

    // The hooks are in the file it was pointed at, and nowhere near the real settings.
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as { hooks: Record<string, unknown> };
    expect(Object.keys(settings.hooks)).toEqual(expect.arrayContaining(['SessionStart', 'UserPromptSubmit', 'Stop', 'PermissionRequest']));

    // The companion outlived the setup command.
    expect(running()).toBe(true);
    // The web app sees the new PC.
    await s.page.goto(`${WEB}/app/devices`);
    await until(async () => (await s.page.locator('body').innerText()).includes('Setup PC'), 'the Devices page to list the new PC', 30_000);

    // Start at sign-in points at this installation and this state folder.
    const value = regValue();
    expect(value).toContain('cli.js');
    expect(value).toContain('start --detach');
    expect(value).toContain(home);
    expect(cli('autostart', 'status', '--run-key', RUN_KEY).out).toMatch(/Start at sign-in: on\./);
  });

  it('3. the background companion does real work: a session reported through the hook reaches it', async () => {
    const id = randomUUID();
    const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: 'C:\\work\\setup-check' };
    await hookCall(home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
    await hookCall(home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: 'SETUP-CHECK say hello' }).done;
    await until(() => /SETUP-CHECK/.test(cli('status').out), 'the background companion to list the session', 15_000);
  });

  it('4. "signing in": the exact command stored for Windows brings it back after a stop', async () => {
    expect(cli('stop').code).toBe(0);
    await until(() => !running(), 'the companion to stop', 15_000);
    const command = regValue()!;
    // Windows runs the stored line as it is. cmd /s /c "<line>" does the same.
    const r = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 60_000 });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    await until(() => running(), 'the companion to be running again', 20_000);
    // Running it twice (two sign-in entries, or a manual start) does not start a second one.
    const again = cli('start', '--detach');
    expect(again.out).toMatch(/already running/);
  });

  it('5. running setup again changes nothing and says so', () => {
    const before = fs.readFileSync(settingsFile, 'utf8');
    const r = cli('setup', '--yes', '--settings-file', settingsFile, '--run-key', RUN_KEY);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/already paired/);
    expect(r.out).toMatch(/hooks are already in/);
    expect(r.out).toMatch(/already running/);
    expect(r.out).toMatch(/already starts when you sign in/);
    expect(fs.readFileSync(settingsFile, 'utf8')).toBe(before);
  });

  it('6. start at sign-in can be switched off, and stop ends the background companion', async () => {
    expect(cli('autostart', 'off', '--run-key', RUN_KEY).out).toMatch(/Start at sign-in: off/);
    expect(regValue()).toBeNull();
    expect(cli('stop').code).toBe(0);
    await until(() => !running(), 'the companion to stop', 15_000);
  });

  it('8. a brand-new person pairs by hand and names the PC: the Setup page says "Paired. Waiting for your PC", never a warning, and moves on by itself when the program starts', async () => {
    // A user's first run, December 19: after approving the code the page showed a yellow "This needs
    // a look" box and still offered "Enter the code". It read as an error.
    const home2 = path.join(tmp, 'home-new');
    fs.mkdirSync(home2);
    const cli2 = (...args: string[]): { code: number; out: string } => {
      const r = spawnSync(process.execPath, [CLI, ...args, '--home', home2], { env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
      return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    };
    const ctx = await s.browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const body = async (): Promise<string> => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    let out = '';
    const child: ChildProcess = spawn(process.execPath, [CLI, 'pair', '--server', WEB, '--name', 'Fresh PC', '--yes', '--home', home2], { env, windowsHide: true });
    child.stdout?.on('data', (d) => (out += String(d)));
    child.stderr?.on('data', (d) => (out += String(d)));
    try {
      await page.goto(`${WEB}/dev/sign-in?user=newcomer${process.pid}&next=${encodeURIComponent(`${WEB}/app/setup`)}`);
      await page.getByRole('button', { name: 'I have a code' }).waitFor({ timeout: 60_000 });
      const code = await until(() => out.match(/Pairing code:\s+([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1], 'pair to print a pairing code', 30_000);
      await page.getByRole('button', { name: 'I have a code' }).click();
      await page.getByRole('dialog').getByRole('textbox').first().fill(code);
      await page.getByRole('button', { name: 'Continue' }).click();
      // The PC proposed "Fresh PC"; the person gets the say (a user, December 19: "why don't I get
      // to choose the name?").
      const nameBox = page.getByRole('dialog').getByLabel('Name');
      await nameBox.waitFor({ timeout: 20_000 });
      expect(await nameBox.inputValue()).toBe('Fresh PC');
      await nameBox.fill('Upstairs desk');
      await page.getByRole('button', { name: 'Yes, pair it' }).click();
      await until(() => child.exitCode !== null, `pair to finish; so far it printed:\n${out}`, 60_000);
      expect(child.exitCode, out).toBe(0);
      await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

      // Paired, program not started: a calm "waiting", with what to do if nothing happens.
      await until(async () => (await body()).includes('Paired. Waiting for your PC to connect'), 'the Setup page to say it is waiting for the PC', 20_000);
      if (process.env.DASHLAMP_SHOTS) await page.screenshot({ path: path.join(process.env.DASHLAMP_SHOTS, 'setup-waiting.png') });
      const waitingText = await body();
      expect(waitingText).not.toContain('This needs a look');
      expect(waitingText).toMatch(/dashlamp start/);
      expect(await page.getByRole('button', { name: 'Enter the code' }).count()).toBe(0);
      expect(await page.getByRole('button', { name: 'I have a code' }).count()).toBe(0);

      // The program starts: the page moves on without anyone reloading it.
      const t0 = Date.now();
      expect(cli2('start', '--detach').code).toBe(0);
      await until(async () => (await body()).includes('Your PC is paired and has checked in.'), 'the Setup page to notice the PC connecting, with no reload', 30_000);
      console.log(`[setup e2e] the page noticed the PC ${Date.now() - t0} ms after "start"`);
      expect(await body()).not.toContain('Waiting for your PC to connect');

      // The name chosen while pairing is the one the app uses, and the PC's own proposal is gone.
      await page.goto(`${WEB}/app/devices`);
      await until(async () => (await body()).includes('Upstairs desk'), 'the Devices page to list the PC under the chosen name', 20_000);
      expect(await body()).not.toContain('Fresh PC');
    } finally {
      if (child.exitCode === null) child.kill();
      cli2('stop');
      await ctx.close().catch(() => {});
    }
  });

  it("7. a key outside the user's own settings is refused", () => {
    const r = cli('autostart', 'on', '--run-key', 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/must be under HKCU\\Software/);
  });
});
