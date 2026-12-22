/**
 * Running the companion without a terminal window: started in the background, and started again
 * each time the person signs in to Windows.
 *
 * Start at sign-in is one value under the current user's own Run key, the place Windows itself
 * shows in Task Manager's "Startup apps", so the person can see it and switch it off there too.
 * Nothing is installed for other users and nothing needs administrator rights.
 */
import { spawn, spawnSync } from 'node:child_process';
import { sendCommand } from './client.js';
import { programFiles } from './layout.js';
import { pipePath } from './paths.js';

export const DEFAULT_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const RUN_VALUE = 'DashLamp';

/** The command-line entry point to start later: the installed copy when there is one (layout.ts). */
export function cliPath(): string {
  return programFiles().cli;
}

/** Asks a running companion to stop and waits until it has. True when nothing is running afterwards. */
export async function stopRunning(env: NodeJS.ProcessEnv, waitMs = 15_000): Promise<boolean> {
  const pipe = pipePath(env);
  if (pipe === null) return true;
  try {
    await sendCommand(pipe, { t: 'cmd', cmd: 'shutdown' }, 5000);
  } catch {
    /* not running, or already going */
  }
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    if (!(await isRunning(env))) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/** Is a companion answering on this state folder's pipe? */
export async function isRunning(env: NodeJS.ProcessEnv): Promise<boolean> {
  const pipe = pipePath(env);
  if (pipe === null) return false;
  try {
    return (await sendCommand(pipe, { t: 'cmd', cmd: 'status' }, 2000)).ok;
  } catch {
    return false;
  }
}

export interface DetachedStart {
  ok: boolean;
  /** True when a companion was already running and nothing was started. */
  already: boolean;
  message: string;
}

/**
 * Starts `dashlamp start` as its own hidden process and returns once it answers. The new process
 * keeps running after this one exits; `dashlamp stop` ends it.
 */
export async function startDetached(home: string, env: NodeJS.ProcessEnv, waitMs = 20_000): Promise<DetachedStart> {
  if (await isRunning(env)) return { ok: true, already: true, message: 'DashLamp is already running in the background.' };
  const child = spawn(process.execPath, [cliPath(), 'start', '--home', home], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  });
  let failed: string | null = null;
  child.once('error', (e) => (failed = e.message));
  child.unref();
  const until = Date.now() + waitMs;
  while (Date.now() < until && failed === null) {
    await new Promise((r) => setTimeout(r, 300));
    if (await isRunning(env)) return { ok: true, already: false, message: 'DashLamp is running in the background. Stop it with: dashlamp stop' };
  }
  return {
    ok: false,
    already: false,
    message: failed ? `Could not start DashLamp in the background: ${failed}` : 'DashLamp did not start within 20 seconds. Run "dashlamp start --verbose" in a terminal to see why.',
  };
}

/** What Windows runs at sign-in. `home` is included only when the person chose a state folder themselves. */
export function startCommandLine(home?: string): string {
  const q = (s: string): string => `"${s}"`;
  return [q(process.execPath), q(cliPath()), 'start', '--detach', ...(home ? ['--home', q(home)] : [])].join(' ');
}

export interface AutostartState {
  supported: boolean;
  /** The command stored for sign-in, or null when start at sign-in is off. */
  command: string | null;
  /** True when the stored command is the one this installation would write. */
  current: boolean;
}

/** Only keys inside the current user's own software settings can be named: nothing machine-wide. */
function checkKey(key: string): string {
  const parts = key.split('\\');
  const plain = parts.length >= 3 && parts.every((p) => /^[\w .-]+$/.test(p) && !/^\.+$/.test(p));
  if (!plain || !/^HKCU$/i.test(parts[0]!) || !/^Software$/i.test(parts[1]!)) {
    throw new Error('The start-at-sign-in key must be under HKCU\\Software.');
  }
  return key;
}

function reg(args: string[]): { status: number; out: string } {
  const r = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  return { status: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

export function autostartState(opts: { key?: string; home?: string; platform?: NodeJS.Platform } = {}): AutostartState {
  if ((opts.platform ?? process.platform) !== 'win32') return { supported: false, command: null, current: false };
  const r = reg(['query', checkKey(opts.key ?? DEFAULT_RUN_KEY), '/v', RUN_VALUE]);
  const command = r.status === 0 ? (r.out.match(new RegExp(`^\\s*${RUN_VALUE}\\s+REG_SZ\\s+(.*?)\\s*$`, 'm'))?.[1] ?? null) : null;
  return { supported: true, command, current: command !== null && command === startCommandLine(opts.home) };
}

/** Turns start at sign-in on or off for the current Windows user. Returns the state afterwards. */
export function setAutostart(on: boolean, opts: { key?: string; home?: string; platform?: NodeJS.Platform } = {}): AutostartState {
  if ((opts.platform ?? process.platform) !== 'win32') return { supported: false, command: null, current: false };
  const key = checkKey(opts.key ?? DEFAULT_RUN_KEY);
  if (on) {
    const r = reg(['add', key, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', startCommandLine(opts.home), '/f']);
    if (r.status !== 0) throw new Error(`Windows refused the start-at-sign-in entry: ${r.out.trim().slice(0, 200)}`);
  } else if (autostartState(opts).command !== null) {
    const r = reg(['delete', key, '/v', RUN_VALUE, '/f']);
    if (r.status !== 0) throw new Error(`Windows refused to remove the start-at-sign-in entry: ${r.out.trim().slice(0, 200)}`);
  }
  return autostartState(opts);
}
