import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from './fsutil.js';

export const FILES = {
  config: 'config.json',
  credentials: 'credentials.json',
  trustedPhones: 'trusted-phones.json',
  replayCache: 'replay-cache.json',
  cache: 'cache.json',
  log: 'companion.log',
  pipeName: 'pipe-name.json',
  folders: 'folders.json',
  starts: 'starts.json',
  drops: 'drops.json',
  pcKeys: 'pc-keys.json',
} as const;

/** The state directory: DASHLAMP_HOME, or ~/.dashlamp. */
export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.DASHLAMP_HOME;
  if (override && override.trim() !== '') return path.resolve(override);
  return path.join(os.homedir(), '.dashlamp');
}

export function statePath(home: string, file: keyof typeof FILES): string {
  return path.join(home, FILES[file]);
}

function safeUser(): string {
  let name = '';
  try {
    name = os.userInfo().username;
  } catch {
    name = process.env.USERNAME ?? process.env.USER ?? '';
  }
  return (name || 'user').replace(/[^A-Za-z0-9._-]/g, '_');
}

/** A stored pipe name: dashlamp-<user>-<32 hex>. Nothing else is accepted from the file. */
const PIPE_NAME_RE = /^dashlamp-[A-Za-z0-9._-]{1,64}-[0-9a-f]{32}$/;

/** The pipe name stored in the state folder, or null if there is none or it is not well formed. */
export function readPipeName(home: string): string | null {
  try {
    const j: unknown = JSON.parse(fs.readFileSync(path.join(home, FILES.pipeName), 'utf8'));
    const name = typeof j === 'object' && j !== null ? (j as Record<string, unknown>).name : undefined;
    return typeof name === 'string' && PIPE_NAME_RE.test(name) ? name : null;
  } catch {
    return null;
  }
}

/**
 * The local pipe. DASHLAMP_PIPE overrides it (tests). Elsewhere than Windows: <state dir>/companion.sock,
 * a socket file inside the state folder (created 0700) with mode 0600, so only this user can reach it.
 *
 * Windows: \\.\pipe\<name>, where <name> is random, chosen by the companion on its first start
 * (ensurePipePath) and stored in pipe-name.json in the state folder; null if there is no such file,
 * which means no companion ever started with this state folder. Named pipes live in one namespace
 * for the whole machine, and the first process to create a name owns it, so a fixed, guessable name
 * (as before: dashlamp-<user>) let any local process, including one run by another user, create the
 * pipe first and then read every hook request and answer it (allowing a permission request, for
 * one). A random name stops a process that cannot read the state folder from finding the pipe.
 * What it does not stop: any process running as this same user can read pipe-name.json and so
 * reach or squat the pipe (such a process can already change the agent's settings and hooks, so
 * this adds no new exposure), and nor can it stop an administrator. The file inherits the state folder's ACL; under C:\Users\<you> that is
 * this user, SYSTEM and Administrators. If DASHLAMP_HOME points somewhere other users can read, the
 * name is visible to them.
 *
 * The hook scripts compute the same thing (adapter-claude-code/hook.mjs, adapter-antigravity/hook.mjs);
 * keep them in step.
 */
export function pipePath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const override = env.DASHLAMP_PIPE;
  if (override && override.trim() !== '') return override;
  if (platform !== 'win32') return path.join(stateDir(env), 'companion.sock');
  const name = readPipeName(stateDir(env));
  return name ? `\\\\.\\pipe\\${name}` : null;
}

/** For `dashlamp start`: pipePath, first choosing and storing a random pipe name if there is none. */
export function ensurePipePath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const existing = pipePath(env, platform);
  if (existing) return existing;
  const home = stateDir(env);
  const name = `dashlamp-${safeUser().slice(0, 64)}-${randomBytes(16).toString('hex')}`;
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileAtomic(path.join(home, FILES.pipeName), `${JSON.stringify({ name })}\n`, 0o600);
  return `\\\\.\\pipe\\${name}`;
}
