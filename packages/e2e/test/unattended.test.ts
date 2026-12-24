/**
 * Claude runs with nobody at them must finish as if DashLamp were not there. The real Claude Code,
 * with the hooks and listener `dashlamp install-hooks` writes into a scratch settings file, and a
 * PC program with its own home folder. Nothing of the user's own setup is read. No web app, no
 * browser. About a dozen small model calls.
 *
 *   npm run e2e -w @dashlamp/e2e -- test/unattended.test.ts
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, startClaude, until } from '../src/claude.js';

const ON = process.env.DASHLAMP_E2E === '1';
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../companion/dist/cli.js');
/** How much longer than the same run without hooks a run may take. */
const MARGIN_MS = 6000;
const LIMIT_MS = 90_000;
const ASK = 'Reply with the single word OK.';

let tmp = '';
let home = '';
let project = '';
let settings = '';
let none = '';
let companion: ChildProcess | null = null;
let baseline = 0;
let firstSession = '';

/** The environment of an outside tool: nothing of a Claude session or of DashLamp's opt-in. */
function outside(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DASHLAMP_HOME: home, DASHLAMP_PIPE: '' };
  for (const k of Object.keys(env)) if (/^(CLAUDE|AI_AGENT|DASHLAMP_CONNECT)/.test(k)) delete env[k];
  return env;
}

const quote = (a: string): string => (process.platform === 'win32' ? `"${a.replace(/"/g, '\\"')}"` : `'${a.replace(/'/g, `'\\''`)}'`);

function killTree(child: ChildProcess | null): void {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else child.kill('SIGKILL');
}

interface Run {
  code: number | null;
  out: string;
  ms: number;
  pid: number;
}

/** `claude -p` as a tool runs it: stdin holds `input`, or nothing, and is closed. */
function claude(args: string[], settingsFile: string, input = ''): Promise<Run> {
  const all = ['claude', '-p', ...args.map(quote), '--model', 'haiku', '--setting-sources', 'project', '--settings', quote(settingsFile)].join(' ');
  const started = Date.now();
  const child = spawn(all, { cwd: project, env: outside(), shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  child.stdout!.on('data', (d) => (out += String(d)));
  child.stdin!.end(input);
  return new Promise((resolve) => {
    const timer = setTimeout(() => killTree(child), LIMIT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.trim(), ms: Date.now() - started, pid: child.pid! });
    });
  });
}

/** Processes this test's runs left behind: anything naming the scratch folder, or a child of a run's shell. */
function leftovers(run: Run): string[] {
  const keep = [process.pid, companion?.pid ?? -1];
  let rows: { pid: number; ppid: number; cmd: string }[];
  if (process.platform === 'win32') {
    const r = spawnSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20 });
    rows = (JSON.parse(r.stdout) as { ProcessId: number; ParentProcessId: number; CommandLine: string | null }[]).map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, cmd: p.CommandLine ?? '' }));
  } else {
    const r = spawnSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' });
    rows = r.stdout.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length > 2).map((p) => ({ pid: Number(p[0]), ppid: Number(p[1]), cmd: p.slice(2).join(' ') }));
  }
  const marker = path.basename(tmp);
  return rows.filter((p) => !keep.includes(p.pid) && (p.cmd.includes(marker) || p.ppid === run.pid) && !p.cmd.includes('Get-CimInstance')).map((p) => `${p.pid} ${p.cmd}`);
}

const logged = (): string => {
  try {
    return fs.readFileSync(path.join(home, 'companion.log'), 'utf8');
  } catch {
    return '';
  }
};
const count = (event: string): number => logged().split(`"event":"${event}"`).length - 1;
const registrations = (): string[] => {
  try {
    return fs.readdirSync(path.join(home, 'listeners'));
  } catch {
    return [];
  }
};

/** Exit 0, output, about as fast as without hooks, nothing left, nothing offered. */
async function harmless(run: Run, expected: RegExp = /OK/i): Promise<void> {
  console.log(`one-shot: ${run.ms} ms with hooks, ${baseline} ms without`);
  expect(run.code).toBe(0);
  expect(run.out).toMatch(expected);
  expect(run.ms).toBeLessThan(baseline + MARGIN_MS);
  await sleep(500);
  expect(leftovers(run)).toEqual([]);
  expect(registrations()).toEqual([]);
  expect(count('session_new')).toBe(0);
}

async function startCompanion(): Promise<void> {
  const before = count('started');
  companion = spawn(process.execPath, [CLI, 'start'], {
    env: { ...outside(), DASHLAMP_CONFIRM_WINDOW: 'off', DASHLAMP_SESSION_WINDOW: 'off', DASHLAMP_AMBERLIGHT_DIRS: path.join(tmp, 'amberlight') },
    windowsHide: true,
    stdio: 'ignore',
  });
  await until(() => count('started') > before, 'the PC program to start', 30_000);
}

async function stopCompanion(): Promise<void> {
  killTree(companion);
  companion = null;
  await sleep(500);
}

describe.skipIf(!ON)('a Claude run with nobody at it', () => {
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-unattended-'));
    home = path.join(tmp, 'home');
    project = path.join(tmp, 'project');
    for (const d of [home, project, path.join(tmp, 'amberlight')]) fs.mkdirSync(d);
    none = path.join(tmp, 'none.json');
    fs.writeFileSync(none, '{}');
    settings = path.join(project, '.claude', 'settings.json');
    const r = spawnSync(process.execPath, [CLI, 'install-hooks', '--strategy', 'rewake', '--settings-file', settings], { env: outside(), encoding: 'utf8', windowsHide: true });
    if (r.status !== 0 || !fs.readFileSync(settings, 'utf8').includes('604800')) throw new Error(`install-hooks: ${r.stdout}${r.stderr}`);
    // --settings with a file that is also the project's own would register every hook twice.
    const installed = path.join(tmp, 'hooks.json');
    fs.copyFileSync(settings, installed);
    fs.rmSync(settings);
    settings = installed;
    const base = await claude([ASK], none);
    expect(base.code).toBe(0);
    baseline = base.ms;
    await startCompanion();
  });

  afterAll(async () => {
    await stopCompanion();
    await sleep(500);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  });

  it('a prompt on the command line, stdin closed', async () => {
    await harmless(await claude([ASK], settings));
  });

  it('--output-format json', async () => {
    const run = await claude([ASK, '--output-format', 'json'], settings);
    await harmless(run);
    firstSession = (JSON.parse(run.out) as { session_id: string }).session_id;
  });

  it('a prompt piped in on stdin', async () => {
    await harmless(await claude([], settings, ASK));
  });

  it('resumed with --resume, and with --continue', async () => {
    await harmless(await claude([ASK, '--resume', firstSession], settings));
    await harmless(await claude([ASK, '--continue'], settings));
  });

  it('a run that wants a permission nobody can give is refused at once, not held', async () => {
    await harmless(await claude(['Use the Bash tool to run exactly: node -e "process.exit(0)" then reply OK.'], settings), /./);
  });

  it('a child Claude started by a session', async () => {
    fs.writeFileSync(path.join(project, 'child.mjs'), [
      `import { spawnSync } from 'node:child_process';`,
      `import fs from 'node:fs';`,
      `const started = Date.now();`,
      `const r = spawnSync(${JSON.stringify(`claude -p "${ASK}" --model haiku --setting-sources project --settings "${settings.replace(/\\/g, '/')}"`)}, { shell: true, input: '', encoding: 'utf8', timeout: 45000, windowsHide: true });`,
      `fs.writeFileSync('child.json', JSON.stringify({ code: r.status, out: String(r.stdout), ms: Date.now() - started }));`,
    ].join('\n'));
    const run = await claude(['Use the Bash tool to run exactly: node child.mjs then reply OK.', '--allowedTools', 'Bash'], settings);
    const child = JSON.parse(fs.readFileSync(path.join(project, 'child.json'), 'utf8')) as { code: number; out: string; ms: number };
    expect(child.code).toBe(0);
    expect(child.out).toMatch(/OK/i);
    expect(child.ms).toBeLessThan(baseline + MARGIN_MS);
    expect(run.code).toBe(0);
    await sleep(500);
    expect(leftovers(run)).toEqual([]);
    expect(count('session_new')).toBe(0);
  });

  it('the PC program not running', async () => {
    await stopCompanion();
    await harmless(await claude([ASK], settings));
  });

  it('the PC program running, the server unreachable', async () => {
    fs.writeFileSync(path.join(home, 'credentials.json'), JSON.stringify({ server_url: 'http://127.0.0.1:9', token: 'dlm_pc_made_up', pc_device_id: 'made-up', paired_at: 1 }));
    await startCompanion();
    await harmless(await claude([ASK], settings));
  });

  it('a long-lived print-mode session that opted in (DASHLAMP_CONNECT) is connected and still answers', async () => {
    fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
    fs.copyFileSync(settings, path.join(project, '.claude', 'settings.json'));
    const run = startClaude(project, home, ASK, { keepOpen: true });
    try {
      await until(() => run.find('result'), 'the first turn to finish', 60_000);
      await until(() => count('session_new') === 1, 'the session to be listed', 10_000);
      expect(run.exited).toBe(false);
      expect(registrations()).toEqual([]);
    } finally {
      run.stop();
    }
  });
});
