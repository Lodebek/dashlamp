/**
 * Opening a session on this computer for a start that has already been checked (starts.ts).
 *
 * No shell is involved anywhere: on Windows a tiny program compiled on this PC calls CreateProcessW
 * with a new console, shown minimized without taking focus; on macOS and Linux it is
 * `tmux new-session -d` with every argument passed as its own word. The person's words are one
 * argument to `claude` and are never read by anything that could treat them as a command.
 *
 * The launcher is an interface so that tests can put their own in its place. The daemon has none
 * unless it is given one, so nothing built for a test can open a window by accident.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StartRefusal } from '@dashlamp/core';

export interface LaunchRequest {
  /** The new session's id, given to claude as --session-id. */
  sessionId: string;
  folder: string;
  /** The framed text (core startTextForAgent). Its first line is fixed, so it cannot be an option. */
  text: string;
  /** For the window's title. */
  title: string;
}

export interface SessionLauncher {
  /** Why this computer cannot start a session, or null when it can. */
  unavailable(): StartRefusal | null;
  /**
   * Opens the session. Throws when it did not open. `pid` is null when it cannot be known.
   * `started` is when that process started, as the system tells it: with the pid it names this one
   * process and no other. Without it the session can never be ended from a device.
   */
  launch(request: LaunchRequest): Promise<{ pid: number | null; started?: string | null }>;
  /**
   * Ends a process this launcher started, and its children, asking first and forcing after five
   * seconds. Does nothing unless the pid still has the recorded start time.
   */
  end?(pid: number, started: string): Promise<EndResult>;
  /** Is the started program still running? Default: asks the system about the pid. */
  alive?(pid: number): boolean;
}

export type EndResult = 'ended' | 'not_ours' | 'failed';

export type Notifier = (title: string, message: string) => void;

/** Exactly what claude is given. No other flags, ever. */
export function claudeArgs(r: Pick<LaunchRequest, 'sessionId' | 'text'>): string[] {
  return ['--session-id', r.sessionId, r.text];
}

/** Variables that say "you are inside a Claude Code session", which a new session must not inherit. */
const INHERITED_RE = /^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_|CLAUDE_PLUGIN_|CLAUDE_PROJECT_DIR|CLAUDE_ENV_FILE|CLAUDE_SESSION|CLAUDE_EFFORT|AI_AGENT)/i;

export function childEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !INHERITED_RE.test(k)) out[k] = v;
  // Otherwise Claude Code replaces the window title that says where the session came from.
  out.CLAUDE_CODE_DISABLE_TERMINAL_TITLE = '1';
  return out;
}

/** One argument of a Windows command line, quoted by the rules programs built with the C runtime use to read it. */
export function quoteWindowsArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      slashes++;
      continue;
    }
    if (ch === '"') out += '\\'.repeat(slashes * 2 + 1) + '"';
    else out += '\\'.repeat(slashes) + ch;
    slashes = 0;
  }
  return out + '\\'.repeat(slashes * 2) + '"';
}

export function windowsCommandLine(command: string, args: readonly string[]): string {
  // The program's own name is read by different rules: quotes only, no escaping.
  return [`"${command}"`, ...args.map(quoteWindowsArg)].join(' ');
}

export interface ClaudeProgram {
  command: string;
  /** Arguments that go before claude's own (the script, when it runs under node). */
  prefix: string[];
}

/** The `claude` program itself: never a .cmd or .ps1 file, which only a shell could run. */
export function findClaude(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, homeDir = os.homedir()): ClaudeProgram | null {
  const isFile = (f: string): boolean => {
    try {
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  };
  const fromPath = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter((d) => d !== '' && path.isAbsolute(d));
  const dirs = [...fromPath, path.join(homeDir, '.local', 'bin')];
  if (platform !== 'win32') {
    for (const d of dirs) if (isFile(path.join(d, 'claude'))) return { command: path.join(d, 'claude'), prefix: [] };
    return null;
  }
  for (const d of dirs) if (isFile(path.join(d, 'claude.exe'))) return { command: path.join(d, 'claude.exe'), prefix: [] };
  // Installed with npm: claude.cmd beside node_modules. Run what the .cmd would run.
  for (const d of dirs) {
    if (!isFile(path.join(d, 'claude.cmd'))) continue;
    const pkg = path.join(d, 'node_modules', '@anthropic-ai', 'claude-code');
    const exe = path.join(pkg, 'bin', 'claude.exe');
    if (isFile(exe)) return { command: exe, prefix: [] };
    const js = path.join(pkg, 'cli.js');
    if (isFile(js)) return { command: process.execPath, prefix: [js] };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

/** The helper's source in the repository layout. */
export function helperSource(listenerDir: string | null = null): string {
  if (listenerDir) return path.join(listenerDir, 'StartSession.cs');
  return fileURLToPath(new URL('../../adapter-claude-code/listener/StartSession.cs', import.meta.url));
}

export type Compiled = { ok: true; exe: string } | { ok: false; reason: string };

/** Compiles the helper with the compiler that ships with Windows, once per version of its source. */
export function compileHelper(home: string, source: string, env: NodeJS.ProcessEnv = process.env): Compiled {
  const framework = path.join(env.WINDIR ?? env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const csc = path.join(framework, 'csc.exe');
  if (!fs.existsSync(csc)) return { ok: false, reason: 'no_compiler' };
  let hash: string;
  try {
    hash = createHash('sha256').update(fs.readFileSync(source)).digest('hex').slice(0, 12);
  } catch {
    return { ok: false, reason: 'no_source' };
  }
  const dir = path.join(home, 'starter');
  const exe = path.join(dir, `dashlamp-start-${hash}.exe`);
  if (fs.existsSync(exe)) return { ok: true, exe };
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `build-${process.pid}-${randomBytes(3).toString('hex')}.exe`);
  const r = spawnSync(csc, ['/nologo', '/optimize+', '/target:winexe', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', `/out:${tmp}`, source], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  });
  if (r.status !== 0 || !fs.existsSync(tmp)) {
    fs.rmSync(tmp, { force: true });
    return { ok: false, reason: 'compile_failed' };
  }
  fs.renameSync(tmp, exe);
  return { ok: true, exe };
}

/** What the helper reads on its input: fields separated by a zero byte, so nothing needs quoting. */
export function helperInput(fields: readonly string[]): Buffer {
  if (fields.some((f) => f.includes('\0'))) throw new TypeError('helperInput: a field holds a zero byte');
  return Buffer.from(fields.join('\0'), 'utf8');
}

/** The fields of one start, in the order StartSession.cs reads them. */
export function windowsStartFields(claude: ClaudeProgram, r: LaunchRequest): string[] {
  return ['start', claude.command, windowsCommandLine(claude.command, [...claude.prefix, ...claudeArgs(r)]), r.folder, r.title];
}

export interface PlatformOptions {
  home: string;
  env?: NodeJS.ProcessEnv;
  listenerDir?: string | null;
}

export function windowsLauncher(o: PlatformOptions): SessionLauncher {
  const env = o.env ?? process.env;
  return {
    unavailable: () => {
      if (!findClaude(env, 'win32')) return 'no_claude';
      return compileHelper(o.home, helperSource(o.listenerDir), env).ok ? null : 'not_set_up';
    },
    launch: (request) =>
      new Promise((resolve, reject) => {
        const claude = findClaude(env, 'win32');
        const helper = compileHelper(o.home, helperSource(o.listenerDir), env);
        if (!claude || !helper.ok) return reject(new Error('unavailable'));
        const child = execFile(helper.exe, [], { windowsHide: true, timeout: 30_000, env: childEnv(env) }, (error, stdout) => {
          const out = /^pid (\d+)(?: started (\d+))?/.exec(String(stdout));
          if (out) resolve({ pid: Number(out[1]), started: out[2] ?? null });
          else reject(error ?? new Error(String(stdout).trim() || 'no answer'));
        });
        child.stdin?.end(helperInput(windowsStartFields(claude, request)));
      }),
    end: (pid, started) => {
      const helper = compileHelper(o.home, helperSource(o.listenerDir), env);
      return helper.ok ? windowsEnd(helper.exe, pid, started) : Promise.resolve('failed');
    },
  };
}

/** The helper checks the start time and ends that process tree in one go, holding the process open. */
export function windowsEnd(exe: string, pid: number, started: string): Promise<EndResult> {
  return new Promise((resolve) => {
    const child = execFile(exe, [], { windowsHide: true, timeout: 30_000 }, (_error, stdout) => {
      const said = String(stdout).trim();
      resolve(said === 'ended' ? 'ended' : said === 'gone' ? 'not_ours' : 'failed');
    });
    child.stdin?.end(helperInput(['end', String(pid), started]));
  });
}

// ---------------------------------------------------------------------------
// macOS and Linux
// ---------------------------------------------------------------------------

/**
 * The arguments for tmux. Given more than one word after `--`, tmux runs them as they are, with no
 * shell; an argument ending in `;` would end the tmux command, so it is escaped as tmux asks.
 * `unset` names variables the tmux server itself may still hold.
 */
export function tmuxArgs(claude: ClaudeProgram, r: LaunchRequest, unset: readonly string[], name: string): string[] {
  const command = ['env', ...unset.flatMap((v) => ['-u', v]), 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1', claude.command, ...claude.prefix, ...claudeArgs(r)];
  const escape = (a: string): string => (a.endsWith(';') ? `${a.slice(0, -1)}\\;` : a);
  return ['new-session', '-d', '-s', name, '-c', r.folder, '-n', r.title.replace(/;+$/, ''), '-P', '-F', '#{pane_pid}', '--', ...command.map(escape)];
}

export interface PosixProcesses {
  /** When the process started; null when there is no such process. */
  startedAt(pid: number): string | null;
  /** Every process and its parent. */
  list(): { pid: number; ppid: number }[];
  signal(pid: number, signal: 'SIGHUP' | 'SIGTERM' | 'SIGKILL'): void;
  sleep(ms: number): Promise<void>;
}

const posixProcesses: PosixProcesses = {
  startedAt: (pid) => {
    const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000 });
    return r.status === 0 && String(r.stdout).trim() !== '' ? String(r.stdout).trim() : null;
  },
  list: () =>
    String(spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '')
      .split('\n')
      .flatMap((l) => {
        const m = /^\s*(\d+)\s+(\d+)/.exec(l);
        return m ? [{ pid: Number(m[1]), ppid: Number(m[2]) }] : [];
      }),
  signal: (pid, signal) => {
    try {
      process.kill(pid, signal);
    } catch {
      /* gone */
    }
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** macOS and Linux: the same rule, by pid and start time, then that process and its children only. */
export async function endPosixTree(pid: number, started: string, p: PosixProcesses = posixProcesses): Promise<EndResult> {
  if (pid <= 1 || p.startedAt(pid) !== started) return 'not_ours';
  const tree = new Map<number, string | null>();
  const gather = (): void => {
    const all = p.list();
    const found = new Set([pid, ...tree.keys()]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const x of all) if (x.pid > 1 && !found.has(x.pid) && found.has(x.ppid)) found.add(x.pid), (grew = true);
    }
    for (const id of found) if (!tree.has(id)) tree.set(id, p.startedAt(id));
  };
  // Only processes that are still the ones seen: a pid that has been reused has another start time.
  const still = (): number[] => [...tree].filter(([id, at]) => at !== null && p.startedAt(id) === at).map(([id]) => id);
  gather();
  for (const id of still()) p.signal(id, 'SIGHUP'), p.signal(id, 'SIGTERM');
  for (let i = 0; i < 50 && still().length > 0; i++) await p.sleep(100);
  if (still().length > 0) {
    gather();
    for (const id of still()) p.signal(id, 'SIGKILL');
    await p.sleep(200);
  }
  return still().length === 0 ? 'ended' : 'failed';
}

export function tmuxLauncher(o: PlatformOptions & { tmux?: string }): SessionLauncher {
  const env = o.env ?? process.env;
  const tmux = o.tmux ?? 'tmux';
  const run = (args: string[]) => spawnSync(tmux, args, { encoding: 'utf8', env: childEnv(env), timeout: 30_000 });
  return {
    unavailable: () => {
      if (run(['-V']).status !== 0) return 'needs_tmux';
      return findClaude(env, process.platform) ? null : 'no_claude';
    },
    launch: async (request) => {
      const claude = findClaude(env, process.platform);
      if (!claude) throw new Error('no claude');
      const server = String(run(['show-environment', '-g']).stdout ?? '')
        .split('\n')
        .map((l) => l.split('=')[0] ?? '');
      const unset = [...new Set([...Object.keys(env), ...server])].filter(
        (k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && INHERITED_RE.test(k) && k !== 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE',
      );
      const r = run(tmuxArgs(claude, request, unset, `dashlamp-${randomBytes(4).toString('hex')}`));
      if (r.status !== 0) throw new Error('tmux failed');
      const pid = Number(String(r.stdout).trim());
      const known = Number.isInteger(pid) && pid > 0 ? pid : null;
      return { pid: known, started: known === null ? null : posixProcesses.startedAt(known) };
    },
    end: (pid, started) => endPosixTree(pid, started),
  };
}

/**
 * The launcher `dashlamp start` uses. DASHLAMP_SESSION_WINDOW=off removes it (for automated tests
 * and machines that must never open one); it can only take the ability away.
 */
export function defaultLauncher(o: PlatformOptions): SessionLauncher | null {
  const env = o.env ?? process.env;
  if (env.DASHLAMP_SESSION_WINDOW === 'off') return null;
  return process.platform === 'win32' ? windowsLauncher(o) : tmuxLauncher(o);
}

/** The system's own notification. Best effort: a failure is silent and changes nothing. */
export function defaultNotifier(o: PlatformOptions): Notifier | null {
  const env = o.env ?? process.env;
  if (env.DASHLAMP_SESSION_WINDOW === 'off') return null;
  const run = (command: string, args: string[], input?: Buffer): void => {
    try {
      const child = spawn(command, args, { windowsHide: true, detached: false, stdio: [input ? 'pipe' : 'ignore', 'ignore', 'ignore'] });
      child.on('error', () => undefined);
      if (input) child.stdin?.end(input);
      child.unref();
    } catch {
      /* no notification */
    }
  };
  return (title, message) => {
    if (process.platform === 'win32') {
      const helper = compileHelper(o.home, helperSource(o.listenerDir), env);
      if (helper.ok) run(helper.exe, [], helperInput(['notify', title, message]));
    } else if (process.platform === 'darwin') {
      // The words travel as arguments, never inside the script.
      run('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, message]);
    } else run('notify-send', ['--', title, message]);
  };
}
