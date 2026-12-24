/**
 * The folders this PC offers for starting a session from one of the person's devices.
 *
 * This list is changed only here, on the PC, by `dashlamp folders` or `dashlamp setup`. Nothing
 * that arrives from the server can add, change or remove a folder. A device is shown each folder's
 * own name and a random id, never a path (see starts.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as C from './core.js';
import { isPlainObject, readJsonFile, writeJsonAtomic } from './fsutil.js';
import { statePath } from './paths.js';

export interface OfferedFolder {
  id: string;
  /** The folder's real path on this PC. Never uploaded. */
  path: string;
  label: string;
  added_at: number;
}

export interface FolderRules {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export function loadFolders(home: string): OfferedFolder[] {
  const r = readJsonFile(statePath(home, 'folders'));
  if (r.status !== 'ok' || !isPlainObject(r.value) || !Array.isArray(r.value.folders)) return [];
  return (r.value.folders as unknown[])
    .filter(
      (f): f is OfferedFolder =>
        isPlainObject(f) && C.isUuid(f.id) && typeof f.path === 'string' && f.path !== '' && typeof f.label === 'string' && f.label !== '',
    )
    .slice(0, C.MAX_OFFERED_FOLDERS);
}

function saveFolders(home: string, folders: OfferedFolder[]): void {
  writeJsonAtomic(statePath(home, 'folders'), { v: 1, folders }, 0o600);
}

/** Where `p` really is (links, junctions and short 8.3 names followed), or `p` itself when that cannot be told. */
function realOr(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

/**
 * Why this folder may not be offered, in plain words, or null when it may. `dir` is absolute, and
 * what is offered is a real path, so the folders it is compared with must be looked at as real
 * paths too: a home reached by a link or a short name is still home. Both spellings are checked,
 * so looking at the real one can only add a refusal.
 */
export function folderRefusal(dir: string, rules: FolderRules = {}): string | null {
  const env = rules.env ?? process.env;
  const homeDir = rules.homeDir ?? os.homedir();
  const why = refusalFor(dir, rules, env, homeDir);
  if (why) return why;
  const realEnv: NodeJS.ProcessEnv = { ...env };
  for (const k of ['DASHLAMP_HOME', 'CLAUDE_CONFIG_DIR']) if (env[k]) realEnv[k] = realOr(env[k]!);
  return refusalFor(dir, rules, realEnv, realOr(homeDir));
}

function refusalFor(dir: string, rules: FolderRules, env: NodeJS.ProcessEnv, homeDir: string): string | null {
  const platform = rules.platform ?? process.platform;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const fold = (s: string): string => {
    const n = p.resolve(s);
    return platform === 'win32' || platform === 'darwin' ? n.toLowerCase() : n;
  };
  if (dir.startsWith('\\\\') || dir.startsWith('//')) return 'It is on the network. Only folders on this computer can be offered.';
  const d = fold(dir);
  const inside = (root: string | undefined): boolean => {
    if (!root) return false;
    const r = fold(root);
    return d === r || d.startsWith(r.endsWith(p.sep) ? r : r + p.sep);
  };
  if (d === fold(p.parse(p.resolve(dir)).root)) return 'It is a whole drive. Choose a project folder.';
  const home = fold(homeDir);
  if (d === home) return 'It is your whole home folder. Choose a project folder inside it.';
  if (home.startsWith(d + p.sep)) return 'It contains your whole home folder. Choose a project folder.';
  const parts = d.split(p.sep).map((x) => x.toLowerCase());
  if (parts.includes('.claude') || parts.includes('.dashlamp') || inside(env.DASHLAMP_HOME) || inside(env.CLAUDE_CONFIG_DIR)) {
    return 'It holds settings for Claude or DashLamp.';
  }
  const system = 'It is a system or program folder.';
  if (platform === 'win32') {
    const local = p.join(homeDir, 'AppData', 'Local');
    // Programs keep their settings and their own files under AppData; only the temporary folder is left.
    if (inside(p.join(homeDir, 'AppData')) && !inside(p.join(local, 'Temp'))) return system;
    if (d === fold(p.join(local, 'Temp'))) return system;
    for (const root of [env.SystemRoot ?? env.WINDIR ?? 'C:\\Windows', env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.ProgramData ?? env.ALLUSERSPROFILE]) {
      if (inside(root)) return system;
    }
    return null;
  }
  const roots = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/proc', '/sbin', '/sys', '/usr', '/opt', '/private/etc'];
  if (platform === 'darwin') roots.push('/System', '/Library', '/Applications', p.join(homeDir, 'Library'));
  if (roots.some(inside)) return system;
  // /var holds the system's own files; the temporary folders under it are ordinary folders.
  if ((inside('/var') && !inside('/var/tmp') && !inside('/var/folders')) || (inside('/private/var') && !inside('/private/var/tmp') && !inside('/private/var/folders'))) return system;
  return null;
}

export type RealFolder = { ok: true; path: string } | { ok: false; message: string };

/** The folder as given, only if that is also where it really is and it may be offered. */
export function checkFolder(input: string, rules: FolderRules = {}): RealFolder {
  const platform = rules.platform ?? process.platform;
  if (input.startsWith('\\\\') || input.startsWith('//')) return { ok: false, message: 'It is on the network. Only folders on this computer can be offered.' };
  const dir = path.resolve(input);
  let real: string;
  try {
    if (!fs.statSync(dir).isDirectory()) return { ok: false, message: 'That is not a folder.' };
    real = fs.realpathSync.native(dir);
  } catch {
    return { ok: false, message: 'There is no folder there.' };
  }
  const same = platform === 'win32' ? real.toLowerCase() === dir.toLowerCase() : real === dir;
  if (!same) return { ok: false, message: `That path leads somewhere else, to ${real}. To offer that folder, add it by that path.` };
  const why = folderRefusal(real, rules);
  return why ? { ok: false, message: why } : { ok: true, path: real };
}

/** Is an offered folder still the folder that was offered? Checked again before anything starts in it. */
export function folderUnchanged(folder: OfferedFolder, rules: FolderRules = {}): boolean {
  return checkFolder(folder.path, rules).ok;
}

function labelFor(real: string, others: readonly OfferedFolder[]): string {
  const base = C.oneLine(path.basename(real), C.FOLDER_LABEL_CHARS) || 'folder';
  let label = base;
  for (let n = 2; others.some((f) => f.label === label); n++) label = `${base} (${n})`;
  return label;
}

export type AddFolder = { ok: true; folder: OfferedFolder; already: boolean } | { ok: false; message: string };

export function addFolder(home: string, input: string, rules: FolderRules = {}, now = Math.floor(Date.now() / 1000)): AddFolder {
  // The folder this program keeps its own files in is refused wherever it has been put.
  const checked = checkFolder(input, { env: { ...process.env, DASHLAMP_HOME: home }, ...rules });
  if (!checked.ok) return checked;
  const folders = loadFolders(home);
  const same = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const have = folders.find((f) => same(f.path, checked.path));
  if (have) return { ok: true, folder: have, already: true };
  if (folders.length >= C.MAX_OFFERED_FOLDERS) return { ok: false, message: `This computer already offers ${C.MAX_OFFERED_FOLDERS} folders. Remove one first.` };
  const folder: OfferedFolder = { id: C.newId(), path: checked.path, label: labelFor(checked.path, folders), added_at: now };
  saveFolders(home, [...folders, folder]);
  return { ok: true, folder, already: false };
}

/** Removes by path, or by the name shown in the list. False when nothing matched. */
export function removeFolder(home: string, input: string): boolean {
  const folders = loadFolders(home);
  const want = path.resolve(input);
  const same = (a: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === want.toLowerCase() : a === want);
  let kept = folders.filter((f) => !same(f.path));
  if (kept.length === folders.length) kept = folders.filter((f) => f.label !== input);
  if (kept.length === folders.length) return false;
  saveFolders(home, kept);
  return true;
}
