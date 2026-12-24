/**
 * The npm package, installed and used for real.
 *
 * `npx dashlamp setup` is the one line a new person runs. This builds the package's tarball, runs
 * it through npm exactly that way (with a throwaway npm cache, offline, so nothing comes from or
 * goes to the registry), and then deletes npm's cache, because npm may do that at any time. What
 * setup wrote down for later (the hook entries, the background program, the start-at-sign-in
 * command) must keep working from the copy it kept in the state folder.
 *
 * The last word is a question asked through the hook exactly as the settings file records it,
 * answered in the browser, and received by that hook.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';
import { openSession, pick, startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1' && process.platform === 'win32';
const COMPANION = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../companion');
const TEST_KEY_ROOT = `HKCU\\Software\\DashLampE2E-pack-${process.pid}`;
const RUN_KEY = `${TEST_KEY_ROOT}\\Run`;

let s: Stack;
let tmp: string;
let home: string;
let cache: string;
let settingsFile: string;
let tarball: string;
let env: NodeJS.ProcessEnv;

const fwd = (p: string): string => p.replace(/\\/g, '/');
const installedCli = (): string => path.join(home, 'app', 'cli.mjs');
/** The installed copy's own command line, as the person would run it later. */
const cli = (...args: string[]): { code: number; out: string } => {
  const r = spawnSync(process.execPath, [installedCli(), ...args, '--home', home], { env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const running = (): boolean => /Paired: yes/.test(cli('status').out);
const regValue = (): string | null => {
  const r = spawnSync('reg.exe', ['query', RUN_KEY, '/v', 'DashLamp'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? (r.stdout.match(/DashLamp\s+REG_SZ\s+(.*?)\s*$/m)?.[1] ?? null) : null;
};
/** Command lines of the node processes started from this test's state folder. */
const daemonCommandLines = (): string[] => {
  const r = spawnSync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "name='node.exe'" | ForEach-Object { $_.CommandLine }`],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 },
  );
  return (r.stdout ?? '').split(/\r?\n/).filter((l) => l.toLowerCase().includes(home.toLowerCase()));
};

interface HookEntry {
  command: string;
  args: string[];
}
const hookEntry = (event: string): HookEntry => {
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as { hooks: Record<string, { hooks: HookEntry[] }[]> };
  return settings.hooks[event]![0]!.hooks[0]!;
};
/** Runs a hook exactly as the settings file records it: that command, those arguments, the payload on stdin. */
function runRecordedHook(event: string, payload: object): { done: Promise<{ code: number | null; out: string }>; kill(): void } {
  const h = hookEntry(event);
  const child = spawn(h.command, h.args, { env: { ...env, DASHLAMP_HOME: home }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => (out += String(d)));
  const done = new Promise<{ code: number | null; out: string }>((resolve) => child.on('exit', (code) => resolve({ code, out })));
  child.stdin.end(JSON.stringify(payload));
  return { done, kill: () => void child.kill() };
}

describe.skipIf(!ON)('the npm package: installed the way npx does it', () => {
  beforeAll(async () => {
    const built = spawnSync(process.execPath, [path.join(COMPANION, 'pack.mjs'), '--tarball'], { encoding: 'utf8', windowsHide: true, timeout: 180_000 });
    if (built.status !== 0) throw new Error(`pack.mjs failed:\n${built.stdout}${built.stderr}`);
    tarball = path.join(COMPANION, 'pack', fs.readdirSync(path.join(COMPANION, 'pack')).find((f) => f.endsWith('.tgz'))!);

    s = await startStack();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-pack-'));
    home = path.join(tmp, 'home');
    cache = path.join(tmp, 'npm-cache');
    fs.mkdirSync(home);
    settingsFile = path.join(tmp, 'claude', 'settings.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    env = { ...process.env, DASHLAMP_PIPE: '', DASHLAMP_CONFIRM_WINDOW: 'off', DASHLAMP_SESSION_WINDOW: 'off' };
    delete env.DASHLAMP_HOME;
  });

  afterAll(async () => {
    try {
      if (fs.existsSync(installedCli())) cli('stop');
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

  it('1. one npm line sets everything up, and nothing it wrote down points into npm\'s cache', async () => {
    let out = '';
    // `npm exec --package <tarball> -- dashlamp setup ...` is what `npx dashlamp setup ...` does once the package is on npm.
    const line = [
      'npm', 'exec', '--yes', '--offline', '--cache', `"${cache}"`, '--package', `"${tarball}"`, '--',
      'dashlamp', 'setup', '--server', WEB, '--name', 'Packed-PC', '--yes',
      '--settings-file', `"${settingsFile}"`, '--run-key', `"${RUN_KEY}"`, '--home', `"${home}"`,
    ].join(' ');
    const child: ChildProcess = spawn(line, { env, shell: true, windowsHide: true, cwd: tmp });
    child.stdout?.on('data', (d) => (out += String(d)));
    child.stderr?.on('data', (d) => (out += String(d)));
    try {
      const code = await until(() => out.match(/Pairing code:\s+([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1], `setup to print a pairing code; so far:\n${out}`, 90_000);
      await s.page.goto(`${WEB}/app/devices`);
      await s.page.getByRole('button', { name: 'Pair a PC' }).first().click();
      await s.page.getByRole('dialog').getByRole('textbox').first().fill(code);
      await s.page.getByRole('button', { name: 'Continue' }).click();
      await s.page.getByRole('button', { name: 'Yes, pair it' }).click();
      await until(() => child.exitCode !== null, `setup to finish; so far it printed:\n${out}`, 60_000);
    } finally {
      if (child.exitCode === null) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    }
    expect(child.exitCode, out).toBe(0);
    expect(out).toContain(`The program is kept in ${path.join(home, 'app')}`);
    expect(out).toMatch(/Hooks added/);
    expect(out).toMatch(/3\/4\s+DashLamp is running in the background/);
    expect(out).toMatch(/It will start at sign-in/);

    // The installed copy is whole.
    for (const f of ['cli.mjs', 'hooks/claude-code.mjs', 'hooks/antigravity.mjs', 'package.json']) expect(fs.existsSync(path.join(home, 'app', f)), f).toBe(true);

    // Every hook entry runs the installed copy's hook script.
    const settingsText = fs.readFileSync(settingsFile, 'utf8');
    expect(settingsText).not.toContain(fwd(cache));
    expect(settingsText).not.toContain('_npx');
    for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop', 'PermissionRequest', 'SessionEnd']) {
      expect(hookEntry(event).args[0], event).toBe(fwd(path.join(home, 'app', 'hooks', 'claude-code.mjs')));
    }

    // Start at sign-in runs the installed copy.
    const value = regValue()!;
    expect(value).toContain(installedCli());
    expect(value).not.toContain('npm-cache');

    // The background program is the installed copy.
    expect(running()).toBe(true);
    const lines = daemonCommandLines();
    expect(lines.some((l) => l.includes(installedCli()) && / start /.test(`${l} `)), lines.join('\n')).toBe(true);
    expect(lines.some((l) => l.includes('npm-cache'))).toBe(false);
  });

  it("2. after npm's cache is deleted, a question asked through the recorded hook is answered from the browser", async () => {
    fs.rmSync(cache, { recursive: true, force: true });
    expect(fs.existsSync(cache)).toBe(false);
    expect(running()).toBe(true);

    // This PC has not met the browser yet: trust its key, as the "Is this device yours?" window would.
    cli('sync');
    const code = await until(() => cli('phones').out.match(/([0-9a-f]{4}(?:-[0-9a-f]{4}){4})/)?.[1], 'the packed PC to learn of the browser', 30_000);
    expect(cli('trust', code).code).toBe(0);

    const id = randomUUID();
    const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: 'C:\\work\\packed-check' };
    await runRecordedHook('SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
    await runRecordedHook('UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: 'PACKED22 ask me something' }).done;
    const ask = runRecordedHook('PermissionRequest', {
      ...common,
      permission_mode: 'auto',
      hook_event_name: 'PermissionRequest',
      tool_name: 'AskUserQuestion',
      tool_use_id: `toolu_${id.slice(0, 8)}`,
      tool_input: { questions: [{ question: 'PACKED22: which option?', header: 'Pack', options: [{ label: 'Left' }, { label: 'Right' }], multiSelect: false }] },
    });
    try {
      await s.page.goto(`${WEB}/app`);
      await openSession(s.page, 'PACKED22');
      await pick(s.page, /^Right/);
      await s.page.getByRole('button', { name: /Sign and send answer/ }).click();
      const r = await Promise.race([ask.done, sleep(60_000).then(() => null)]);
      expect(r, 'the recorded hook did not get an answer within 60 s').not.toBeNull();
      expect(Object.values(JSON.parse(r!.out).hookSpecificOutput.decision.updatedInput.answers)).toEqual(['Right']);
    } finally {
      ask.kill();
    }
  });

  it('3. "signing in" after a stop brings the installed copy back', async () => {
    expect(cli('stop').code).toBe(0);
    await until(() => !running(), 'the companion to stop', 15_000);
    const command = regValue()!;
    const r = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 60_000 });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    await until(() => running(), 'the companion to be running again', 20_000);
  });

  it('4. running setup again from the installed copy changes nothing', () => {
    const before = fs.readFileSync(settingsFile, 'utf8');
    const r = cli('setup', '--yes', '--settings-file', settingsFile, '--run-key', RUN_KEY);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/already paired/);
    expect(r.out).toMatch(/hooks are already in/);
    expect(r.out).toMatch(/already running/);
    expect(r.out).toMatch(/already starts when you sign in/);
    expect(fs.readFileSync(settingsFile, 'utf8')).toBe(before);
  });

  it('5. clean up: start at sign-in off, companion stopped', async () => {
    expect(cli('autostart', 'off', '--run-key', RUN_KEY).out).toMatch(/Start at sign-in: off/);
    expect(regValue()).toBeNull();
    expect(cli('stop').code).toBe(0);
    await until(() => !running(), 'the companion to stop', 15_000);
  });
});
