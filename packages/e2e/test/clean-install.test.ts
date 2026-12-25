/**
 * A clean machine: from the package a person downloads to a working setup, and back to nothing.
 *
 * The package is built and packed, then run through npm the way `npx dashlamp setup` runs it, from a
 * folder outside the repository, with an empty npm cache and a home folder that did not exist a
 * moment ago. No --home and no --settings-file: the program puts things where it would for a new
 * person. Then `doctor`, then removal with the product's own commands, then a look for leftovers.
 *
 * Needs no browser, no web app, no coding agent and no model calls: the local API dev server alone,
 * the pairing code approved by the same request the Devices page makes, and a stand-in `claude` that
 * runs the recorded hooks the way an unattended run does. CI runs this as the "Clean install" job.
 *
 *   npm run build
 *   npm run e2e -w @dashlamp/e2e -- test/clean-install.test.ts
 *
 * On your own computer it touches only a temporary folder and a throwaway registry key. The real
 * start-at-sign-in key is used on GitHub's runners alone, which are thrown away after the run.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';

const ON = process.env.DASHLAMP_E2E === '1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const COMPANION = path.join(ROOT, 'packages/companion');
const API = 'http://localhost:3211';
const WIN = process.platform === 'win32';
/** Only there may the real start-at-sign-in key be written. */
const THROWAWAY_MACHINE = process.env.GITHUB_ACTIONS === 'true';
const REAL_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const TEST_KEY_ROOT = `HKCU\\Software\\DashLampE2E-clean-${process.pid}`;
const RUN_KEY = THROWAWAY_MACHINE ? REAL_RUN_KEY : `${TEST_KEY_ROOT}\\Run`;
/** Given to every command that reads or writes start at sign-in. */
const KEY_ARGS = THROWAWAY_MACHINE ? [] : ['--run-key', RUN_KEY];
const MARKER = '--dashlamp-hook';
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'PermissionRequest', 'Notification', 'SessionEnd'];
/** What the person had in their settings before DashLamp. */
const THEIRS = {
  model: 'opus',
  permissions: { allow: ['Bash(git status)'] },
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'echo my-own-stop-hook' }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo my-own-check' }] }],
  },
};

let tmp = '';
let user = '';
let cache = '';
let work = '';
let tarball = '';
let hookRuns = '';
let env: NodeJS.ProcessEnv;
let api: ChildProcess | null = null;
let apiOut = '';

const fwd = (p: string): string => p.replace(/\\/g, '/');
const state = (): string => path.join(user, '.dashlamp');
const installedCli = (): string => path.join(state(), 'app', 'cli.mjs');
const settingsFile = (): string => path.join(user, '.claude', 'settings.json');
const readSettings = (): { hooks: Record<string, { hooks: { command: string; args?: string[] }[] }[]> } & Record<string, unknown> =>
  JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));

function killTree(child: ChildProcess | null): void {
  if (!child?.pid || child.exitCode !== null) return;
  if (WIN) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else child.kill('SIGKILL');
}

/** `dashlamp <args>` as `npx` runs it: the packed package, through npm, from outside the repository. */
function npx(args: string[]): { child: ChildProcess; out: () => string; done: Promise<number | null> } {
  const line = ['npm', 'exec', '--yes', '--offline', '--cache', cache, '--package', tarball, '--', 'dashlamp', ...args]
    .map((a) => (/^[\w-]+$/.test(a) ? a : `"${a}"`))
    .join(' ');
  let out = '';
  const child = spawn(line, { env, cwd: work, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout!.on('data', (d) => (out += String(d)));
  child.stderr!.on('data', (d) => (out += String(d)));
  const done = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  return { child, out: () => out, done };
}

/** The installed copy's own command line. It does not need npm's cache. */
function installed(...args: string[]): { code: number; out: string } {
  const r = spawnSync(process.execPath, [installedCli(), ...args], { env, cwd: work, encoding: 'utf8', windowsHide: true, timeout: 90_000 });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const regValue = (): string | null => {
  const r = spawnSync('reg.exe', ['query', RUN_KEY, '/v', 'DashLamp'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? (r.stdout.match(/DashLamp\s+REG_SZ\s+(.*?)\s*$/m)?.[1] ?? null) : null;
};

/** Command lines of the processes still running from the scratch home. */
function processes(): string[] {
  const r = WIN
    ? spawnSync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }'],
        { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 << 20 },
      )
    : spawnSync('ps', ['-eo', 'args='], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`Could not list processes: ${r.stderr}`);
  const marker = fwd(path.basename(tmp)).toLowerCase();
  return r.stdout.split(/\r?\n/).filter((l) => fwd(l).toLowerCase().includes(marker) && /dashlamp[\\/](app|listener)/i.test(l));
}

/** Every file and folder under `dir` with "dashlamp" in its own name. */
function traces(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (/dashlamp/i.test(e.name)) return [fwd(path.relative(user, full))];
    return e.isDirectory() ? traces(full) : [];
  });
}

/**
 * A stand-in for `claude -p`, which `doctor` starts. It runs every DashLamp hook recorded in the
 * settings file, exactly as recorded, with what Claude Code tells a hook when nobody is at the run,
 * and answers only if each one let go by itself.
 */
function standInClaude(bin: string): void {
  const script = path.join(bin, 'stand-in.mjs');
  fs.writeFileSync(
    script,
    `import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
const argv = process.argv.slice(2);
const settings = JSON.parse(fs.readFileSync(argv[argv.indexOf('--settings') + 1], 'utf8'));
let held = false;
for (const [event, groups] of Object.entries(settings.hooks)) {
  for (const h of groups.flatMap((g) => g.hooks)) {
    if (!h.args?.includes(${JSON.stringify(MARKER)})) continue;
    const started = Date.now();
    const r = spawnSync(h.command, h.args, {
      env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: '0' },
      input: JSON.stringify({ session_id: '11111111-1111-4111-8111-111111111111', cwd: process.cwd(), hook_event_name: event, tool_name: 'Bash', tool_input: { command: 'true' } }),
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    if (r.status !== 0 || r.stdout !== '') held = true;
    fs.appendFileSync(${JSON.stringify(hookRuns)}, JSON.stringify({ event, code: r.status, out: r.stdout, ms: Date.now() - started }) + '\\n');
  }
}
if (held) process.exit(1);
console.log('OK');
`,
  );
  if (WIN) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
}

/** The environment of a new person: an empty home, and nothing from this repository or this session. */
function newPerson(bin: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(path$|npm_|dashlamp|claude|ai_agent|node_path|init_cwd)/i.test(k)) out[k] = v;
  // `npm run` puts the repository's node_modules/.bin on PATH; a new machine has no such thing.
  const theirPath = (process.env.PATH ?? process.env.Path ?? '')
    .split(path.delimiter)
    .filter((d) => d !== '' && !path.resolve(d).toLowerCase().startsWith(ROOT.toLowerCase()));
  return {
    ...out,
    PATH: [bin, ...theirPath].join(path.delimiter),
    HOME: user,
    USERPROFILE: user,
    APPDATA: path.join(user, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(user, 'AppData', 'Local'),
    DASHLAMP_CONFIRM_WINDOW: 'off',
    DASHLAMP_SESSION_WINDOW: 'off',
    DASHLAMP_AMBERLIGHT_DIRS: path.join(tmp, 'amberlight'),
  };
}

const answers = async (): Promise<boolean> => {
  try {
    return (await fetch(`${API}/api/health`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
};

/** What the Devices page does when the person types the code and presses "Yes, pair it". */
async function approve(code: string): Promise<void> {
  const signIn = await fetch(`${API}/dev/sign-in?user=cleaninstall`);
  const cookie = signIn.headers.get('set-cookie')!.split(';')[0]!;
  const r = await fetch(`${API}/api/v1/me/pair/approve`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', origin: API },
    body: JSON.stringify({ code, confirm: true }),
  });
  if (!r.ok) throw new Error(`The code was not approved: ${r.status} ${await r.text()}`);
}

describe.skipIf(!ON)('clean install: the packed program on an empty home folder', () => {
  beforeAll(async () => {
    if (await answers()) throw new Error('Something else is listening on port 3211. Stop it first: this test starts its own API.');
    const built = spawnSync(process.execPath, [path.join(COMPANION, 'pack.mjs'), '--tarball'], { encoding: 'utf8', windowsHide: true, timeout: 180_000 });
    if (built.status !== 0) throw new Error(`pack.mjs failed:\n${built.stdout}${built.stderr}`);

    // GitHub's Windows runners give the temporary folder by a short 8.3 name.
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dl-clean-')));
    user = path.join(tmp, 'user');
    cache = path.join(tmp, 'npm-cache');
    work = path.join(tmp, 'work');
    hookRuns = path.join(tmp, 'hook-runs.jsonl');
    const bin = path.join(tmp, 'bin');
    for (const d of [path.dirname(settingsFile()), work, bin, path.join(tmp, 'amberlight'), path.join(tmp, 'download')]) fs.mkdirSync(d, { recursive: true });
    // Moved out of the repository, so nothing beside it can be found by accident.
    const name = fs.readdirSync(path.join(COMPANION, 'pack')).find((f) => f.endsWith('.tgz'))!;
    tarball = path.join(tmp, 'download', name);
    fs.copyFileSync(path.join(COMPANION, 'pack', name), tarball);
    fs.writeFileSync(settingsFile(), JSON.stringify(THEIRS, null, 2) + '\n');
    standInClaude(bin);
    env = newPerson(bin);

    // Before anything is run: a program started with this environment sees the scratch home.
    const seen = spawnSync(process.execPath, ['-p', 'require("node:os").homedir()'], { env, encoding: 'utf8', windowsHide: true });
    if (seen.stdout.trim() !== user) throw new Error(`The home folder is not isolated: ${seen.stdout}`);

    api = spawn(process.execPath, [path.join(ROOT, 'packages/server/dist/dev-server.js'), '--memory', '--port', '3211'], { cwd: ROOT, windowsHide: true });
    api.stdout?.on('data', (d) => (apiOut += String(d)));
    api.stderr?.on('data', (d) => (apiOut += String(d)));
    await until(answers, 'the local API to start', 120_000).catch((e: Error) => {
      throw new Error(`${e.message}\n${apiOut.slice(-3000)}`);
    });
  });

  afterAll(async () => {
    try {
      if (tmp && fs.existsSync(installedCli())) installed('stop');
      await sleep(800);
    } finally {
      if (WIN && !THROWAWAY_MACHINE) spawnSync('reg.exe', ['delete', TEST_KEY_ROOT, '/f'], { windowsHide: true });
      killTree(api);
      try {
        if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch {
        /* a handle may linger on Windows */
      }
    }
  });

  it('1. one command sets everything up', async () => {
    const setup = npx(['setup', '--server', API, '--name', 'Clean-PC', '--yes', ...KEY_ARGS]);
    try {
      const code = await until(() => setup.out().match(/Pairing code:\s+([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1], 'setup to print a pairing code', 120_000).catch((e: Error) => {
        throw new Error(`${e.message}; it printed:\n${setup.out()}`);
      });
      await approve(code);
      await until(() => setup.child.exitCode !== null, 'setup to finish', 150_000).catch((e: Error) => {
        throw new Error(`${e.message}; it printed:\n${setup.out()}`);
      });
    } finally {
      killTree(setup.child);
    }
    const out = setup.out();
    expect(await setup.done, out).toBe(0);
    expect(out).toContain(`The program is kept in ${path.join(state(), 'app')}`);
    expect(out).toMatch(/Hooks added/);
    expect(out).toMatch(/3\/4\s+DashLamp is running in the background/);
    expect(out).toMatch(WIN ? /It will start at sign-in/ : /Start at sign-in is only built for Windows/);
  });

  it('2. the PC is paired, the hooks are in the settings file beside what was there, and it starts at sign-in', () => {
    // npm may clear its cache at any time. From here on only the installed copy is left.
    fs.rmSync(cache, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    const status = installed('status');
    expect(status.out).toContain(`Paired: yes, ${API}`);
    // The background program is the installed copy (and the look for it in step 4 can see it).
    expect(processes().length).toBeGreaterThan(0);

    const settings = readSettings();
    const script = fwd(path.join(state(), 'app', 'hooks', 'claude-code.mjs'));
    for (const event of EVENTS) {
      const ours = settings.hooks[event]!.flatMap((g) => g.hooks).filter((h) => h.args?.includes(MARKER));
      expect(ours.length, event).toBeGreaterThan(0);
      expect(ours[0]!.args![0], event).toBe(script);
    }
    expect(fs.existsSync(script)).toBe(true);
    expect(settings.model).toBe(THEIRS.model);
    expect(settings.permissions).toEqual(THEIRS.permissions);
    expect(settings.hooks.Stop![0]).toEqual(THEIRS.hooks.Stop[0]);
    expect(settings.hooks.PreToolUse).toEqual(THEIRS.hooks.PreToolUse);

    if (WIN) {
      expect(regValue()).toContain(installedCli());
      expect(regValue()).toContain('start --detach');
    }
  });

  it('3. doctor says all is well, and a run with nobody at it is not held by any hook', () => {
    const r = installed('doctor', '--json');
    expect(r.code, r.out).toBe(0);
    const checks = JSON.parse(r.out.trim()) as { name: string; ok: boolean; detail: string; optional?: boolean }[];
    // Antigravity's hooks and its reply sidecar are extras that setup does not add.
    expect(checks.filter((c) => !c.ok).map((c) => c.name), r.out).toEqual(['Antigravity hooks installed', 'Antigravity reply sidecar']);
    expect(checks.map((c) => c.name)).toContain('Other tools that start Claude by themselves still finish normally');

    const runs = fs
      .readFileSync(hookRuns, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { event: string; code: number | null; out: string; ms: number });
    expect([...new Set(runs.map((x) => x.event))].sort()).toEqual([...EVENTS].sort());
    for (const run of runs) expect(run, run.event).toMatchObject({ code: 0, out: '' });
    expect(installed('status').out).toContain('Sessions: none yet');
  });

  it('4. removing it with its own commands, then deleting its folder, leaves nothing running or configured', async () => {
    // What the package's README tells a person to run. There is no single command for all of it.
    for (const args of [['uninstall-hooks'], ['autostart', 'off', ...KEY_ARGS], ['stop']]) {
      const run = npx(args);
      expect(await run.done, run.out()).toBe(0);
    }
    await until(() => processes().length === 0, 'every DashLamp process to end', 30_000);
    // The one step done by hand.
    fs.rmSync(state(), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });

    expect(readSettings()).toEqual(THEIRS);
    expect(fs.readFileSync(settingsFile(), 'utf8')).not.toMatch(/dashlamp/i);
    if (WIN) expect(regValue()).toBeNull();
    expect(fs.existsSync(state())).toBe(false);

    // What is left today: the copies of the settings file made before each change to it.
    const left = traces(user);
    expect(left.filter((f) => !/^\.claude\/settings\.json\.dashlamp-backup-[\dTZ-]+$/.test(f))).toEqual([]);
    expect(left.length).toBe(2);
  });
});
